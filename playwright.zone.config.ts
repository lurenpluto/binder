import { defineConfig } from '@playwright/test'
import { readFileSync } from 'node:fs'

const address = process.env.BINDER_ZONE_URL
const auth = process.env.BINDER_ZONE_AUTH_FILE
if (!address || !auth) throw new Error('设置 BINDER_ZONE_URL（已安装应用的 HTTPS 地址）和 BINDER_ZONE_AUTH_FILE（测试账号的 Playwright 登录状态文件）')
const url = new URL(address)
if (url.protocol !== 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.searchParams.get('local') === '1') {
  throw new Error('Zone 验收必须使用已安装 Binder 的真实 HTTPS 应用域名，不能使用本机模式')
}
const state = JSON.parse(readFileSync(auth, 'utf8'))
if (state.origins?.some((origin: { indexedDB?: unknown[] }) => origin.indexedDB?.length)) {
  throw new Error('登录状态不得包含 IndexedDB；测试需要从 OOD 重建笔记')
}

export default defineConfig({
  testDir: './tests/zone', workers: 1, retries: 0, timeout: 120000,
  expect: { timeout: 30000 },
  use: {
    baseURL: url.origin, storageState: auth, viewport: { width: 1440, height: 960 },
    // Authenticated traces may include tokens and existing user content.
    trace: 'off', screenshot: 'off', video: 'off',
  },
  reporter: [['list']],
  outputDir: '.local/zone-test-results',
})
