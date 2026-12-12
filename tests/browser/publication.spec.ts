import { test, expect } from '@playwright/test'
import { build } from 'vite'

test('an opened editor stays pending until the user links a post, then the original IDs are visible in history', async ({ page }) => {
  // Compile the injected ports only for this test. Serve from a blank page
  // in the preview origin so the real IndexedDB and Web Locks are available.
  const buildResult = await build({ logLevel: 'error', build: {
    write: false, lib: { entry: 'tests/fixtures/publication.tsx', formats: ['es'] },
    rolldownOptions: { output: { codeSplitting: false } },
  }, define: { 'process.env.NODE_ENV': '"production"' } })
  const { output } = Array.isArray(buildResult) ? buildResult[0] : buildResult
  await page.route('**/publication-test', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto('/publication-test')
  for (const file of output) {
    if (file.type === 'asset' && file.fileName.endsWith('.css')) await page.addStyleTag({ content: String(file.source) })
    if (file.type === 'chunk' && file.isEntry) await page.addScriptTag({ type: 'module', content: file.code })
  }
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
  await click('发布到 HomeStation')
  await click('准备发布到 HomeStation')
  await click('打开 HomeStation 编辑器')
  await expect(page.getByText('待核对', { exact: false })).toBeVisible()
  await expect(page.getByText('已关联帖子', { exact: false })).toHaveCount(0)
  await click('关闭对话框')
  await click('页面历史')
  await click('查看发布记录')
  await click('核对主页帖子')
  await expect(page.getByRole('link', { name: /我的图文/ })).toBeVisible()
  await click('关联此帖')
  await expect(page.getByRole('link', { name: '查看主页帖子' })).toBeVisible()
  await click('关闭对话框')
  await click('页面历史')
  await click('查看发布记录')
  await page.getByText('查看对象 ID').click()
  await expect(page.locator('.publication-card code')).toHaveText([
    'jobj:' + '1'.repeat(64), 'cyfile:' + '2'.repeat(64), 'cyfeed:' + '3'.repeat(64), 'jobj:' + '4'.repeat(64), 'jobj:' + '5'.repeat(64),
  ])
  await expect(page.getByRole('button', { name: '核对主页帖子' })).toHaveCount(0)
})
