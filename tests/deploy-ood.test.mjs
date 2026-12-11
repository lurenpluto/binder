import assert from 'node:assert/strict'
import { beforeEach, test } from 'node:test'
import { buckyos } from 'buckyos/node'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { bumpPatchVersion, decodeCliResult, installBinder, nextPatchVersion, requestAdminSession } from '../scripts/deploy-ood.mjs'

beforeEach(t => { t.mock.method(console, 'log', () => {}) })

test('OOD authentication uses the documented Control Panel sudo target and a hashed password', async () => {
  const token = await requestAdminSession('test-only-password', async (url, init) => {
    assert.equal(String(url), 'http://127.0.0.1:3180/kapi/verify-hub')
    const body = JSON.parse(init.body)
    assert.equal(body.method, 'sudo_by_password')
    assert.deepEqual(body.params.target, { kind: 'system', service_id: 'control-panel' })
    assert.equal(body.params.username, 'lurenpluto')
    assert.equal(body.params.password, buckyos.hashPassword('lurenpluto', 'test-only-password', body.params.login_nonce))
    assert.ok(!init.body.includes('test-only-password'))
    assert.equal(body.params.expires_in_secs, 600)
    return Response.json({ result: { session_token: 'test-only-session' }, sys: [body.sys[0]] })
  })
  assert.equal(token, 'test-only-session')
})

const appDid = 'did:bns:binder.lurenpluto'
const candidate = { path: '/binder-0.1.0.pikg', version: '0.1.0', objectId: 'appdoc:original' }
const replacement = { path: '/binder-0.1.1.pikg', version: '0.1.1', objectId: 'appdoc:new' }
const session = { principal: 'lurenpluto', appid: 'control-panel' }
const refusal = (code, details = {}) => Object.assign(new Error(code), { code, details })
const sameVersion = () => refusal('VERSION_REJECTED', { version_rejection: { code: 'same_version_different_content', version: candidate.version } })
const preflight = (planUse, pkg = candidate) => ({ plan: {
  plan_use: planUse, app: { did: appDid, version: pkg.version, object_id: pkg.objectId }, owner_user_id: 'lurenpluto',
} })
const readResult = args => args[1] === 'status' ? { state: 'test-ready' } : args[1] === 'get' ? { entry: 'test-entry' } : {}

test('CLI JSON error codes and version rejection details survive nonzero exit status', () => {
  assert.throws(() => decodeCliResult(JSON.stringify({ ok: false, error: { code: 'VERSION_REJECTED', message: 'different content', details: sameVersion().details } }), 5), error => {
    assert.equal(error.code, 'VERSION_REJECTED')
    assert.deepEqual(error.details, sameVersion().details)
    return true
  })
  assert.deepEqual(decodeCliResult('{"ok":true,"data":{"valid":true}}', 0), { valid: true })
  assert.throws(() => decodeCliResult('not JSON', 1), /未返回有效 JSON/)
  assert.throws(() => decodeCliResult('{"ok":true,"data":{}}', 1), /退出码 1/)
})

test('OOD deployment stops before staging when the session has the wrong principal', async () => {
  const calls = []
  await assert.rejects(installBinder(async args => {
    calls.push(args)
    return { principal: 'ood1', appid: 'buckycli' }
  }, candidate, '/plan'), /Control Panel/)
  assert.deepEqual(calls, [['auth', 'whoami']])
})

test('first installation creates a fresh plan only after PLAN_REQUIRED, then waits and reads status', async () => {
  const calls = []
  const result = await installBinder(async args => {
    calls.push(args)
    if (args[0] === 'auth') return session
    if (args.includes('--dry-run')) {
      if (!args.includes('--plan')) throw refusal('PLAN_REQUIRED')
      return preflight('FRESH_INSTALL')
    }
    if (args[1] === 'install') return { action: 'fresh_install', task_id: 'task-new' }
    return readResult(args)
  }, candidate, '/plan')
  assert.deepEqual(calls, [
    ['auth', 'whoami'],
    ['app', 'install', candidate.path, '--dry-run'],
    ['app', 'fetch', candidate.path, '--owner', 'lurenpluto', '--plan', '/plan'],
    ['app', 'install', candidate.path, '--plan', '/plan', '--dry-run'],
    ['app', 'install', candidate.path, '--plan', '/plan'],
    ['app', 'status', appDid],
    ['app', 'get', appDid],
  ])
  assert.deepEqual(result, { package: candidate, submitted: { action: 'fresh_install', task_id: 'task-new' }, status: { state: 'test-ready' }, app: { entry: 'test-entry' } })
})

