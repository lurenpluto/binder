import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createLibrary, uid } from '../src/domain/model.ts'
import { applyCommand } from '../src/domain/commands.ts'
import { appendLibrary } from '../src/domain/recovery.ts'
import { exportBackup, importBackup } from '../src/storage/backup.ts'

function fixture() {
  let library = createLibrary()
  const bytes = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })
  library = applyCommand(library, { kind: 'asset.add', asset: { id: 'picture', mime: bytes.type, size: bytes.size, name: '测试图片.png' } })
  const pageId = library.pages[0].id
  library = applyCommand(library, { kind: 'block.set', pageId, block: { id: uid(), kind: 'image', assetId: 'picture', alt: '测试', x: 100, y: 100, width: 100, height: 100 } })
  library = applyCommand(library, { kind: 'history.save', pageId, label: '包含图片' })
  return { library, bytes }
}
test('portable backup includes history-only images and detects corrupt bytes', async () => {
  const { library, bytes } = fixture()
  const backup = await exportBackup(library, async () => bytes)
  const imported = await importBackup(backup)
  assert.deepEqual(imported.library, library)
  assert.deepEqual(await imported.images.get('picture')!.arrayBuffer(), await bytes.arrayBuffer())
  const corrupt = JSON.parse(await backup.text())
  corrupt.images[0].base64 = 'AAAAAAAA'
  await assert.rejects(importBackup(new Blob([JSON.stringify(corrupt)])), /大小不匹配|校验失败/)
  await assert.rejects(exportBackup(library, async () => undefined), /备份缺少完整图片/)
})
test('importing the same backup twice preserves both copies with distinct document and image identities', () => {
  const { library } = fixture()
  const first = appendLibrary(createLibrary(), library, '导入')
  const second = appendLibrary(first.library, library, '再次导入')
  assert.equal(second.library.pages.length, 3)
  assert.equal(new Set(second.library.pages.map(page => page.id)).size, 3)
  assert.notEqual(first.assetCopies[0].to, second.assetCopies[0].to)
  assert.equal(second.library.history.at(-1)!.pageId, second.library.pages.at(-1)!.id)
})
test('keeping both conflict sides preserves local edits, deleted pages and their recovery history', () => {
  const { library } = fixture()
  const pageId = library.pages[0].id
  const remote = applyCommand(library, { kind: 'rename', type: 'page', id: pageId, title: '远端内容' })
  let local = applyCommand(library, { kind: 'rename', type: 'page', id: pageId, title: '本机内容' })
  local = applyCommand(local, { kind: 'delete', type: 'page', id: pageId })
  const result = appendLibrary(remote, local, '本机冲突副本')
  assert.equal(result.library.pages[0].title, '远端内容')
  const copy = result.library.trash.at(-1)!.pages[0]
  assert.equal(copy.title, '本机内容')
  assert.notEqual(copy.id, pageId)
  assert(result.library.history.some(entry => entry.pageId === copy.id))
})
