import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { composePath, homeStationPort, SHARE_TTL_MS, type HomeStationAdapter, type SnapshotImage } from '../src/sharing/homestation.ts'
import { snapshotTiles } from '../src/sharing/layout.ts'
import { matchingPosts, type HomeStationFeed, type Publication } from '../src/sharing/publication.ts'

const version = { pageId: 'binder-test-page', source: `jobj:${'d'.repeat(64)}` }
const oid = (n: number) => `cyfile:${String(n).padStart(64, '0')}`
const images = (): SnapshotImage[] => [1, 2].map(n => ({ blob: new Blob([String(n)], { type: 'image/png' }), width: 1280, height: 500 }))
function fixture(overrides: Partial<HomeStationAdapter> = {}) {
  const uploads: string[] = [], registrations: string[] = [], opened: string[] = []
  const port = homeStationPort({
    checkIdentity: async () => {},
    upload: async (key, bytes, expiresAt) => { uploads.push(key); assert(expiresAt <= Date.now() + SHARE_TTL_MS); assert(expiresAt > Date.now()); return { obj_id: oid(Number(await bytes.text())) } },
    register: async id => { registrations.push(id); return { objId: id } },
    save: async data => ({ id: `jobj:${'c'.repeat(64)}`, data }),
    openApp: async path => { opened.push(path); return { ok: true } }, ...overrides,
  }, version)
  return { port, uploads, registrations, opened }
}

test('whole-page tiling covers every pixel in reading order and rejects oversized pages', () => {
  const tiles = snapshotTiles(1800, 3000)
  assert.equal(tiles.length, 6)
  assert.equal(tiles.reduce((sum, tile) => sum + tile.width * tile.height, 0), 1800 * 3000)
  assert.deepEqual(tiles.at(-1), { x: 1280, y: 2560, width: 520, height: 440 })
  assert.throws(() => snapshotTiles(1441, 6400), /9 张/)
  assert.throws(() => snapshotTiles(Infinity, 1), /尺寸/)
})
test('short strips extend only the final row and column before applying the nine-image limit', () => {
  assert.deepEqual(snapshotTiles(1440, 1281), [{ x: 0, y: 0, width: 1440, height: 1281 }])
  assert.deepEqual(snapshotTiles(2600, 2700), [
    { x: 0, y: 0, width: 1280, height: 1280 },
    { x: 1280, y: 0, width: 1320, height: 1280 },
    { x: 0, y: 1280, width: 1280, height: 1420 },
    { x: 1280, y: 1280, width: 1320, height: 1420 },
  ])
  assert.equal(snapshotTiles(1281, 9 * 1280 + 160).length, 9)
  assert.throws(() => snapshotTiles(1281, 9 * 1280 + 161), /9 张/)
})
test('preparing registers all attachments but opens and publishes nothing', async () => {
  const f = fixture(), source = images()
  const prepared = await f.port.prepare(source, () => {})
  assert.equal(f.uploads.length, 2); assert.equal(f.registrations.length, 2); assert.equal(f.opened.length, 0)
  assert.equal(prepared.publication.data.source, version.source)
  assert.equal(prepared.publication.data.target, null)
  assert.deepEqual(prepared.publication.data.snapshots, [oid(1), oid(2)])
  await f.port.open(prepared, '标题 & 图片')
  const compose = JSON.parse(new URLSearchParams(f.opened[0].split('?')[1]).get('compose')!)
  assert.equal(compose.text, '标题 & 图片')
  assert.deepEqual(compose.attachments.map((item: { object: string }) => item.object), [oid(1), oid(2)])
  assert(!f.opened[0].includes('token'))
  assert(!JSON.stringify(compose).includes('jobj:'))
  assert(!JSON.stringify(compose).includes(version.pageId))
})
test('a failed registration retries without uploading previous images or losing the preview', async () => {
  let fail = true
  const ids: string[] = []
  const f = fixture({ register: async id => { ids.push(id); if (id === oid(2) && fail) { fail = false; throw new Error('network') }; return { objId: id } } })
  const source = images()
  await assert.rejects(f.port.prepare(source, () => {}), /network/)
  assert.equal(f.opened.length, 0)
  const prepared = await f.port.prepare(source, () => {})
  assert.equal(f.uploads.length, 2)
  assert.deepEqual(ids, [oid(1), oid(2), oid(2)])
  await f.port.open(prepared, '')
})
test('identity change between upload and registration stops the handoff', async () => {
  let changed = false
  const f = fixture({ checkIdentity: async () => { if (changed) throw new Error('identity changed') }, upload: async () => { changed = true; return { obj_id: oid(1) } } })
  await assert.rejects(f.port.prepare(images(), () => {}), /identity/)
  assert.equal(f.registrations.length, 0); assert.equal(f.opened.length, 0)
})
test('mismatched registered identity never becomes a ready handoff', async () => {
  const f = fixture({ register: async () => ({ objId: oid(9) }) })
  await assert.rejects(f.port.prepare(images(), () => {}), /不一致/)
  await assert.rejects(f.port.open({} as never, ''), /先准备/)
})
test('rejected app opening can be retried without another upload', async () => {
  let tries = 0
  const f = fixture({ openApp: async () => ({ ok: ++tries > 1 }) })
  const prepared = await f.port.prepare(images(), () => {})
  await assert.rejects(f.port.open(prepared, ''), /未能打开/)
  await f.port.open(prepared, '')
  assert.equal(f.uploads.length, 2)
})
test('launch handles nine images and Unicode, and rejects oversized or executable references', () => {
  const attachments = Array.from({ length: 9 }, (_, n) => ({ kind: 'image' as const, name: `binder-${n + 1}.png`, object: oid(n), status: 'uploaded' as const }))
  assert(composePath(attachments, '笔'.repeat(120)).length <= 4096)
  assert.throws(() => composePath(attachments, '笔'.repeat(121)), /最多/)
  assert.throws(() => composePath([{ ...attachments[0], object: 'https://other.invalid/a.png' }], ''), /不完整/)
})