test('an existing application upgrades without fetching or submitting a fresh-install plan', async () => {
  const calls = []
  const result = await installBinder(async args => {
    calls.push(args)
    if (args[0] === 'auth') return session
    if (args.includes('--dry-run')) return preflight('UPGRADE', replacement)
    if (args[1] === 'install') return { action: 'upgrade', task_id: 'task-upgrade' }
    return readResult(args)
  }, replacement, '/old-plan')
  assert.deepEqual(calls, [
    ['auth', 'whoami'], ['app', 'install', replacement.path, '--dry-run'], ['app', 'install', replacement.path],
    ['app', 'status', appDid], ['app', 'get', appDid],
  ])
  assert.equal(result.submitted.task_id, 'task-upgrade')
})

test('same version and content are satisfied without submitting a task', async () => {
  const calls = []
  const result = await installBinder(async args => {
    calls.push(args)
    if (args[0] === 'auth') return session
    if (args.includes('--dry-run')) return preflight('SATISFIED')
    assert.notEqual(args[1], 'install')
    return readResult(args)
  }, candidate, '/plan', () => assert.fail('must not rebuild unchanged content'))
  assert.equal(result.submitted.action, 'satisfied')
  assert.equal(result.submitted.task_id, null)
  assert.equal(calls.length, 4)
})

test('preflight errors other than PLAN_REQUIRED never fall back to first installation', async () => {
  for (const code of ['PERMISSION_DENIED', 'NETWORK_ERROR', 'PLAN_NOT_APPLICABLE', 'INTERNAL_ERROR']) {
    const calls = []
    await assert.rejects(installBinder(async args => {
      calls.push(args)
      if (args[0] === 'auth') return session
      throw refusal(code)
    }, candidate, '/plan'), { code })
    assert.equal(calls.length, 2)
    assert.ok(calls.every(args => !args.includes('--policy') && args[1] !== 'fetch'))
  }
})

test('preflight must match the package identity, owner, version, content and plan use', async () => {
  for (const patch of [
    { app: { did: 'did:bns:another.lurenpluto' } }, { owner_user_id: 'another' },
    { app: { version: '9.0.0' } }, { app: { object_id: 'appdoc:other' } },
    { plan_use: 'FRESH_INSTALL' }, { plan_use: 'UNKNOWN' },
  ]) {
    const inspection = preflight('UPGRADE')
    inspection.plan = { ...inspection.plan, ...patch, app: { ...inspection.plan.app, ...patch.app } }
    await assert.rejects(installBinder(async args => {
      if (args[0] === 'auth') return session
      assert.ok(args.includes('--dry-run'))
      return inspection
    }, candidate, '/plan'), /部署目标不符|用途异常/)
  }
})

test('same-version changed content is rebuilt once with a higher patch version and re-preflighted', async () => {
  const calls = [], rebuilds = []
  const result = await installBinder(async args => {
    calls.push(args)
    if (args[0] === 'auth') return session
    if (args.includes('--dry-run')) return preflight('UPGRADE', args[2] === candidate.path ? candidate : replacement)
    if (args[1] === 'install') {
      if (args[2] === candidate.path) throw sameVersion()
      return { action: 'upgrade', task_id: 'task-replacement' }
    }
    return readResult(args)
  }, candidate, '/plan', async previous => { rebuilds.push(previous); return replacement })
  assert.deepEqual(rebuilds, [candidate])
  assert.deepEqual(calls, [
    ['auth', 'whoami'], ['app', 'install', candidate.path, '--dry-run'], ['app', 'install', candidate.path],
    ['app', 'install', replacement.path, '--dry-run'], ['app', 'install', replacement.path],
    ['app', 'status', appDid], ['app', 'get', appDid],
  ])
  assert.equal(result.package.version, '0.1.1')
  assert.equal(result.submitted.task_id, 'task-replacement')
  assert.ok(calls.every(args => !args.includes('--policy') && !args.includes('uninstall')))
})

