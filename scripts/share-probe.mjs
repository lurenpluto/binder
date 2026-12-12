// Read-only sharing research against a disposable NFS server. Never uses a live
// Zone, existing sessions or user files; no application feature is enabled here.
import { strict as assert } from 'node:assert'
import { generateKeyPairSync, sign } from 'node:crypto'
import { spawn } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

const sdkPath = process.env.BINDER_SDK_PATH ?? '/opt/buckyos/libexec/buckyos-tool/dist/node.mjs'
const binary = process.env.BINDER_NFS_BIN ?? '/opt/buckyos/bin/nfs-server/nfs_server'
const { bucket, buckyos, ndn } = await import(pathToFileURL(sdkPath).href)
const root = await mkdtemp(join(tmpdir(), 'binder-share-'))
const appId = 'binder.share-probe.bns.did'
const documents = bucket.userBucketId(appId, 'alice', 'documents')
const assets = bucket.userBucketId(appId, 'alice', 'assets')
const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
const claims = {
  sub: 'alice', iss: 'verify-hub', exp: Math.floor(Date.now() / 1000) + 3600,
  // The standalone binary seeds only the owner and Control Panel RBAC groups.
  // App-session issuance is covered by upstream tests/bucket.rs, not this probe.
  appid: 'control-panel', target_kind: 'system',
  principal_kind: 'user', token_use: 'session', sudo: false,
}
const input = `${encode({ alg: 'EdDSA', typ: 'JWT' })}.${encode(claims)}`
const session = `${input}.${sign(null, Buffer.from(input), privateKey).toString('base64url')}`
let server
let logs = ''
const results = []
const passed = name => { results.push(name); console.log(`PASS ${name}`) }
try {
  const port = await new Promise((resolve, reject) => {
    const socket = createServer()
    socket.on('error', reject)
    socket.listen(0, '127.0.0.1', () => {
      const port = socket.address().port
      socket.close(() => resolve(port))
    })
  })
  const endpoint = `http://127.0.0.1:${port}`
  await mkdir(join(root, 'files'))
  await writeFile(join(root, 'specs.json'), JSON.stringify({ [appId]: {
    storage_quota_mib: 64,
    buckets: {
      documents: { kind: 'object', data_policy: 'documents', versioning: false },
      assets: { kind: 'data', data_policy: 'documents', versioning: false },
    },
  } }))
  await writeFile(join(root, 'auth.json'), JSON.stringify({
    public_key: publicKey.export({ format: 'jwk' }).x, zone_owner: 'alice',
  }))
  server = spawn(binary, [
    '--data-dir', join(root, 'state'), '--export', `home=${join(root, 'files')}`,
    '--named-store', join(root, 'objects'), '--bucket-specs', join(root, 'specs.json'),
    '--auth-test-config', join(root, 'auth.json'), '--debug-api',
    '--listen', `127.0.0.1:${port}`, '--log-level', 'warn',
  ], { stdio: ['ignore', 'pipe', 'pipe'] })
  server.on('error', error => { logs += error.message })
  for (const stream of [server.stdout, server.stderr]) {
    stream.on('data', data => { logs = (logs + data).slice(-8000) })
  }
  let ready = false
  for (let attempt = 0; attempt < 80; attempt++) {
    if (server.exitCode !== null || !server.pid) throw new Error(`Test server exited: ${logs}`)
    try { await fetch(endpoint); ready = true; break } catch {
      await new Promise(resolve => setTimeout(resolve, 100))
    }
  }
  assert(ready, 'Test server did not start')
  const client = new bucket.BucketClient(new buckyos.kRPCClient(`${endpoint}/kapi/nfs-server`, session), {
    dataPlaneBase: endpoint, sessionTokenProvider: () => session,
  })
  async function object(payload) {
    const [id, encoded] = ndn.buildNamedObjectByJson('jobj', payload)
    const response = await fetch(`${endpoint}/ndm/v1/store/put_object`, {
      method: 'POST', headers: { authorization: `Bearer ${session}`, 'content-type': 'application/json' },
      body: JSON.stringify({ obj_id: String(id), obj_data: encoded }),
    })
    assert(response.ok, `Register object: ${response.status} ${await response.text()}`)
    return String(id)
  }
  const expiresAt = Date.now() + 600_000
  const readToken = (id, key) => client.createAccessToken(id, { key, actions: ['read'], expires_at: expiresAt })
  const capRead = (id, key, cap) => fetch(client.objectUrl(id, key, { token: cap.token }))
  const ndnUrl = (id, cap) => `${endpoint}/ndn/${encodeURIComponent(id)}${cap ? `?hint=${encodeURIComponent(JSON.stringify({ token: cap.token }))}` : ''}`
  const denied = async response => {
    assert([401, 403, 404].includes(response.status), `Expected refusal, got ${response.status}`)
    await response.arrayBuffer()
  }

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/GxkAAAAASUVORK5CYII=', 'base64')
  const image = await client.putBytes(assets, 'original/image', new Blob([png], { type: 'image/png' }))
  const page = {
    format: 'binder', version: 1, kind: 'page',
    data: { id: 'page-a', title: '分享实验', blocks: [{ kind: 'image', asset: { objectId: image.obj_id } }] },
  }
  const pageId = await object(page)
  const privateId = await object({ format: 'binder', version: 1, kind: 'page', data: { title: '不分享的页面' } })
  await client.put(documents, { key: 'objects/page-a', obj_id: pageId })
  await client.put(documents, { key: 'heads/library', obj_id: privateId })
  await client.put(documents, { key: 'shares/share-a/page', obj_id: pageId, if_none_match: '*' })
  await client.copy({ src_bucket_id: assets, src_key: 'original/image', dst_bucket_id: assets, dst_key: 'shares/share-a/image', if_none_match: '*' })
  const pageToken = await readToken(documents, 'shares/share-a/page')
  const imageToken = await readToken(assets, 'shares/share-a/image')
  passed('owner system session registers objects, retains a share and issues read capabilities')

  await denied(await fetch(client.objectUrl(documents, 'shares/share-a/page')))
  await denied(await fetch(ndnUrl(pageId)))
  assert.deepEqual(await (await capRead(documents, 'shares/share-a/page', pageToken)).json(), page)
  assert.deepEqual(await (await fetch(ndnUrl(pageId, pageToken))).json(), page)
  passed('anonymous readers need a capability; jobj is readable through Bucket and NDN')

  await denied(await capRead(documents, 'heads/library', pageToken))
  await denied(await capRead(documents, 'objects/page-a', pageToken))
  await denied(await capRead(assets, 'shares/share-a/image', pageToken))
  await denied(await fetch(ndnUrl(image.obj_id, pageToken)))
  assert.deepEqual(Buffer.from(await (await capRead(assets, 'shares/share-a/image', imageToken)).arrayBuffer()), png)
  passed('page capability cannot read another key or its separately bound image; image capability works')

  await assert.rejects(
    client.put(documents, { key: 'shares/share-a/image', obj_id: image.obj_id, if_none_match: '*' }),
    error => error.code === 'kind_mismatch',
  )
  passed('object bucket rejects cyfile; page and image cannot be merged into one object-bucket prefix')
  const prefixToken = await client.createAccessToken(documents, {
    prefix: 'shares/share-a/', actions: ['read'], expires_at: expiresAt,
  })
  const assetPrefixToken = await client.createAccessToken(assets, {
    prefix: 'shares/share-a/', actions: ['read'], expires_at: expiresAt,
  })
  assert.deepEqual(await (await capRead(documents, 'shares/share-a/page', prefixToken)).json(), page)
  assert.deepEqual(Buffer.from(await (await capRead(assets, 'shares/share-a/image', assetPrefixToken)).arrayBuffer()), png)
  await denied(await capRead(documents, 'heads/library', prefixToken))
  await denied(await capRead(assets, 'original/image', assetPrefixToken))
  await denied(await fetch(ndnUrl(pageId, prefixToken)))
  passed('two read-only prefix capabilities cover page and assets separately; prefix token is refused by NDN')

  await assert.rejects(client.createAccessToken(documents, { key: 'shares/share-a/page', actions: ['read'], expires_at: Date.now() + 8 * 86400_000 }))
  passed('access token lifetime over seven days is rejected')

  await client.delete(documents, 'objects/page-a')
  await client.delete(assets, 'original/image')
  assert.deepEqual(await (await capRead(documents, 'shares/share-a/page', pageToken)).json(), page)
  assert.deepEqual(Buffer.from(await (await capRead(assets, 'shares/share-a/image', imageToken)).arrayBuffer()), png)
  passed('share bindings remain readable after original bindings are removed (no GC exercised)')

  await client.put(documents, { key: 'shares/share-a/page', obj_id: privateId })
  assert.equal((await (await capRead(documents, 'shares/share-a/page', pageToken)).json()).data.title, '不分享的页面')
  await denied(await fetch(ndnUrl(pageId, pageToken)))
  passed('capability follows a rebound key; fixed-version sharing needs immutable share bindings')

  assert.equal((await client.revokeAccessToken(pageToken.token_id)).revoked, true)
  assert.equal((await client.revokeAccessToken(imageToken.token_id)).revoked, true)
  assert.equal((await client.revokeAccessToken(prefixToken.token_id)).revoked, true)
  assert.equal((await client.revokeAccessToken(assetPrefixToken.token_id)).revoked, true)
  await denied(await capRead(documents, 'shares/share-a/page', pageToken))
  await denied(await capRead(assets, 'shares/share-a/image', imageToken))
  await denied(await capRead(documents, 'shares/share-a/page', prefixToken))
  await denied(await capRead(assets, 'shares/share-a/image', assetPrefixToken))
  passed('issuer revokes page and image capabilities; subsequent reads are refused')
  console.log(JSON.stringify({ checks: results.length, results }, null, 2))
} finally {
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const stopped = new Promise(resolve => server.once('exit', resolve))
    server.kill('SIGTERM')
    const timeout = setTimeout(() => server.kill('SIGKILL'), 3000)
    try { await stopped } finally { clearTimeout(timeout) }
  }
  await rm(root, { recursive: true, force: true })
}