test('retry after an ambiguous record write uses one stable preparation and no extra upload', async () => {
  const writes: Publication[] = []
  const f = fixture({ save: async data => {
    writes.push(structuredClone(data))
    if (writes.length === 1) throw new Error('response lost')
    return { id: `jobj:${'a'.repeat(64)}`, data }
  } })
  const source = images()
  await assert.rejects(f.port.prepare(source, () => {}), /response lost/)
  assert.equal(f.opened.length, 0)
  const ready = await f.port.prepare(source, () => {})
  assert.deepEqual(writes[0], writes[1])
  assert.equal(f.uploads.length, 2)
  assert.equal(f.registrations.length, 2)
  await f.port.open(ready, '补充说明')
})

test('matching requires the exact, ordered media of a verified active owner post, even when descriptions change', () => {
  const saved: Publication = { ...version, preparedAt: 1000, service: 'homestation', handoffId: crypto.randomUUID(), snapshots: [oid(1), oid(2)], target: null }
  const feed: HomeStationFeed = { entries: [], cards: [] }
  for (let n = 1; n <= 10; n++) {
    const entry = `https://probe.invalid/home/alice/feed/@/p-${n}`, objId = `cyfeed:${String(n).padStart(64, '0')}`
    const attachments = n === 2 ? [2, 1] : n === 3 ? [1] : n === 4 ? [1, 2, 3] : [1, 2]
    feed.entries.push({ entry, kind: 'post', objId, publishedAt: n === 5 ? 999 : 1200,
      head: { currentObjId: objId, state: n === 6 ? 'withdrawn' : 'active' } })
    feed.cards.unshift({ item: { objId, isOwn: n !== 7, verification: n === 8 ? 'unknown' : 'verified',
      object: { entry: n === 9 ? 'unrelated' : entry, content: { type: 'image', text: `说明${n}`, media: attachments.map(value => ({ object: oid(value) })) } } } })
  }
  assert.deepEqual(matchingPosts(feed, saved).map(item => item.description), ['说明1', '说明10'])
})
