import { spawn } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Writable } from 'node:stream'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { buckyos, VerifyHubClient } from 'buckyos/node'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const owner = 'lurenpluto'
const zone = 'lurenpluto.web3.buckyos.ai'
const endpoint = 'http://127.0.0.1:3180'
const appDid = 'did:bns:binder.lurenpluto'
const appId = 'binder.lurenpluto.bns.did'
const cli = '/opt/buckyos/bin/buckyos'

// This is the platform's documented Control Panel password/sudo flow. The
// password and returned token are never printed or passed in command arguments.
export async function requestAdminSession(password, fetcher = fetch) {
  const nonce = Date.now()
  const rpc = new buckyos.kRPCClient(`${endpoint}/kapi/verify-hub`, null, nonce, {
    fetcher: (url, init) => fetcher(url, { ...init, signal: AbortSignal.timeout(30_000) }),
  })
  const response = await new VerifyHubClient(rpc).sudoByPassword({
    username: owner,
    password: buckyos.hashPassword(owner, password, nonce),
    target: { kind: 'system', service_id: 'control-panel' },
    login_nonce: nonce,
    expires_in_secs: 600,
  })
  if (!response.session_token) throw new Error('认证服务没有返回管理员会话')
  return response.session_token
}

async function readPassword(signal) {
  if (!process.stdin.isTTY || !process.stderr.isTTY) throw new Error('请在交互终端运行，以便隐藏密码输入')
  const output = new Writable({ write(_chunk, _encoding, done) { done() } })
  const prompt = createInterface({ input: process.stdin, output, terminal: true, historySize: 0 })
  const cancelled = new AbortController()
  prompt.on('SIGINT', () => cancelled.abort(new Error('用户取消部署')))
  process.stderr.write(`BuckyOS ${owner} 登录密码（输入不显示）: `)
  try {
    const password = await prompt.question('', { signal: AbortSignal.any([signal, cancelled.signal]) })
    if (!password) throw new Error('密码不能为空')
    return password
  } finally {
    prompt.close()
    process.stdin.pause()
    process.stderr.write('\n')
  }
}

export function decodeCliResult(stdout, exitCode) {
  let result
  try { result = JSON.parse(stdout) }
  catch { throw new Error(`CLI 退出码 ${exitCode}，未返回有效 JSON: ${stdout.trim()}`) }
  if (result.ok === false) {
    throw Object.assign(new Error(`CLI 调用失败: ${JSON.stringify(result.error)}`), {
      code: result.error?.code,
      details: result.error?.details,
    })
  }
  if (exitCode !== 0 || result.ok !== true) throw new Error(`CLI 退出码 ${exitCode}: ${stdout.trim()}`)
  return result.data
}

async function runCli(args, signal) {
  signal.throwIfAborted()
  const child = spawn(cli, args, { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], signal })
  let stdout = ''
  child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout += chunk })
  child.stderr.pipe(process.stderr, { end: false })
  const exitCode = await new Promise((done, fail) => {
    child.once('error', fail)
    child.once('close', done)
  })
  return decodeCliResult(stdout, exitCode)
}

// Only a typed VERSION_REJECTED refusal is eligible for rebuilding. Auth,
// network, task failures and downgrades must never trigger an install retry.
export async function installBinder(run, candidate, planPath, rebuild) {
  const session = await run(['auth', 'whoami'])
  if (session.principal !== owner || session.appid !== 'control-panel') {
    throw new Error('部署会话不是 lurenpluto 的 Control Panel 会话')
  }
  console.log('管理员会话已建立，开始检查安装包和安装计划。')
  for (let attempt = 0; attempt < 2; attempt++) {
    let args = ['app', 'install', candidate.path]
    let preflight
    try { preflight = await run([...args, '--dry-run']) }
    catch (error) {
      if (error.code !== 'PLAN_REQUIRED') throw error
      // A fresh plan is only applicable when there is no installed instance.
      await run(['app', 'fetch', candidate.path, '--owner', owner, '--plan', planPath])
      args = [...args, '--plan', planPath]
      preflight = await run([...args, '--dry-run'])
    }
    const plan = preflight.plan
    if (plan?.app?.did !== appDid || plan?.owner_user_id !== owner || plan?.app?.version !== candidate.version || plan?.app?.object_id !== candidate.objectId) {
      throw new Error('预检返回的应用、所有者或包版本/内容与 Binder 部署目标不符')
    }
    if (!['FRESH_INSTALL', 'UPGRADE', 'SATISFIED'].includes(plan.plan_use) || (plan.plan_use === 'FRESH_INSTALL') !== args.includes('--plan')) {
      throw new Error(`安装计划用途异常: ${plan.plan_use}`)
    }
    console.log(JSON.stringify(preflight, null, 2))
    let submitted = { action: 'satisfied', task_id: null }
    if (plan.plan_use === 'SATISFIED') {
      console.log('相同版本和内容已安装，无需重复部署。')
    } else {
      console.log(`提交${plan.plan_use === 'UPGRADE' ? '升级' : '首次安装'}并等待任务；若超时，请查询状态，不要卸载重装。`)
      try { submitted = await run(args) }
      catch (error) {
        const rejection = error.details?.version_rejection
        if (attempt !== 0 || !rebuild || plan.plan_use !== 'UPGRADE' || error.code !== 'VERSION_REJECTED' || rejection?.code !== 'same_version_different_content' || rejection.version !== candidate.version) throw error
        console.log(`已安装 ${candidate.version} 的内容不同；当前会话不支持原版本号覆盖，将递增补丁版本后升级。`)
        const replacement = await rebuild(candidate)
        if (replacement.version !== nextPatchVersion(candidate.version) || replacement.path === candidate.path || replacement.objectId === candidate.objectId) {
          throw new Error('重新打包未返回预期的新版本，停止部署')
        }
        candidate = replacement
        continue
      }
    }
    const status = await run(['app', 'status', appDid])
    const app = await run(['app', 'get', appDid])
    return { package: candidate, submitted, status, app }
  }
}

