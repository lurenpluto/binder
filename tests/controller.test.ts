import { test, type TestContext } from 'node:test'
import { strict as assert } from 'node:assert'
import { Controller } from '../src/app/controller.ts'
import { BrowserStore } from '../src/storage/local.ts'
import { exportBackup } from '../src/storage/backup.ts'
import { applyCommand, textBlock } from '../src/domain/commands.ts'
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

test('removal survives queued saves and redo reuses the recovery point until a new edit', async t => {
  const { controller, store } = await fixture(t)
  const now = Date.now()
  t.mock.method(Date, 'now', () => now)
  const pageId = controller.getSnapshot().library.pages[0].id
  const block = textBlock(134, 284)
  block.content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '刚输入的内容' }] }] }
  controller.dispatch({ kind: 'block.set', pageId, block })
  controller.deleteBlock(pageId, block)
  controller.replayDeletion('undo')
  controller.replayDeletion('redo')
  await controller.flush()
  const library = (await store.read()).library
  const checkpoints = library.history.filter(item => item.label === '删除内容前')
  assert.equal(checkpoints.length, 1)
  assert.equal(checkpoints[0].named, false)
  assert.deepEqual(checkpoints[0].page.blocks, [block])
  assert.deepEqual(library.pages[0].blocks, [])
  controller.replayDeletion('undo')
  await controller.flush()
  assert.deepEqual(controller.deletionTarget('redo'), block)
  controller.patchBlock(pageId, block.id, { width: 570 })
  controller.replayDeletion('redo')
  await controller.flush()
  assert.equal(controller.deletionTarget('redo'), undefined)
  assert.equal((await store.read()).library.pages[0].blocks[0].width, 570)
})

test('a refreshed page invalidates stale delete confirmation and redo', async t => {
  const library = createLibrary(), pageId = library.pages[0].id, original = textBlock()
  original.content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '原来的文字' }] }] }
  library.pages[0].blocks = [original]
  const { controller, store, replace } = await fixture(t, library)
  controller.deleteBlock(pageId, original)
  controller.replayDeletion('undo')
  await controller.flush()
  const current = await store.read()
  const changed = applyCommand(current.library, { kind: 'block.patch', pageId, blockId: original.id, patch: {
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '另一台设备的文字' }] }] },
  } })
  replace({ ...current, library: changed })
  await controller.refresh()
  assert.equal(controller.deletionTarget('redo'), undefined)
  assert.throws(() => controller.deleteBlock(pageId, original), /内容已更新/)
  assert.deepEqual(controller.getSnapshot().library, changed)
  assert.throws(() => applyCommand(changed, { kind: 'block.set', pageId, index: 0, block: original }), /已存在/)
})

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

test('a copied page keeps its snapshot and image bytes after source deletion and pastes with independent identities', async t => {
  let library = createLibrary()
  const source = library.pages[0], text = { ...textBlock(80, 160), content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '复制时的正文', marks: [{ type: 'strong' }] }] }] } }
  const bytes = new Blob(['image fixture'], { type: 'image/png' })
  library = applyCommand(library, { kind: 'rename', type: 'page', id: source.id, title: '源页面' })
  library = applyCommand(library, { kind: 'block.set', pageId: source.id, block: text })
  library = applyCommand(library, { kind: 'asset.add', asset: { id: 'image', name: 'test.png', mime: bytes.type, size: bytes.size, objectId: `cyfile:${'a'.repeat(64)}` } })
  library = applyCommand(library, { kind: 'block.set', pageId: source.id, block: { id: uid(), kind: 'image', assetId: 'image', alt: 'test.png', x: 360, y: 240, width: 200, height: 100 } })
  const { controller, store, images } = await fixture(t, library)
  images.set('image', bytes)
  const copy = await controller.copyPage(source.id)
  controller.dispatch({ kind: 'rename', type: 'page', id: source.id, title: '复制后的修改' })
  controller.dispatch({ kind: 'delete', type: 'page', id: source.id })
  await controller.flush()
  controller.dispatch({ kind: 'trash.purge', id: (await store.read()).library.trash[0].id })
  const notebookId = uid(), sectionId = uid()
  controller.dispatch([{ kind: 'notebook.add', id: notebookId, title: '另一本笔记' }, { kind: 'section.add', id: sectionId, notebookId, title: '目标分区' }])
  await controller.pastePage(sectionId, copy)
  await controller.pastePage(sectionId, copy)
  const pasted = (await store.read()).library.pages
  assert.equal(pasted.length, 2)
  assert.equal(new Set(pasted.map(page => page.id)).size, 2)
  assert(pasted.every(page => page.id !== source.id && page.sectionId === sectionId && page.title === '源页面'))
  assert.deepEqual(pasted.map(page => page.order), [0, 1])
  for (const page of pasted) {
    assert.notEqual(page.blocks[0].id, text.id)
    assert.deepEqual({ ...page.blocks[0], id: text.id }, text)
    const image = page.blocks[1]
    assert(image.kind === 'image')
    assert.notEqual(image.assetId, 'image')
    assert.equal(images.get(image.assetId), bytes)
    assert.equal((await store.read()).library.assets[image.assetId].objectId, undefined)
    assert.deepEqual([image.x, image.y, image.width, image.height], [360, 240, 200, 100])
  }
  assert.notEqual(pasted[0].blocks[1].id, pasted[1].blocks[1].id)
  controller.dispatch({ kind: 'rename', type: 'page', id: pasted[0].id, title: '只修改第一份' })
  await controller.flush()
  assert.equal((await store.read()).library.pages[1].title, '源页面')
})

test('copy fails if an image is unavailable and paste rejects a removed destination without accepting partial data', async t => {
  let library = createLibrary()
  const pageId = library.pages[0].id, sectionId = library.sections[0].id
  const bytes = new Blob(['image'], { type: 'image/png' })
  library = applyCommand(library, { kind: 'asset.add', asset: { id: 'image', name: 'test.png', mime: bytes.type, size: bytes.size } })
  library = applyCommand(library, { kind: 'block.set', pageId, block: { id: uid(), kind: 'image', assetId: 'image', alt: 'test.png', x: 50, y: 180, width: 100, height: 100 } })
  const { controller, store, images } = await fixture(t, library)
  await assert.rejects(controller.copyPage(pageId), /图片尚未下载/)
  images.set('image', bytes)
  const copy = await controller.copyPage(pageId)
  controller.dispatch({ kind: 'delete', type: 'section', id: sectionId })
  await controller.flush()
  const before = await store.read()
  await assert.rejects(controller.pastePage(sectionId, copy), /分区已不存在/)
  assert.deepEqual(await store.read(), before)
  assert.equal(images.size, 1)
  assert.equal(controller.getSnapshot().saving, false)
})