test('downgrades, permissions, blockers and ambiguous task errors stop without rebuilding or retrying', async () => {
  for (const error of [
    refusal('VERSION_REJECTED', { version_rejection: { code: 'downgrade', installed: '1.0.0', offered: '0.1.0' } }),
    refusal('VERSION_REJECTED', { version_rejection: { code: 'same_version_different_content', version: '9.9.9' } }),
    refusal('PERMISSION_DENIED'), refusal('INSTALL_BLOCKED'), refusal('TIMEOUT', { task_id: 'task-running' }),
  ]) {
    const calls = []
    await assert.rejects(installBinder(async args => {
      calls.push(args)
      if (args[0] === 'auth') return session
      if (args.includes('--dry-run')) return preflight('UPGRADE')
      throw error
    }, candidate, '/plan', () => assert.fail('must not rebuild')), error)
    assert.equal(calls.length, 3)
  }
})

test('a failed rebuild or a second version rejection cannot cause an unbounded deployment loop', async () => {
  for (const failedBuild of [true, false]) {
    let builds = 0, submissions = 0
    await assert.rejects(installBinder(async args => {
      if (args[0] === 'auth') return session
      if (args.includes('--dry-run')) return preflight('UPGRADE', args[2] === candidate.path ? candidate : replacement)
      submissions++
      throw refusal('VERSION_REJECTED', { version_rejection: { code: 'same_version_different_content', version: args[2] === candidate.path ? candidate.version : replacement.version } })
    }, candidate, '/plan', async () => {
      builds++
      if (failedBuild) throw new Error('build failed')
      return replacement
    }), failedBuild ? /build failed/ : /VERSION_REJECTED/)
    assert.equal(builds, 1)
    assert.equal(submissions, failedBuild ? 1 : 2)
  }
})

async function projectFixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'binder-deploy-test-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  await mkdir(join(directory, 'dapp_meta'))
  const files = {
    'package.json': { name: 'binder', version: '0.1.0', scripts: { package: 'existing build' } },
    'package-lock.json': { version: '0.1.0', packages: { '': { version: '0.1.0' }, 'node_modules/example': { version: '2.0.0' } } },
    'dapp_meta/app.json': { did: appDid, version: '0.1.0', service_config_tips: { buckets: { documents: { data_policy: 'documents' } } } },
    'dapp_meta/pikg.json': { pikg_file: 'binder-0.1.0.pikg', output_dir: '../dapp_dist' },
  }
  for (const [name, value] of Object.entries(files)) await writeFile(join(directory, name), JSON.stringify(value, null, 2) + '\n')
  return { directory, files }
}

test('patch version bump updates all manifests and lockfile while retaining app data declarations', async t => {
  const { directory, files } = await projectFixture(t)
  const result = await bumpPatchVersion(directory, '0.1.0', async version => {
    assert.equal(version, '0.1.1')
    const current = Object.fromEntries(await Promise.all(Object.keys(files).map(async name => [name, JSON.parse(await readFile(join(directory, name), 'utf8'))])))
    assert.equal(current['package.json'].version, version)
    assert.equal(current['package-lock.json'].version, version)
    assert.equal(current['package-lock.json'].packages[''].version, version)
    assert.equal(current['package-lock.json'].packages['node_modules/example'].version, '2.0.0')
    assert.equal(current['dapp_meta/app.json'].version, version)
    assert.deepEqual(current['dapp_meta/app.json'].service_config_tips, files['dapp_meta/app.json'].service_config_tips)
    assert.equal(current['dapp_meta/pikg.json'].pikg_file, 'binder-0.1.1.pikg')
    return replacement
  })
  assert.deepEqual(result, replacement)
})

test('a failed rebuild restores the original version files byte for byte', async t => {
  const { directory, files } = await projectFixture(t)
  await assert.rejects(bumpPatchVersion(directory, '0.1.0', async () => { throw new Error('package failed') }), /package failed/)
  for (const [name, value] of Object.entries(files)) assert.equal(await readFile(join(directory, name), 'utf8'), JSON.stringify(value, null, 2) + '\n')
})

test('automatic bump refuses inconsistent metadata and non-stable version formats', async t => {
  const { directory, files } = await projectFixture(t)
  await writeFile(join(directory, 'dapp_meta/app.json'), JSON.stringify({ ...files['dapp_meta/app.json'], version: '0.2.0' }))
  await assert.rejects(bumpPatchVersion(directory, '0.1.0', () => assert.fail('must not build')), /元数据不一致/)
  assert.equal(JSON.parse(await readFile(join(directory, 'package.json'), 'utf8')).version, '0.1.0')
  for (const version of ['0.1.0-beta', '01.2.3', '0.1', 'no-version']) assert.throws(() => nextPatchVersion(version), /仅支持/)
  assert.equal(nextPatchVersion('0.1.9'), '0.1.10')
})
