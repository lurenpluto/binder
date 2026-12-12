import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createLibrary, uid, type Library } from '../src/domain/model.ts'
import { applyCommand, textBlock } from '../src/domain/commands.ts'
import { mergeLibraries } from '../src/domain/merge.ts'
import { PreconditionFailed, SyncCoordinator, type ConfirmedCommit, type LocalRecord, type LocalRepository, type RemoteHead, type RemoteRepository, type Submission } from '../src/sync/coordinator.ts'

class Local implements LocalRepository {
  record: LocalRecord
  constructor(library: Library) { this.record = { scope: 'test', sequence: 0, syncedSequence: 0, library: structuredClone(library), base: structuredClone(library), remoteVersion: 1, remoteRootId: 'root-1', pending: null, conflict: null } }
  async read() { return structuredClone(this.record) }
  async update(change: (current: LocalRecord) => LocalRecord) { this.record = change(structuredClone(this.record)); return this.read() }
  edit(library: Library) { this.record.library = library; this.record.sequence++ }
}
class Remote implements RemoteRepository {
  head: RemoteHead
  receipts = new Map<string, RemoteHead>()
  writes = 0
  loseResponse = false
  afterCommit?: () => void
  constructor(library: Library) { this.head = { version: 1, rootId: 'root-1', library: structuredClone(library) } }
  async readHead() { return { rootId: this.head.rootId, version: this.head.version } }
  async readLibrary(rootId: string) {
    assert.equal(rootId, this.head.rootId)
    return structuredClone(this.head.library)
  }
  async receipt(id: string): Promise<ConfirmedCommit | null> { return structuredClone(this.receipts.get(id) ?? null) }
  async commit(submission: Submission) {
    const known = this.receipts.get(submission.id)
    if (known) return structuredClone(known)
    if (submission.baseVersion !== this.head.version) throw new PreconditionFailed()
    this.writes++
    this.head = { version: this.head.version + 1, rootId: `root-${this.head.version + 1}`, library: structuredClone(submission.library) }
    this.receipts.set(submission.id, structuredClone(this.head))
    this.afterCommit?.()
    if (this.loseResponse) { this.loseResponse = false; throw new Error('response lost') }
    return structuredClone(this.head)
  }
}

test('unchanged checks only read the head and the next remote edit is downloaded once', async t => {
  const library = createLibrary(), local = new Local(library), remote = new Remote(library)
  const heads = t.mock.method(remote, 'readHead')
  const loads = t.mock.method(remote, 'readLibrary')
  const writes = t.mock.method(local, 'update')
  const events: string[] = []
  const sync = new SyncCoordinator(local, remote, event => events.push(event.kind))
  await sync.sync()
  await sync.sync()
  assert.equal(heads.mock.callCount(), 2)
  assert.equal(loads.mock.callCount(), 0)
  assert.equal(writes.mock.callCount(), 0)
  assert.deepEqual(events, [])

  remote.head = { version: 2, rootId: 'root-2', library: applyCommand(library, { kind: 'rename', type: 'page', id: library.pages[0].id, title: '另一台设备' }) }
  await sync.sync()
  await sync.sync()
  assert.equal(local.record.library.pages[0].title, '另一台设备')
  assert.equal(heads.mock.callCount(), 4)
  assert.equal(loads.mock.callCount(), 1)
  assert.equal(writes.mock.callCount(), 1)
  assert.equal(remote.writes, 0)
  assert.deepEqual(events, ['syncing', 'idle'])
})

test('a new binding version for the same object reuses the base and advances the write precondition', async t => {
  const library = createLibrary(), local = new Local(library), remote = new Remote(library)
  const loads = t.mock.method(remote, 'readLibrary')
  remote.head.version = 2
  local.edit(applyCommand(library, { kind: 'rename', type: 'page', id: library.pages[0].id, title: '本机编辑' }))
  await new SyncCoordinator(local, remote).sync()
  assert.equal(loads.mock.callCount(), 0)
  assert.equal(remote.head.version, 3)
  assert.equal(remote.head.library.pages[0].title, '本机编辑')
  assert.equal(local.record.syncedSequence, 1)
  assert.equal(remote.writes, 1)
})

test('a missing head after receipt recovery is not treated as an empty new library', async () => {
  const library = createLibrary(), local = new Local(library), remote = new Remote(library)
  local.record.remoteVersion = null
  const before = await local.read()
  const missing = Object.assign(remote, { readHead: async () => null })
  await assert.rejects(new SyncCoordinator(local, missing).sync(), /入口已丢失/)
  assert.deepEqual(local.record, before)
  assert.equal(remote.writes, 0)
})

test('different fields and different pages merge without silently losing either edit', () => {
  const base = createLibrary()
  const local = applyCommand(base, { kind: 'rename', type: 'page', id: base.pages[0].id, title: '标题' })
  const remote = applyCommand(base, { kind: 'block.set', pageId: base.pages[0].id, block: textBlock() })
  const result = mergeLibraries(base, local, remote)
  assert(result.ok)
  assert.equal(result.library.pages[0].title, '标题')
  assert.equal(result.library.pages[0].blocks.length, 1)
})

