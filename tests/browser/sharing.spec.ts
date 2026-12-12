import { test, expect, type Page } from '@playwright/test'
import { createLibrary } from '../../src/domain/model.ts'
import { textBlock } from '../../src/domain/commands.ts'
import { exportBackup } from '../../src/storage/backup.ts'

async function start(page: Page) {
  await page.goto('/')
  await expect(page.getByRole('textbox', { name: '页面标题', exact: true })).toBeVisible()
}
async function seed(page: Page, lines: number, y = 180) {
  const library = createLibrary()
  library.pages[0].title = '整页快照验证'
  library.pages[0].blocks = [{ ...textBlock(56, y), content: { type: 'doc', content: Array.from({ length: lines }, (_, n) => ({ type: 'paragraph', content: [{ type: 'text', text: `第 ${n + 1} 行 · 中文图文快照` }] })) } }]
  await page.getByTestId('backup-input').setInputFiles({ name: 'share.binder.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify({ format: 'binder-backup', version: 1, exportedAt: new Date().toISOString(), library, images: [] })) })
  await page.getByRole('button', { name: '整页快照验证', exact: true }).click()
}
async function pixels(page: Page, index: number) {
  return page.locator('.snapshot-previews img').nth(index).evaluate(async element => {
    const image = element as HTMLImageElement; await image.decode()
    const canvas = document.createElement('canvas'); canvas.width = image.naturalWidth; canvas.height = image.naturalHeight
    const ctx = canvas.getContext('2d')!; ctx.drawImage(image, 0, 0)
    const data = ctx.getImageData(0, 0, canvas.width, canvas.height).data
    let ink = 0, red = 0
    for (let n = 0; n < data.length; n += 4) {
      if (data[n] < 180 && data[n + 1] < 180 && data[n + 2] < 180) ink++
      if (data[n] > 220 && data[n + 1] < 60 && data[n + 2] < 60) red++
    }
    return { ink, red, width: canvas.width, height: canvas.height }
  })
}
test('snapshot contains rich text and image pixels, freezes the page and offers a local download', async ({ page }, info) => {
  await start(page); await seed(page, 3)
  const body = page.getByRole('textbox', { name: '笔记正文' }); await body.click(); await body.press('ControlOrMeta+a')
  await page.getByRole('button', { name: '加粗', exact: true }).click()
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 80
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#ff0000'; ctx.fillRect(0, 0, 160, 80)
    return canvas.toDataURL().split(',')[1]
  })
  await page.getByTestId('image-input').setInputFiles({ name: 'red.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
  await expect(page.getByRole('img', { name: 'red.png' })).toBeVisible()
  await page.getByRole('button', { name: '发布到 HomeStation', exact: true }).click()
  await expect(page.locator('.snapshot-previews img')).toHaveCount(1)
  const image = await pixels(page, 0)
  expect(image.ink).toBeGreaterThan(1000); expect(image.red).toBeGreaterThan(10000)
  await expect(page.getByRole('button', { name: '准备发布到 HomeStation' })).toBeDisabled()
  const downloadPromise = page.waitForEvent('download'); await page.getByRole('link', { name: '下载图片' }).click()
  const download = await downloadPromise; expect(download.suggestedFilename()).toBe('binder-1.png')
  await download.saveAs(info.outputPath('snapshot.png'))
  await page.getByRole('button', { name: '关闭对话框' }).click()
  await expect(body.locator('strong')).toHaveCount(3)
})
test('the last two rows of a picture and page padding stay with the main snapshot', async ({ page }) => {
  await start(page)
  // At 2x, the picture ends at y=2564 and the page at y=2646. Mark the
  // four pixels that used to be stranded on the second image.
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 629; canvas.height = 787
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = '#202838'; ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.fillStyle = '#f00'; ctx.fillRect(0, 785, canvas.width, 2)
    return canvas.toDataURL().split(',')[1]
  })
  const picture = new Blob([Buffer.from(data, 'base64')], { type: 'image/png' })
  const library = createLibrary(), note = library.pages[0]
  note.title = '养成计划'
  library.assets.poster = { id: 'poster', mime: picture.type, size: picture.size, name: 'poster.png' }
  note.blocks = [
    { ...textBlock(40, 160), width: 642, content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '笔记内容' }] }] } },
    { id: 'image', kind: 'image', assetId: 'poster', alt: '插图', x: 40, y: 476, width: 631, height: 787 },
  ]
  const backup = await exportBackup(library, async () => picture)
  await page.getByTestId('backup-input').setInputFiles({ name: 'poster.binder.json', mimeType: 'application/json', buffer: Buffer.from(await backup.arrayBuffer()) })
  await page.getByRole('button', { name: note.title, exact: true }).click()
  await page.getByRole('button', { name: '发布到 HomeStation', exact: true }).click()
  const preview = page.locator('.snapshot-previews img')
  await expect(preview.first()).toBeVisible()
  const sizes = await preview.evaluateAll(images => Promise.all(images.map(async element => {
    const image = element as HTMLImageElement
    await image.decode()
    return [image.naturalWidth, image.naturalHeight]
  })))
  expect(sizes).toEqual([[1444, 2646]])
  const result = await pixels(page, 0)
  expect(result.red).toBeGreaterThan(2000)
})
test('long text is measured past its saved height and all tiles contain content', async ({ page }) => {
  await start(page); await seed(page, 125)
  await page.getByRole('button', { name: '整页快照验证', exact: true }).click({ button: 'right' })
  await page.getByRole('menuitem', { name: '发布到 HomeStation' }).click()
  await expect(page.locator('.snapshot-previews img')).toHaveCount(3)
  for (let n = 0; n < 3; n++) expect((await pixels(page, n)).ink).toBeGreaterThan(500)
})
test('oversized pages fail explicitly without generating a cropped partial share', async ({ page }) => {
  await start(page); await seed(page, 1, 15000)
  await page.getByRole('button', { name: '发布到 HomeStation', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('超过 9 张')
  await expect(page.locator('.snapshot-previews img')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '准备发布到 HomeStation' })).toBeDisabled()
})

