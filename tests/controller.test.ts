import { test, type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { Controller } from '../src/app/controller.ts'
import { BrowserStore } from '../src/storage/local.ts'
import { exportBackup } from '../src/storage/backup.ts'
import { applyCommand } from '../src/domain/commands.ts'
import { createLibrary, uid, type Library } from '../src/domain/model.ts'
import type { LocalRecord } from '../src/sync/coordinator.ts'

async function fixture(t: TestContext, library = createLibrary()) {
  let record: LocalRecord = { scope: `test:${uid()}`, sequence: 1, syncedSequence: 1, library, base: structuredClone(library), remoteVersion: 1, remoteRootId: 'root-1', pending: null, conflict: null }
  const images = new Map<string, Blob>()
  const store = {
    scope: record.scope,
    exists: async () => true,
    read: async () => structuredClone(record),
    view: async () => ({ positions: {} }),
    setView: async () => {},
    asset: async (id: string): Promise<Blob | undefined> => images.get(id),
    transaction: async (change: (current: LocalRecord) => LocalRecord, assets: { id: string; bytes: Blob }[] = []) => {
      record = change(structuredClone(record))
      for (const asset of assets) images.set(asset.id, asset.bytes)
      return structuredClone(record)
    },
    close: () => {},
  }
  t.mock.method(BrowserStore, 'open', async () => store)
  const controller = await Controller.open(store.scope, '测试笔记')
  t.after(() => controller.close())
  return { controller, store, images, replace: (next: LocalRecord) => { record = structuredClone(next) } }
}

test('backup import refuses a stale snapshot when background sync changes the library without changing the edit sequence', async t => {
  const { controller, store, replace } = await fixture(t)
  const backup = await exportBackup(createLibrary(), async () => undefined)
  const transact = store.transaction
  let advanced = false
  t.mock.method(store, 'transaction', async (...args: Parameters<typeof transact>) => {
    if (!advanced) {
      advanced = true
      const current = await store.read()
      const next = applyCommand(current.library, { kind: 'rename', type: 'page', id: current.library.pages[0].id, title: '同步刚收到的内容' })
      replace({ ...current, library: next, base: next, remoteVersion: 2, remoteRootId: 'root-2' })
      await controller.refresh()
    }
    return transact(...args)
  })
  await assert.rejects(controller.import(backup), /笔记刚刚变化/)
  assert.equal((await store.read()).library.pages[0].title, '同步刚收到的内容')
  assert.equal((await store.read()).library.notebooks.length, 1)
  await controller.import(backup)
  assert.equal((await store.read()).library.notebooks.length, 2)
  assert.equal((await store.read()).library.pages[0].title, '同步刚收到的内容')
})

test('conflict recovery preserves edits made while image download is pending and includes them on retry', async t => {
  let library = createLibrary()
  const pageId = library.pages[0].id
  const bytes = new Blob(['image fixture'], { type: 'image/png' })
  library = applyCommand(library, { kind: 'asset.add', asset: { id: 'picture', mime: bytes.type, size: bytes.size, name: 'image.png' } })
  library = applyCommand(library, { kind: 'block.set', pageId, block: { id: uid(), kind: 'image', assetId: 'picture', alt: '图片', x: 10, y: 140, width: 100, height: 100 } })
  const { controller, store, replace, images } = await fixture(t, library)
  const current = await store.read()
  const remote = applyCommand(library, { kind: 'rename', type: 'page', id: pageId, title: '远端内容' })
  replace({ ...current, conflict: { base: current.base, local: library, remote: { library: remote, rootId: 'root-2', version: 2 }, conflicts: [] } })
  await controller.refresh()
  const requested = Promise.withResolvers<void>(), download = Promise.withResolvers<Blob>()
  t.mock.method(store, 'asset', async () => { requested.resolve(); return download.promise })
  const recovering = controller.keepBoth()
  const rejected = assert.rejects(recovering, /笔记刚刚变化/)
  await requested.promise
  controller.dispatch({ kind: 'rename', type: 'page', id: pageId, title: '下载期间的新修改' })
  await controller.flush()
  download.resolve(bytes)
  await rejected
  const retained = await store.read()
  assert.equal(retained.library.pages[0].title, '下载期间的新修改')
  assert.equal(retained.library.notebooks.length, 1)
  assert(retained.conflict)
  await controller.keepBoth()
  const restored = await store.read()
  assert.equal(restored.conflict, null)
  assert.deepEqual(new Set(restored.library.pages.map(page => page.title)), new Set(['远端内容', '下载期间的新修改']))
  const copied = restored.library.pages.find(page => page.id !== pageId)!.blocks[0]
  assert(copied.kind === 'image')
  assert.equal(images.get(copied.assetId), bytes)
})
