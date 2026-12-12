// Disposable NFS + HomeStation integration. Never connects to the user's Zone.
// Standalone HomeStation cannot run the runtime-only caller holding proof; this
// probe uses its scratch-binding proof instead. It does NOT certify app RBAC.
import { strict as assert } from 'node:assert'
import { generateKeyPairSync, randomUUID } from 'node:crypto'
import { spawn, execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createLibrary } from '../src/domain/model.ts'
import { nativeCodec } from '../src/storage/codec.ts'
import { encodePage } from '../src/storage/graph.ts'
import { NativeRepository } from '../src/storage/native.ts'
import { PublicationLog } from '../src/storage/publications.ts'

const nfsBinary = process.env.BINDER_NFS_BIN ?? '/opt/buckyos/bin/nfs-server/nfs_server'
const homeBinary = process.env.BINDER_HOMESTATION_BIN ?? '/opt/buckyos/bin/homestation/homestation'
const { bucket, buckyos, ndn } = await import(pathToFileURL(process.env.BINDER_SDK_PATH ?? '/opt/buckyos/libexec/buckyos-tool/dist/node.mjs').href)
const root = await mkdtemp(join(tmpdir(), 'binder-homestation-'))
const children = []
let logs = ''
async function port() {
  return new Promise((resolve, reject) => {
    const server = createServer().on('error', reject)
    server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(() => resolve(port)) })
  })
}
async function launch(binary, args, endpoint) {
  const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'] }); children.push(child)
  child.on('error', error => { logs += error.message })
  for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { logs = (logs + data).slice(-8000) })
  for (let n = 0; n < 80; n++) {
    if (!child.pid || child.exitCode !== null) throw new Error(`Probe server exited: ${logs}`)
    try { await fetch(endpoint); return } catch { await new Promise(resolve => setTimeout(resolve, 100)) }
  }
  throw new Error(`Probe server did not start: ${logs}`)
}
let checks = 0
const passed = name => { checks++; console.log(`PASS ${name}`) }
try {
  const nfsPort = await port(), hsPort = await port()
  const nfs = `http://127.0.0.1:${nfsPort}`, hs = `http://127.0.0.1:${hsPort}`
  const specs = JSON.parse(execFileSync(homeBinary, ['--bucket-specs'], { encoding: 'utf8' }))
  const manifest = JSON.parse(await readFile(new URL('../dapp_meta/app.json', import.meta.url), 'utf8'))
  specs['binder.probe'] = manifest.service_config_tips
  await writeFile(join(root, 'specs.json'), JSON.stringify(specs)); await mkdir(join(root, 'files'))
  await launch(nfsBinary, ['--listen', `127.0.0.1:${nfsPort}`, '--data-dir', join(root, 'nfs'), '--named-store', join(root, 'objects'), '--bucket-specs', join(root, 'specs.json'), '--export', `home=${join(root, 'files')}`, '--log-level', 'warn'], nfs)
  const { privateKey, publicKey } = generateKeyPairSync('ed25519')
  const x = publicKey.export({ format: 'jwk' }).x, did = `did:dev:${x}`, token = randomUUID(), zone = 'binder-probe.invalid'
  await writeFile(join(root, 'home.json'), JSON.stringify({
    owner: did, user: 'alice', zone, nfs_server: nfs, workers: false, spider: false,
    private_key_pem: privateKey.export({ format: 'pem', type: 'pkcs8' }),
    tokens: { [token]: { principal: 'alice', did, app_id: 'app:binder.probe@alice' } },
    directory: { identities: { [did]: { zone, user: 'alice', public_key_x: x } }, zones: { [zone]: hs } },
  }), { mode: 0o600 })
  await launch(homeBinary, ['--listen', `127.0.0.1:${hsPort}`, '--data-dir', join(root, 'home'), '--config', join(root, 'home.json'), '--log-level', 'warn'], hs)
  const client = new bucket.BucketClient(new buckyos.kRPCClient(`${nfs}/kapi/nfs-server`), { dataPlaneBase: nfs })
  const home = new buckyos.kRPCClient(`${hs}/kapi/homestation`, token)
  const scratch = bucket.userBucketId('binder.probe', 'alice', 'share-drafts')
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/GxkAAAAASUVORK5CYII=', 'base64')
  const uploaded = await client.putBytes(scratch, 'homestation/test/1.png', new Blob([bytes], { type: 'image/png' }), { contentType: 'image/png', expiresAt: Date.now() + 7 * 86400_000 })
  assert(uploaded.obj_id.startsWith('cyfile:'))
  passed('temporary Binder bucket accepts a PNG snapshot with expiry')

  const target = await home.call('object.upload_target', { name: 'binder-1.png' })
  await client.copy({ src_bucket_id: scratch, src_key: 'homestation/test/1.png', dst_bucket_id: target.bucketId, dst_key: target.key })
  const registered = await home.call('object.register', { objId: uploaded.obj_id, key: target.key })
  assert.equal(registered.objId, uploaded.obj_id)
  passed('HomeStation registers a complete image with scratch-binding proof')

  const options = {
    buckets: client, documents: bucket.userBucketId('binder.probe', 'alice', 'documents'),
    assets: bucket.userBucketId('binder.probe', 'alice', 'assets'), codec: nativeCodec(ndn),
    localAsset: async () => undefined,
    register: async (obj_id, obj_data) => {
      const response = await fetch(nfs + '/ndm/v1/store/put_object', {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ obj_id, obj_data }),
      })
      assert(response.ok, await response.text())
    },
    list: (bucketId, query) => client.listObjects(bucketId, query),
    feed: cursor => home.call('published.list', { limit: 20, cursor }),
  }
  const library = createLibrary()
  const repository = new NativeRepository(options)
  const original = await repository.commit({ id: randomUUID(), sequence: 1, baseVersion: null, library, draft: library })
  const page = original.library.pages[0]
  const source = encodePage(page, original.library.assets, options.codec).id
  const log = new PublicationLog(options)
  const pending = await log.prepare({ pageId: page.id, service: 'homestation', source, handoffId: randomUUID(),
    snapshots: [uploaded.obj_id], preparedAt: Date.now() + 60000, target: null }) // browser clock ahead
  assert.deepEqual(await log.prepare(pending.data), pending)
  assert.deepEqual((await log.list(page.id)).records, [pending])
  assert.deepEqual((await log.candidates(pending)).posts, [])
  assert.deepEqual(await repository.read(), original)
  passed('preparation survives an ambiguous retry without changing the library or claiming a post')

  const input = { text: 'Binder 隔离发布验证', attachments: [{ id: randomUUID(), kind: 'image', name: 'binder-1.png', status: 'uploaded', object: uploaded.obj_id }], link: null, audience: { kind: 'public' } }
  const draft = await home.call('drafts.save', { draft: { mode: 'post', input } })
  assert(draft.id)
  const publishedBucket = bucket.userBucketId('homestation', 'alice', 'published')
  assert((await client.listObjects(publishedBucket, { prefix: `drafts/${draft.id}/` })).items.some(item => item.obj_id === uploaded.obj_id))
  passed('HomeStation draft retains the imported snapshot before publication')

  const published = await home.call('drafts.publish', { id: draft.id })
  assert.equal(published.stage, 'published', JSON.stringify(published))
  const resultId = published.objId ?? published.obj_id
  assert(resultId?.startsWith('cyfeed:'), JSON.stringify(published))
  await client.delete(scratch, 'homestation/test/1.png'); await client.delete(target.bucketId, target.key)
  const image = await fetch(`${hs}/home/alice/objects/${encodeURIComponent(uploaded.obj_id)}/content`)
  assert.equal(image.status, 200, await image.clone().text())
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes)
  passed('published snapshot is anonymously readable after both temporary bindings are removed')

  const item = await home.call('item.get', { objId: resultId })
  assert.equal(item.item.object.content.type, 'image')
  assert.equal(item.item.object.content.text, input.text)
  assert.equal(item.item.object.content.media[0].object, uploaded.obj_id)
  passed('published feed preserves the description and native image reference')

  const candidates = await log.candidates(pending)
  assert.equal(candidates.posts.length, 1)
  const confirmed = await log.link(pending, candidates.posts[0].target)
  assert.notEqual(confirmed.id, pending.id)
  assert.equal(confirmed.data.preparationId, pending.id)
  assert.equal(confirmed.data.target.objId, resultId)
  assert.equal(confirmed.data.target.entry, published.entry)
  assert.equal(confirmed.data.source, source)
  assert.deepEqual(await log.link(pending, candidates.posts[0].target), confirmed)
  await assert.rejects(log.link(pending, { ...confirmed.data.target, objId: 'cyfeed:' + 'a'.repeat(64) }), /其他窗口/)
  const edited = structuredClone(original.library)
  edited.pages[0].title = '新版本'
  const head = await repository.commit({ id: randomUUID(), sequence: 2, baseVersion: original.version, library: edited, draft: edited })
  assert.notEqual(encodePage(head.library.pages[0], head.library.assets, options.codec).id, source)
  assert.deepEqual((await new PublicationLog(options).list(page.id)).records, [confirmed])
  assert.equal((await client.get(options.documents, 'objects/' + pending.id)).obj_id, pending.id)
  passed('a verified owner post binds the original page version and ordered snapshots across edits and retries')

  await home.call('entry.withdraw', { entry: published.entry })
  assert.equal((await fetch(`${hs}/home/alice/objects/${encodeURIComponent(uploaded.obj_id)}/content`)).status, 404)
  assert.deepEqual((await log.candidates(pending)).posts, [])
  assert.deepEqual((await log.list(page.id)).records, [confirmed])
  passed('withdrawing the test post removes anonymous image access')
  console.log(JSON.stringify({ checks, scope: 'isolated content and retention; runtime-only app holding proof not exercised' }))
} finally {
  for (const child of children.reverse()) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) continue
    const stopped = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM')
    const timeout = setTimeout(() => child.kill('SIGKILL'), 3000)
    try { await stopped } finally { clearTimeout(timeout) }
  }
  await rm(root, { recursive: true, force: true })
}