test('legacy empty frames affect neither placement nor snapshots and a standalone rule remains visible', async ({ page }) => {
  await start(page)
  const library = createLibrary()
  library.pages[0].title = '旧版空框'
  library.pages[0].blocks = [textBlock(80, 15000), {
    ...textBlock(56, 180), content: { type: 'doc', content: [{ type: 'horizontal_rule' }] },
  }]
  await page.getByTestId('backup-input').setInputFiles({ name: 'empty.binder.json', mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ format: 'binder-backup', version: 1, exportedAt: new Date().toISOString(), library, images: [] })) })
  await page.getByRole('button', { name: '旧版空框', exact: true }).click()
  await expect(page.locator('.content-block')).toHaveCount(1)
  await expect(page.locator('.ProseMirror hr')).toBeVisible()
  await page.getByRole('button', { name: '文字框', exact: true }).click()
  expect(await page.locator('.content-block').last().evaluate(element => element.offsetTop)).toBeLessThan(500)
  await page.getByRole('button', { name: '发布到 HomeStation' }).click()
  await expect(page.locator('.snapshot-previews img')).toHaveCount(1)
})

test('missing image fails the complete snapshot instead of sharing partial text', async ({ page }) => {
  await start(page); await seed(page, 1)
  const data = await page.evaluate(() => {
    const canvas = document.createElement('canvas'); canvas.width = 160; canvas.height = 80
    const ctx = canvas.getContext('2d')!; ctx.fillStyle = '#7660aa'; ctx.fillRect(0, 0, 160, 80)
    return canvas.toDataURL().split(',')[1]
  })
  await page.getByTestId('image-input').setInputFiles({ name: 'missing.png', mimeType: 'image/png', buffer: Buffer.from(data, 'base64') })
  await expect(page.getByRole('img', { name: 'missing.png' })).toBeVisible()
  await expect(page.getByTestId('save-status')).toHaveText('已在本机保存')
  await page.evaluate(async () => {
    const name = (await indexedDB.databases()).find(db => db.name?.startsWith('binder-v1:'))!.name!
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open(name)
      request.onsuccess = () => {
        const db = request.result, tx = db.transaction('assets', 'readwrite')
        tx.objectStore('assets').clear()
        tx.oncomplete = () => { db.close(); resolve() }; tx.onerror = () => reject(tx.error)
      }
    })
  })
  await page.getByRole('button', { name: '发布到 HomeStation', exact: true }).click()
  await expect(page.getByRole('alert')).toContainText('图片尚未下载')
  await expect(page.locator('.snapshot-previews img')).toHaveCount(0)
})
