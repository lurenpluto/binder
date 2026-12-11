import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { applyCommand, textBlock } from '../src/domain/commands.ts'
import { createLibrary, uid, validateLibrary } from '../src/domain/model.ts'

test('moving a page retains its identity, content, and attachments', () => {
  let library = createLibrary(1000)
  const original = library.pages[0]
  const block = textBlock()
  library = applyCommand(library, { kind: 'block.set', pageId: original.id, block }, 2000)
  const target = uid()
  library = applyCommand(library, { kind: 'section.add', id: target, notebookId: library.notebooks[0].id, title: '工作' }, 3000)
  library = applyCommand(library, { kind: 'page.move', id: original.id, sectionId: target }, 4000)
  assert.equal(library.pages[0].id, original.id)
  assert.equal(library.pages[0].sectionId, target)
  assert.deepEqual(library.pages[0].blocks, [block])
})

test('deleting a section archives its complete subtree; late edits cannot recreate it', () => {
  let library = createLibrary(1000)
  const original = library.pages[0]
  library = applyCommand(library, { kind: 'block.set', pageId: original.id, block: textBlock() }, 2000)
  library = applyCommand(library, { kind: 'delete', type: 'section', id: original.sectionId }, 3000)
  assert.equal(library.pages.length, 0)
  assert.equal(library.sections.length, 0)
  assert.equal(library.trash[0].pages[0].blocks.length, 1)
  assert.throws(() => applyCommand(library, { kind: 'block.set', pageId: original.id, block: textBlock() }))
  library = applyCommand(library, { kind: 'trash.restore', id: library.trash[0].id }, 4000)
  assert.equal(library.pages[0].id, original.id)
  assert.equal(library.pages[0].blocks.length, 1)
})

test('restoring a page whose parent was deleted requires a valid new destination', () => {
  let library = createLibrary(1000)
  const original = library.pages[0]
  library = applyCommand(library, { kind: 'delete', type: 'page', id: original.id }, 2000)
  const pageTrash = library.trash[0].id
  library = applyCommand(library, { kind: 'delete', type: 'section', id: original.sectionId }, 3000)
  assert.throws(() => applyCommand(library, { kind: 'trash.restore', id: pageTrash }))
  const sectionId = uid()
  library = applyCommand(library, { kind: 'section.add', id: sectionId, notebookId: library.notebooks[0].id, title: '恢复内容' })
  library = applyCommand(library, { kind: 'trash.restore', id: pageTrash, sectionId })
  assert.equal(library.pages[0].id, original.id)
  assert.equal(library.pages[0].sectionId, sectionId)
})

test('history restore preserves newer content as a named recovery point', () => {
  let library = createLibrary(1000)
  const pageId = library.pages[0].id
  library = applyCommand(library, { kind: 'rename', type: 'page', id: pageId, title: '旧标题' }, 2000)
  library = applyCommand(library, { kind: 'history.save', pageId, label: '原稿' }, 3000)
  const version = library.history.find(item => item.label === '原稿')!
  library = applyCommand(library, { kind: 'rename', type: 'page', id: pageId, title: '新标题' }, 4000)
  library = applyCommand(library, { kind: 'history.restore', id: version.id }, 5000)
  assert.equal(library.pages[0].title, '旧标题')
  assert(library.history.some(item => item.label === '恢复前的版本' && item.page.title === '新标题'))
})

test('invalid imported hierarchy, executable links, and missing assets are rejected', () => {
  const library = createLibrary()
  const dangling = structuredClone(library)
  dangling.pages[0].sectionId = 'missing'
  assert.throws(() => validateLibrary(dangling))
  const invalid = structuredClone(library)
  const block = textBlock()
  if (block.kind !== 'text') throw new Error('unexpected block')
  block.content = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '链接', marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }] }] }] }
  invalid.pages[0].blocks.push(block)
  assert.throws(() => validateLibrary(invalid))
  const image = structuredClone(library)
  image.pages[0].blocks.push({ id: uid(), kind: 'image', assetId: 'missing', alt: '', x: 0, y: 0, width: 100, height: 100 })
  assert.throws(() => validateLibrary(image))
})

test('a recovery action selected before save completion still resolves after deterministic replay', () => {
  const library = createLibrary(1000), pageId = library.pages[0].id
  const command = { kind: 'delete' as const, type: 'page' as const, id: pageId }
  const optimistic = applyCommand(library, command, 2000, () => 'delete-operation')
  const restore = { kind: 'trash.restore' as const, id: optimistic.trash[0].id }
  const durable = applyCommand(library, command, 2000, () => 'delete-operation')
  const recovered = applyCommand(durable, restore, 3000)
  assert.deepEqual(recovered.pages[0], library.pages[0])
  assert.equal(recovered.trash.length, 0)
})

test('malformed rich text is rejected before it can break the editor on import or reopen', () => {
  const library = createLibrary()
  for (const content of [
    { type: 'doc', content: [] },
    { type: 'doc', content: [{ type: 'text', text: '没有段落' }] },
    { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text' }] }] },
    { type: 'doc', content: [{ type: 'bullet_list', content: [{ type: 'paragraph' }] }] },
  ]) {
    assert.throws(() => applyCommand(library, { kind: 'block.set', pageId: library.pages[0].id, block: { ...textBlock(), kind: 'text', content } }))
  }
})
