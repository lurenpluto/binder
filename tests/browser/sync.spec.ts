import { test, expect, type Page } from '@playwright/test'
import { mountFixture } from './mount.ts'

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date('2026-12-12T12:00:00Z') })
  await page.clock.pauseAt(new Date('2026-12-12T12:01:00Z'))
  await mountFixture(page, 'sync')
  await expect(page.getByText('已同步', { exact: true })).toBeVisible()
})

const counts = (page: Page) => page.evaluate(() => window.probe.counts)

test('idle ticks and focus do not flash the status, but another device’s edit arrives on the next tick', async ({ page }) => {
  await page.evaluate(() => window.probe.flush())
  for (let checks = 1; checks <= 3; checks++) {
    await page.clock.fastForward(15000)
    await expect.poll(() => counts(page)).toEqual({ checks, downloads: 0, commits: 0, notifications: 0, syncing: 0 })
  }
  await page.clock.fastForward(2000)
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'))
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => counts(page)).toEqual({ checks: 4, downloads: 0, commits: 0, notifications: 0, syncing: 0 })
  await page.evaluate(() => window.probe.remoteEdit())
  await page.clock.fastForward(13000)
  await expect(page.getByRole('textbox', { name: '页面标题', exact: true })).toHaveValue('另一台设备')
  await expect(page.getByText('已同步', { exact: true })).toBeVisible()
  expect(await counts(page)).toMatchObject({ checks: 5, downloads: 1, commits: 0, syncing: 1 })
})

test('continuous editing submits at five seconds and hidden clean tabs wait until visible', async ({ page }) => {
  for (let i = 0; i <= 6; i++) {
    if (i) await page.clock.fastForward(750)
    await page.evaluate(i => window.probe.edit('标题' + i), i)
  }
  await page.clock.fastForward(499)
  expect(await counts(page)).toMatchObject({ checks: 0, commits: 0 })
  await page.clock.fastForward(1)
  await expect(page.getByText('已同步', { exact: true })).toBeVisible()
  const after = await counts(page)
  expect(after.commits).toBe(1)
  expect(await page.evaluate(() => window.probe.title())).toBe('标题6')
  await page.evaluate(() => Object.defineProperty(document, 'hidden', { configurable: true, value: true }))
  await page.clock.fastForward(15000)
  expect(await counts(page)).toEqual(after)
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden')
    document.dispatchEvent(new Event('visibilitychange'))
  })
  await expect.poll(() => counts(page)).toEqual({ ...after, checks: after.checks + 1 })
})

test('an edit due during a slow background check uploads without waiting another 15 seconds', async ({ page }) => {
  await page.evaluate(() => window.probe.block())
  await page.clock.fastForward(15000)
  await expect.poll(() => counts(page)).toMatchObject({ checks: 1, syncing: 0 })
  await page.evaluate(() => window.probe.edit())
  await page.clock.fastForward(1000)
  await expect(page.getByText('已在本机保存 · 等待同步')).toBeVisible()
  await page.evaluate(() => window.probe.release())
  await expect.poll(() => page.evaluate(() => window.probe.title())).toBe('本机正在编辑')
  await expect(page.getByText('已同步', { exact: true })).toBeVisible()
  expect(await counts(page)).toMatchObject({ commits: 1, downloads: 0, syncing: 1 })
})

test('a failed check remains visible until a successful check, and offline edits sync on reconnect', async ({ page, context }) => {
  await page.evaluate(() => window.probe.fail(true))
  await page.clock.fastForward(15000)
  await expect(page.getByText('已在本机保存 · 同步失败')).toBeVisible()
  await page.evaluate(() => window.probe.fail(false))
  await page.clock.fastForward(15000)
  await expect(page.getByText('已同步', { exact: true })).toBeVisible()
  await context.setOffline(true)
  await expect(page.getByText('已在本机保存 · 离线')).toBeVisible()
  await page.evaluate(() => window.probe.edit())
  await page.clock.fastForward(15000)
  expect(await counts(page)).toMatchObject({ checks: 2, commits: 0, syncing: 0 })
  await context.setOffline(false)
  await expect(page.getByText('已同步', { exact: true })).toBeVisible()
  expect(await counts(page)).toMatchObject({ commits: 1, syncing: 1 })
})
