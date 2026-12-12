import type { Page } from '@playwright/test'
import { build } from 'vite'

// Inject test-only ports into a blank preview page with real IndexedDB and Web Locks.
export async function mountFixture(page: Page, name: 'publication' | 'sync') {
  const buildResult = await build({ logLevel: 'error', build: {
    write: false, lib: { entry: `tests/fixtures/${name}.tsx`, formats: ['es'] },
    rolldownOptions: { output: { codeSplitting: false } },
  }, define: { 'process.env.NODE_ENV': '"production"' } })
  const { output } = Array.isArray(buildResult) ? buildResult[0] : buildResult
  await page.route(`**/${name}-test`, route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><body></body>' }))
  await page.goto(`/${name}-test`)
  for (const file of output) {
    if (file.type === 'asset' && file.fileName.endsWith('.css')) await page.addStyleTag({ content: String(file.source) })
    if (file.type === 'chunk' && file.isEntry) await page.addScriptTag({ type: 'module', content: file.code })
  }
}
