import { strict as assert } from 'node:assert'
import { generateKeyPairSync, sign } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { NativeRepository } from '../src/storage/native.ts'
import { nativeCodec } from '../src/storage/codec.ts'
import { createLibrary, uid } from '../src/domain/model.ts'
import { applyCommand, textBlock } from '../src/domain/commands.ts'
import { createTable } from '../src/editor/tables.ts'
import { PreconditionFailed, SyncCoordinator } from '../src/sync/coordinator.ts'

const sdkPath = process.env.BINDER_SDK_PATH ?? '/opt/buckyos/libexec/buckyos-tool/dist/node.mjs'
const binary = process.env.BINDER_NFS_BIN ?? '/opt/buckyos/bin/nfs-server/nfs_server'
const { ndn, ndm_proxy, bucket, buckyos } = await import(pathToFileURL(sdkPath).href)
const root = await mkdtemp(join(tmpdir(), 'binder-native-'))
const appId = 'binder.test.bns.did'
const bucketId = bucket.userBucketId(appId, 'alice', 'documents')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
function token(user, system = false) {
  const input = `${encode({ alg: 'EdDSA', typ: 'JWT' })}.${encode({
    sub: user, iss: 'verify-hub', exp: Math.floor(Date.now() / 1000) + 3600,
    ...(system ? { appid: 'control-panel', target_kind: 'system' } : { appid: appId, app_instance_id: `${appId}@${user}`, app_owner_user_id: user, target_kind: 'app' }),
    principal_kind: 'user', token_use: 'session', sudo: false,
  })}`
  return `${input}.${sign(null, Buffer.from(input), privateKey).toString('base64url')}`
}
const alice = token('alice', true)
const bob = token('bob')
const port = await new Promise((resolve, reject) => {
  const server = createServer()
  server.on('error', reject)
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port
    server.close(() => resolve(port))
  })
})
const endpoint = `http://127.0.0.1:${port}`
await mkdir(join(root, 'files'), { recursive: true })
await writeFile(join(root, 'specs.json'), JSON.stringify({ [appId]: {
  storage_quota_mib: 64,
  buckets: { documents: { kind: 'object', data_policy: 'documents', versioning: false }, assets: { kind: 'data', data_policy: 'documents', versioning: false } },
} }))
await writeFile(join(root, 'auth.json'), JSON.stringify({ public_key: publicKey.export({ format: 'jwk' }).x, zone_owner: 'alice' }))
let logs = ''
function launch() {
  const process = spawn(binary, [
  '--data-dir', join(root, 'state'), '--export', `home=${join(root, 'files')}`,
  '--named-store', join(root, 'objects'), '--bucket-specs', join(root, 'specs.json'),
  '--auth-test-config', join(root, 'auth.json'), '--debug-api',
  '--listen', `127.0.0.1:${port}`, '--log-level', 'warn',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  process.on('error', error => { logs += error.message })
  process.stdout.on('data', data => { logs = (logs + data).slice(-16000) })
  process.stderr.on('data', data => { logs = (logs + data).slice(-16000) })
  return process
}
let server = launch()
async function ready() {
  for (let attempt = 0; attempt < 80; attempt++) {
    if (server.exitCode !== null || !server.pid) throw new Error(`Isolated nfs_server exited: ${logs.slice(-3000)}`)
    try { await fetch(endpoint); return } catch { await new Promise(resolve => setTimeout(resolve, 100)) }
  }
  throw new Error(`Isolated nfs_server did not become ready: ${logs.slice(-3000)}`)
}
async function stop() {
  if (server.exitCode !== null || server.signalCode !== null || !server.pid) return
  const stopped = new Promise(resolve => server.once('exit', resolve))
  server.kill('SIGTERM')
  const timeout = setTimeout(() => server.kill('SIGKILL'), 3000)
  try { await stopped } finally { clearTimeout(timeout) }
}
const client = new bucket.BucketClient(new buckyos.kRPCClient(`${endpoint}/kapi/nfs-server`, alice), {
  dataPlaneBase: endpoint, sessionTokenProvider: () => alice,
})
const results = []
function passed(name, detail) { results.push({ name, result: 'passed', ...detail }); console.log(`PASS ${name}`) }
try {
  await ready()
  const payload = { schema: 'binder.probe.v1', text: '原生对象验证', blocks: [{ id: 'text-1', x: 32, y: 48 }] }
  const [objectId, encoded] = ndn.buildNamedObjectByJson('jobj', payload)
  assert(ndn.verifyNamedObject(objectId, payload))
  const id = String(objectId)
  passed('canonical object identity', { objectId: id })

  const direct = await fetch(client.objectUrl(bucketId, 'probe/direct'), {
    method: 'PUT', headers: { authorization: `Bearer ${alice}`, 'content-type': 'application/cyfs+json' }, body: encoded,
  })
  const directBody = await direct.text()
  console.log('Object-bucket direct PUT:', direct.status, directBody.slice(0, 700))

  const imported = await fetch(`${endpoint}/ndm/v1/import/finalize`, {
    method: 'POST', headers: { authorization: `Bearer ${alice}`, 'content-type': 'application/json' },
    body: JSON.stringify({ objects: [{ obj_id: id, obj_data: encoded }], roots: [id], auto_bind: { bucket_id: bucketId, key: `objects/${id}` } }),
  })
  const importedText = await imported.text()
  assert.equal(imported.status, 400, importedText)
  console.log('File import excludes custom objects:', importedText)
  await ndm_proxy.putObject({ obj_id: id, obj_data: encoded }, { endpoint, sessionToken: alice })
  await client.put(bucketId, { key: `objects/${id}`, obj_id: id })
  const read = await client.fetchObject(bucketId, `objects/${id}`)
  assert.deepEqual(await read.json(), payload)
  passed('structured object registration, binding and read')

  const [httpId, httpText] = ndn.buildNamedObjectByJson('jobj', { schema: 'binder.probe.v1', text: 'browser registration route' })
  const registered = await fetch(`${endpoint}/ndm/v1/store/put_object`, {
    method: 'POST', headers: { authorization: `Bearer ${alice}`, 'content-type': 'application/json' },
    body: JSON.stringify({ obj_id: String(httpId), obj_data: httpText }),
  })
  assert(registered.ok, await registered.text())
  await client.put(bucketId, { key: 'probe/http', obj_id: String(httpId) })
  assert.equal((await (await client.fetchObject(bucketId, 'probe/http')).json()).text, 'browser registration route')
  const unauthenticated = await fetch(`${endpoint}/ndm/v1/store/put_object`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ obj_id: String(httpId), obj_data: httpText }),
  })
  assert([401, 403].includes(unauthenticated.status))
  passed('HTTP registration route validates an authenticated session')

  const initial = await client.batch(bucketId, [
    { op: 'put', key: 'heads/library', obj_id: id, if_none_match: '*' },
    { op: 'put', key: 'commits/initial', obj_id: id, if_none_match: '*' },
  ])
  assert.equal(initial.length, 2)
  passed('atomic root and receipt creation')
  const head = await client.get(bucketId, 'heads/library')
  let refused = false
  try {
    await client.batch(bucketId, [
      { op: 'put', key: 'commits/refused', obj_id: id, if_none_match: '*' },
      { op: 'put', key: 'heads/library', obj_id: id, if_version: head.version + 100 },
    ])
  } catch (error) { refused = true; console.log('Expected CAS rejection:', error.code ?? error.name) }
  assert(refused, 'A stale root condition must fail')
  await assert.rejects(client.get(bucketId, 'commits/refused'))
  assert.equal((await client.get(bucketId, 'heads/library')).version, head.version)
  passed('failed CAS rolls back receipt')

  const denied = await fetch(client.objectUrl(bucketId, `objects/${id}`), { headers: { authorization: `Bearer ${bob}` } })
  assert([401, 403, 404].includes(denied.status), `Cross-user read was not denied: ${denied.status}`)
  passed('other user denied')

  await client.delete(bucketId, 'heads/library')
  const codec = nativeCodec(ndn)
  let library = createLibrary()
  const page = library.pages[0], sectionId = uid(), imageId = uid()
  library = applyCommand(library, { kind: 'section.add', id: sectionId, notebookId: library.notebooks[0].id, title: '第二分区' })
  library = applyCommand(library, { kind: 'block.set', pageId: page.id, block: textBlock() })
  const table = createTable(2, 2, [['角色', '进度'], ['测试', '75%']]).toJSON()
  table.content[0].content[0].attrs = { ...table.content[0].content[0].attrs, background: '#fff2ae', align: 'center', verticalAlign: 'middle' }
  library = applyCommand(library, { kind: 'block.set', pageId: page.id, block: {
    ...textBlock(600, 160), content: { type: 'doc', content: [table] },
  } })
  const png = new Blob([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/GxkAAAAASUVORK5CYII=', 'base64')], { type: 'image/png' })
  library = applyCommand(library, { kind: 'asset.add', asset: { id: imageId, name: 'probe.png', mime: png.type, size: png.size } })
  library = applyCommand(library, { kind: 'block.set', pageId: page.id, block: { id: uid(), kind: 'image', assetId: imageId, alt: '测试图片', x: 100, y: 400, width: 200, height: 200 } })
  const repositoryOptions = {
    buckets: client, documents: bucketId, assets: bucket.userBucketId(appId, 'alice', 'assets'), codec,
    register: (id, text) => ndm_proxy.putObject({ obj_id: id, obj_data: text }, { endpoint, sessionToken: alice }),
    localAsset: async id => id === imageId ? png : undefined,
  }
  const repository = new NativeRepository(repositoryOptions)
  const submission = { id: uid(), sequence: 1, baseVersion: null, library, draft: library }
  const saved = await repository.commit(submission)
  const reopened = await repository.read()
  assert.deepEqual(reopened, saved)
  assert.equal(reopened.library.pages[0].blocks.length, 3)
  assert.deepEqual(reopened.library.pages[0].blocks[1].content.content[0], structuredClone(table))
  passed('note table round-trip inside the native page object')
  assert.deepEqual(Buffer.from(await (await repository.image(reopened.library.assets[imageId])).arrayBuffer()), Buffer.from(await png.arrayBuffer()))
  const receipt = await repository.receipt(submission.id)
  assert.equal(receipt.rootId, saved.rootId)
  assert.equal(receipt.version, undefined)
  passed('Binder tree and image round-trip through real native storage')

  const next = applyCommand(saved.library, { kind: 'rename', type: 'page', id: page.id, title: '新版本' })
  const updated = await repository.commit({ id: uid(), sequence: 2, baseVersion: saved.version, library: next, draft: next })
  assert.notEqual(updated.rootId, saved.rootId)
  assert.equal(updated.library.pages[0].id, page.id)
  const staleId = uid()
  await assert.rejects(repository.commit({ id: staleId, sequence: 3, baseVersion: saved.version, library: saved.library, draft: saved.library }), PreconditionFailed)
  assert.equal(await repository.receipt(staleId), null)
  assert.equal((await repository.read()).rootId, updated.rootId)
  assert.equal((await repository.receipt(submission.id)).rootId, saved.rootId)
  passed('content changes identity; stale writes cannot move the current root')

  let record = { scope: 'probe', sequence: 3, syncedSequence: 2, library: applyCommand(next, { kind: 'page.move', id: page.id, sectionId }), base: next, remoteVersion: updated.version, remoteRootId: updated.rootId, pending: null, conflict: null }
  const local = { read: async () => structuredClone(record), update: async change => { record = change(structuredClone(record)); return structuredClone(record) } }
  let loseResponse = true
  const unreliable = { readHead: () => repository.readHead(), readLibrary: id => repository.readLibrary(id), receipt: id => repository.receipt(id), commit: async value => {
    const result = await repository.commit(value)
    if (loseResponse) { loseResponse = false; throw new Error('simulated response loss after native commit') }
    return result
  } }
  const coordinator = new SyncCoordinator(local, unreliable)
  await assert.rejects(coordinator.sync(), /simulated response loss/)
  assert(record.pending)
  const committedVersion = (await repository.read()).version
  await coordinator.sync()
  assert.equal(record.pending, null)
  assert.equal(record.library.pages[0].sectionId, sectionId)
  assert.equal(record.syncedSequence, 3)
  assert.equal((await repository.read()).version, committedVersion)
  passed('native commit response loss recovers without a second root update')

  const checks = []
  const readOnly = new NativeRepository({ ...repositoryOptions, buckets: {
    get: (bucketId, key) => { checks.push(key); return client.get(bucketId, key) },
  } })
  const idle = new SyncCoordinator({ read: local.read, update: async () => assert.fail('unexpected local write') }, readOnly)
  await idle.sync()
  assert.deepEqual(checks, ['heads/library'])
  passed('an idle native sync only reads the library binding')

  const stable = await repository.read()
  const interruptedId = uid()
  let registrations = 0
  const interrupted = new NativeRepository({ ...repositoryOptions, register: async (id, text) => {
    if (++registrations === 2) throw new Error('interrupted during object upload')
    await repositoryOptions.register(id, text)
  } })
  const draft = applyCommand(stable.library, { kind: 'rename', type: 'page', id: page.id, title: '部分上传' })
  await assert.rejects(interrupted.commit({ id: interruptedId, sequence: 4, baseVersion: stable.version, library: draft, draft }), /interrupted during object upload/)
  assert.equal((await repository.read()).rootId, stable.rootId)
  assert.equal(await repository.receipt(interruptedId), null)
  passed('interrupted object upload leaves the previous root fully readable')

  function device(head, library) {
    let state = { scope: 'device', sequence: 1, syncedSequence: 0, library, base: head.library, remoteVersion: head.version, remoteRootId: head.rootId, pending: null, conflict: null }
    return { read: async () => structuredClone(state), update: async change => { state = change(structuredClone(state)); return structuredClone(state) } }
  }
  const deviceA = device(stable, applyCommand(stable.library, { kind: 'rename', type: 'page', id: page.id, title: '设备甲' }))
  const deviceB = device(stable, applyCommand(stable.library, { kind: 'rename', type: 'page', id: page.id, title: '设备乙' }))
  await Promise.all([new SyncCoordinator(deviceA, repository).sync(), new SyncCoordinator(deviceB, repository).sync()])
  const sides = [await deviceA.read(), await deviceB.read()]
  assert.equal(sides.filter(side => side.conflict).length, 1)
  assert.deepEqual(new Set(sides.map(side => side.library.pages[0].title)), new Set(['设备甲', '设备乙']))
  passed('concurrent native writers preserve both sides of a same-page conflict')

  const beforeRestart = await repository.read()
  await stop()
  server = launch()
  await ready()
  assert.deepEqual(await repository.read(), beforeRestart)
  assert.equal((await repository.image(beforeRestart.library.assets[imageId])).size, png.size)
  assert.equal((await repository.receipt(submission.id)).rootId, saved.rootId)
  passed('server restart preserves the current graph, images and old commit receipts')

  console.log(JSON.stringify({ environment: 'isolated authenticated nfs_server with owner system session; not an installed Zone app or ordinary-user fixture', results }, null, 2))
} finally {
  await stop()
  if (process.env.BINDER_KEEP_PROBE === '1') console.log('Probe directory:', root)
  else await rm(root, { recursive: true, force: true })
}
