import { test, expect, type Page } from '@playwright/test'

const APP_ID = 'binder.lurenpluto.bns.did'
const synced = (page: Page) => expect(page.getByTestId('save-status')).toHaveText('已同步')
async function ready(page: Page) {
  await page.goto('/')
  await expect(page.locator('.edition'), '请先完成真实应用登录；本机模式不计入验收').toHaveText('BUCKYOS')
  await synced(page)
}
async function addImage(page: Page, name: string) {
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 120; canvas.height = 60
    const context = canvas.getContext('2d')!; context.fillStyle = '#7660aa'; context.fillRect(0, 0, 120, 60)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await page.getByTestId('image-input').setInputFiles({ name, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(page.getByRole('img', { name, exact: true })).toBeVisible()
}

test('installed Binder saves through an app session and a fresh browser reads the native graph', async ({ page, context, browser, baseURL }) => {
  await ready(page)
  const identity = await page.evaluate(async () => {
    const response = await fetch('/sso_refresh', { method: 'POST', credentials: 'include', cache: 'no-store' })
    if (!response.ok) throw new Error(`应用会话刷新失败 (${response.status})`)
    const body = await response.json()
    const encoded = body.session_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const claims = JSON.parse(atob(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '=')))
    // Return only identity metadata; never log or attach the session token.
    return { appid: claims.appid, kind: claims.target_kind, principal: claims.principal_kind, sudo: claims.sudo ?? false, user: body.identity?.user_id, account: body.identity?.kind }
  })
  expect(identity).toMatchObject({ appid: APP_ID, kind: 'app', principal: 'user', sudo: false, account: 'account' })
  expect(identity.user).toBeTruthy()

  const name = `Binder OOD 验证 ${new Date().toISOString()} ${crypto.randomUUID().slice(0, 6)}`
  await page.getByRole('button', { name: '新建笔记本', exact: true }).click()
  await page.getByRole('dialog').getByRole('textbox').fill(name)
  await page.getByRole('button', { name: '确定', exact: true }).click()
  await page.getByRole('button', { name: '新分区', exact: true }).click()
  await page.getByRole('dialog').getByRole('textbox').fill('部署验收')
  await page.getByRole('button', { name: '确定', exact: true }).click()
  await page.getByRole('button', { name: '添加页面', exact: true }).click()
  await page.getByRole('textbox', { name: '页面标题', exact: true }).fill('真实 OOD 图文往返')
  await page.getByRole('button', { name: '文字框', exact: true }).click()
  const editor = page.getByRole('textbox', { name: '笔记正文' })
  await editor.fill('由安装后的 Binder 应用会话保存')
  await editor.press('ControlOrMeta+a')
  await page.getByRole('button', { name: '加粗', exact: true }).click()
  await addImage(page, 'ood-online.png')
  await page.locator('.content-block').last().getByRole('button', { name: '移动内容块', exact: true }).press('ArrowRight')
  await synced(page)
  const ids = await page.locator('.content-block').evaluateAll(elements => elements.map(element => element.getAttribute('data-block-id')))
  const geometry = await page.locator('.content-block').last().evaluate(element => [element.style.left, element.style.top, element.style.width])

  // Cookies and localStorage carry login, but no IndexedDB is copied.
  const secondContext = await browser.newContext({ baseURL, storageState: await context.storageState(), viewport: { width: 1440, height: 960 } })
  try {
    const second = await secondContext.newPage()
    await ready(second)
    await second.getByRole('combobox', { name: '选择笔记本' }).selectOption({ label: name })
    await expect(second.getByRole('textbox', { name: '笔记正文' }).locator('strong')).toHaveText('由安装后的 Binder 应用会话保存')
    await expect(second.getByRole('img', { name: 'ood-online.png', exact: true })).toBeVisible()
    expect(await second.locator('.content-block').evaluateAll(elements => elements.map(element => element.getAttribute('data-block-id')))).toEqual(ids)
    expect(await second.locator('.content-block').last().evaluate(element => [element.style.left, element.style.top, element.style.width])).toEqual(geometry)

    await second.getByRole('textbox', { name: '页面标题', exact: true }).fill('另一浏览器已读写')
    await synced(second)
    await page.reload(); await synced(page)
    await expect(page.getByRole('textbox', { name: '页面标题', exact: true })).toHaveValue('另一浏览器已读写')

    await context.setOffline(true)
    await page.getByRole('button', { name: '文字框', exact: true }).click()
    await page.getByRole('textbox', { name: '笔记正文' }).last().fill('离线写入，重连后上传')
    await addImage(page, 'ood-offline.png')
    await expect(page.getByTestId('save-status')).toHaveText('已在本机保存 · 离线')
    await context.setOffline(false)
    await synced(page)
    await second.reload(); await synced(second)
    await expect(second.getByRole('textbox', { name: '笔记正文' }).last()).toHaveText('离线写入，重连后上传')
    await expect(second.getByRole('img', { name: 'ood-offline.png', exact: true })).toBeVisible()
    console.log(`OOD 验证笔记本保留供检查：${name}`)
  } finally {
    await context.setOffline(false)
    await secondContext.close()
  }
})
