import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createHash } from 'node:crypto'
import { createLibrary, same, stableString, uid } from '../src/domain/model.ts'
import { applyCommand, textBlock } from '../src/domain/commands.ts'
import { decodeLibrary, encodeLibrary, type ObjectCodec } from '../src/storage/graph.ts'
import { createTable } from '../src/editor/tables.ts'

const codec: ObjectCodec = {
  encode(value) { const text = stableString(value); return { id: `jobj:${createHash('sha256').update(text).digest('hex')}`, text } },
  decode(id, text) { assert.equal(id, `jobj:${createHash('sha256').update(text).digest('hex')}`); return JSON.parse(text) },
}
test('document graph round-trips hierarchy, history, trash, text and layout without an index', async () => {
  let library = createLibrary(1000)
  const first = library.pages[0].id
  library = applyCommand(library, { kind: 'block.set', pageId: first, block: textBlock(234, 156) }, 2000)
  library = applyCommand(library, { kind: 'history.save', pageId: first, label: '第一版' }, 3000)
  const second = uid()
  library = applyCommand(library, { kind: 'page.add', id: second, sectionId: library.sections[0].id, title: '已删除页面' }, 4000)
  library = applyCommand(library, { kind: 'delete', type: 'page', id: second }, 5000)
  const graph = encodeLibrary(library, codec)
  const restored = await decodeLibrary(graph.rootId, async id => { const text = graph.objects.get(id); assert(text); return text }, codec)
  assert(same(restored, library))
})
test('renaming the default section preserves its identity and all page object IDs', async () => {
  const library = createLibrary(1000), section = library.sections[0]
  const before = encodeLibrary(library, codec)
  const renamed = applyCommand(library, { kind: 'rename', type: 'section', id: section.id, title: '生活记录' }, 2000)
  const after = encodeLibrary(renamed, codec)
  const ids = (graph: typeof before, kind: string) => [...graph.objects].filter(([, text]) => JSON.parse(text).kind === kind).map(([id]) => id)
  assert.notEqual(after.rootId, before.rootId)
  assert.notDeepEqual(ids(after, 'section'), ids(before, 'section'))
  assert.deepEqual(ids(after, 'page'), ids(before, 'page'))
  const restored = await decodeLibrary(after.rootId, async id => after.objects.get(id)!, codec)
  assert.deepEqual(restored.sections, [{ ...section, title: '生活记录' }])
  assert.deepEqual(restored.pages, library.pages)
})
test('table edits change the page object and round-trip through the existing graph', async () => {
  let library = createLibrary()
  const pageId = library.pages[0].id, block = textBlock(80, 180)
  const write = (value: string) => applyCommand(library, { kind: 'block.set', pageId, block: {
    ...block, content: { type: 'doc', content: [createTable(1, 2, [['进度', value]]).toJSON()] },
  } }, 2000)
  library = write('75%')
  const before = encodeLibrary(library, codec)
  library = write('100%')
  const after = encodeLibrary(library, codec)
  const pageObject = (graph: typeof before) => [...graph.objects].find(([, text]) => JSON.parse(text).kind === 'page')!
  assert.notEqual(pageObject(before)[0], pageObject(after)[0])
  assert.match(pageObject(after)[1], /100%/)
  assert.equal(before.objects.size, after.objects.size)
  const restored = await decodeLibrary(after.rootId, async id => after.objects.get(id)!, codec)
  assert(same(restored.pages, library.pages))
})
test('moving a page changes directory objects while reusing the page content object', () => {
  let library = createLibrary(1000)
  const sectionId = uid()
  library = applyCommand(library, { kind: 'section.add', id: sectionId, notebookId: library.notebooks[0].id, title: '目标' }, 2000)
  const before = encodeLibrary(library, codec)
  const moved = applyCommand(library, { kind: 'page.move', id: library.pages[0].id, sectionId }, 3000)
  const after = encodeLibrary(moved, codec)
  const pageIds = (graph: typeof before) => [...graph.objects].filter(([, text]) => JSON.parse(text).kind === 'page').map(([id]) => id)
  assert.deepEqual(pageIds(after), pageIds(before))
  assert.notEqual(after.rootId, before.rootId)
})
test('every image remains an explicit named-file dependency, including history-only images', async () => {
  let library = createLibrary(1000)
  const objectId = `cyfile:${'a'.repeat(64)}`
  library = applyCommand(library, { kind: 'asset.add', asset: { id: 'image-1', name: '截图.png', mime: 'image/png', size: 100, objectId } })
  const block = { id: uid(), kind: 'image' as const, assetId: 'image-1', alt: '截图说明', x: 80, y: 100, width: 200, height: 150 }
  library = applyCommand(library, { kind: 'block.set', pageId: library.pages[0].id, block }, 2000)
  library = applyCommand(library, { kind: 'history.save', pageId: library.pages[0].id, label: '包含截图' }, 3000)
  library = applyCommand(library, { kind: 'block.delete', pageId: library.pages[0].id, blockId: block.id }, 4000)
  const graph = encodeLibrary(library, codec)
  assert.equal(graph.assets.get('image-1')?.objectId, objectId)
  const restored = await decodeLibrary(graph.rootId, async id => graph.objects.get(id)!, codec)
  assert.equal(restored.assets['image-1'].objectId, objectId)
})
test('graph creation rejects an image without a durable remote reference', () => {
  let library = createLibrary()
  library = applyCommand(library, { kind: 'asset.add', asset: { id: 'image-1', name: '截图.png', mime: 'image/png', size: 100 } })
  library = applyCommand(library, { kind: 'block.set', pageId: library.pages[0].id, block: { id: uid(), kind: 'image', assetId: 'image-1', alt: '', x: 0, y: 0, width: 100, height: 100 } })
  assert.throws(() => encodeLibrary(library, codec), /尚未上传/)
})
test('object content tampering is detected before reconstruction', async () => {
  const graph = encodeLibrary(createLibrary(), codec)
  await assert.rejects(decodeLibrary(graph.rootId, async id => graph.objects.get(id)!.replace('我的笔记', '篡改的内容'), codec))
})