export function nextPatchVersion(version) {
  const match = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.exec(version)
  if (!match) throw new Error(`自动递增仅支持 x.y.z 版本，请手动设置新版本: ${version}`)
  return `${match[1]}.${match[2]}.${BigInt(match[3]) + 1n}`
}

export async function bumpPatchVersion(directory, expectedVersion, build) {
  const names = ['package.json', 'package-lock.json', 'dapp_meta/app.json', 'dapp_meta/pikg.json']
  const originals = await Promise.all(names.map(name => readFile(join(directory, name), 'utf8')))
  const [project, lock, manifest, pikg] = originals.map(value => JSON.parse(value))
  if (project.version !== expectedVersion || lock.version !== expectedVersion || lock.packages?.['']?.version !== expectedVersion || manifest.version !== expectedVersion || manifest.did !== appDid || pikg.pikg_file !== `binder-${expectedVersion}.pikg`) {
    throw new Error('本地版本元数据不一致或部署期间已变更，停止自动递增')
  }
  const version = nextPatchVersion(expectedVersion)
  project.version = version; lock.version = version; lock.packages[''].version = version; manifest.version = version
  pikg.pikg_file = `binder-${version}.pikg`
  try {
    for (const [index, value] of [project, lock, manifest, pikg].entries()) {
      await writeFile(join(directory, names[index]), JSON.stringify(value, null, 2) + '\n')
    }
    return await build(version)
  } catch (error) {
    // A failed build must not leave the four version declarations inconsistent.
    for (const [index, value] of originals.entries()) await writeFile(join(directory, names[index]), value)
    throw error
  }
}

async function buildPackage(signal) {
  signal.throwIfAborted()
  const child = spawn('npm', ['run', 'package'], { cwd: root, stdio: 'inherit', signal })
  await new Promise((done, fail) => {
    child.once('error', fail)
    child.once('close', code => code === 0 ? done() : fail(new Error(`打包失败，退出码 ${code}`)))
  })
}

async function checkPackage(signal) {
  const version = JSON.parse(await readFile(join(root, 'package.json'), 'utf8')).version
  const packagePath = join(root, 'releases', `binder-${version}.pikg`)
  const info = await runCli(['pikg', 'info', packagePath], signal)
  if (!info.valid || info.app?.app_id !== appId || info.app?.version !== version || !info.app?.app_doc_object_id) {
    throw new Error('安装包校验或 Binder 身份/版本检查失败')
  }
  console.log(`已检查 Binder ${version}：${packagePath}`)
  return { path: packagePath, version, objectId: info.app.app_doc_object_id }
}

async function main() {
  const flags = process.argv.slice(2)
  const usage = '用法：node scripts/deploy-ood.mjs [--build] [--check]\n默认部署现有包；--build 先从当前源码打包；--check 仅检查本地包，不登录或安装。\n自动识别首次安装/升级；同版本不同内容会自动递增补丁版本、重新打包并升级，保留应用数据。'
  if (flags.length === 1 && flags[0] === '--help') { console.log(usage); return }
  if (flags.some(flag => !['--build', '--check'].includes(flag)) || new Set(flags).size !== flags.length) throw new Error(usage)
  const abort = new AbortController()
  const cancel = () => abort.abort(new Error('用户取消部署'))
  process.on('SIGINT', cancel)
  process.on('SIGTERM', cancel)
  let sessionDirectory
  try {
    if (flags.includes('--build')) await buildPackage(abort.signal)
    const candidate = await checkPackage(abort.signal)
    if (flags.includes('--check')) return
    let password = await readPassword(abort.signal)
    let token
    try { token = await requestAdminSession(password) } finally { password = '' }
    abort.signal.throwIfAborted()
    const local = join(root, '.local')
    await mkdir(local, { recursive: true })
    sessionDirectory = await mkdtemp(join(local, 'binder-ood-session-'))
    const tokenPath = join(sessionDirectory, 'session-token')
    await writeFile(tokenPath, token, { mode: 0o600, flag: 'wx' })
    token = undefined
    const run = (args) => runCli([
      '--zone', zone, '--endpoint', endpoint,
      '--session-token-file', tokenPath, '--non-interactive', '--yes', '--timeout', '8m', ...args,
    ], abort.signal)
    const result = await installBinder(run, candidate, join(sessionDirectory, 'install-plan.json'), async previous => {
      return bumpPatchVersion(root, previous.version, async version => {
        console.log(`正在构建升级包 ${version}（同步更新 package.json、锁文件和打包清单）。`)
        await buildPackage(abort.signal)
        return checkPackage(abort.signal)
      })
    })
    console.log(JSON.stringify(result, null, 2))
  } finally {
    if (sessionDirectory) await rm(sessionDirectory, { recursive: true, force: true })
    process.off('SIGINT', cancel)
    process.off('SIGTERM', cancel)
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch((error) => {
    // SDK/CLI errors normally redact credentials; retain that property here too.
    console.error(String(error.message).replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, '[REDACTED_TOKEN]'))
    process.exitCode = 1
  })
}