test('simultaneous edits to the same field become an explicit conflict', () => {
  const base = createLibrary()
  const local = applyCommand(base, { kind: 'rename', type: 'page', id: base.pages[0].id, title: '本机' })
  const remote = applyCommand(base, { kind: 'rename', type: 'page', id: base.pages[0].id, title: '另一台设备' })
  const result = mergeLibraries(base, local, remote)
  assert(!result.ok)
  assert(result.conflicts.some(item => item.path.endsWith('.title')))
})

test('deleting a parent while another device edits a child preserves the conflict', () => {
  const base = createLibrary()
  const local = applyCommand(base, { kind: 'delete', type: 'section', id: base.sections[0].id })
  const remote = applyCommand(base, { kind: 'block.set', pageId: base.pages[0].id, block: textBlock() })
  assert.equal(mergeLibraries(base, local, remote).ok, false)
})

test('a lost acknowledgement recovers its original receipt without a duplicate commit', async () => {
  const library = createLibrary(), local = new Local(library), remote = new Remote(library)
  local.edit(applyCommand(library, { kind: 'rename', type: 'page', id: library.pages[0].id, title: '内容已提交' }))
  remote.loseResponse = true
  const sync = new SyncCoordinator(local, remote)
  await assert.rejects(sync.sync(), /response lost/)
  assert(local.record.pending)
  assert.equal(local.record.syncedSequence, 0)
  await sync.sync()
  assert.equal(remote.writes, 1)
  assert.equal(local.record.pending, null)
  assert.equal(local.record.syncedSequence, 1)
})

test('edits made while a request is in flight survive acknowledgement of the old version', async () => {
  const library = createLibrary(), local = new Local(library), remote = new Remote(library)
  const pageId = library.pages[0].id
  local.edit(applyCommand(library, { kind: 'rename', type: 'page', id: pageId, title: '版本一' }))
  remote.afterCommit = () => {
    remote.afterCommit = undefined
    local.edit(applyCommand(local.record.library, { kind: 'rename', type: 'page', id: pageId, title: '版本二' }))
  }
  await new SyncCoordinator(local, remote).sync()
  assert.equal(local.record.library.pages[0].title, '版本二')
  assert.equal(remote.head.library.pages[0].title, '版本二')
  assert.equal(remote.writes, 2)
  assert.equal(local.record.syncedSequence, 2)
})

test('remote updates merge into a pending local page without overwriting either page', async () => {
  let library = createLibrary()
  const secondId = uid()
  library = applyCommand(library, { kind: 'page.add', id: secondId, sectionId: library.sections[0].id })
  const local = new Local(library), remote = new Remote(library)
  local.edit(applyCommand(library, { kind: 'rename', type: 'page', id: library.pages[0].id, title: '本机页面' }))
  remote.head = { version: 2, rootId: 'root-2', library: applyCommand(library, { kind: 'rename', type: 'page', id: secondId, title: '远端页面' }) }
  await new SyncCoordinator(local, remote).sync()
  assert.equal(remote.head.library.pages[0].title, '本机页面')
  assert.equal(remote.head.library.pages[1].title, '远端页面')
})

test('a persistence failure cannot be reported as a synchronized edit', async () => {
  const library = createLibrary(), local = new Local(library), remote = new Remote(library)
  local.edit(applyCommand(library, { kind: 'rename', type: 'page', id: library.pages[0].id, title: '尚未同步' }))
  local.update = async () => { throw new Error('quota exceeded') }
  await assert.rejects(new SyncCoordinator(local, remote).sync(), /quota exceeded/)
  assert.equal(remote.writes, 0)
  assert.equal(local.record.syncedSequence, 0)
})

test('an old receipt without a head version cannot hide a newer remote edit or overwrite newer local input', async () => {
  const library = createLibrary(), local = new Local(library), remote = new Remote(library)
  const pageId = library.pages[0].id
  local.edit(applyCommand(library, { kind: 'rename', type: 'page', id: pageId, title: '已提交版本' }))
  remote.loseResponse = true
  const coordinator = new SyncCoordinator(local, remote)
  await assert.rejects(coordinator.sync(), /response lost/)
  remote.receipt = async id => {
    const receipt = remote.receipts.get(id)
    return receipt ? { rootId: receipt.rootId, library: structuredClone(receipt.library) } : null
  }
  local.edit(applyCommand(local.record.library, { kind: 'rename', type: 'page', id: pageId, title: '未提交的新输入' }))
  remote.head = { version: 3, rootId: 'root-3', library: applyCommand(remote.head.library, { kind: 'rename', type: 'page', id: pageId, title: '另一台设备的新输入' }) }
  await coordinator.sync()
  assert.equal(remote.writes, 1)
  assert.equal(local.record.library.pages[0].title, '未提交的新输入')
  assert.equal(local.record.conflict?.remote.library.pages[0].title, '另一台设备的新输入')
  assert.equal(local.record.syncedSequence, 1)
  assert.equal(local.record.sequence, 2)
})
