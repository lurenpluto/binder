import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { appIdFromDid } from 'buckyos'

const cli = process.env.BUCKYOS_CLI ?? '/opt/buckyos/bin/buckyos'
const manifest = JSON.parse(await readFile('dapp_meta/app.json', 'utf8'))
const project = JSON.parse(await readFile('package.json', 'utf8'))
if (manifest.version !== project.version) throw new Error('App and package versions differ')
manifest.presentation.links.app_icon_url = `data:image/svg+xml;base64,${(await readFile('public/icon.svg')).toString('base64')}`
await writeFile('dapp_meta/app.json', JSON.stringify(manifest, null, 2) + '\n')
const appId = appIdFromDid(manifest.did)
const runtime = await readFile('src/app/runtime.ts', 'utf8')
if (!runtime.includes(`APP_ID = '${appId}'`)) throw new Error('Runtime AppId differs from the package identity')
function run(args) {
  const result = spawnSync(cli, args, { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${args.join(' ')}: ${result.stderr}\n${result.stdout}`)
  const envelope = JSON.parse(result.stdout)
  if (!envelope.ok) throw new Error(JSON.stringify(envelope.error))
  return envelope.data
}
run(['pikg', 'build', './dapp_meta'])
run(['pikg', 'pack', './dapp_dist'])
const file = `dapp_dist/binder-${manifest.version}.pikg`
const info = run(['pikg', 'info', file])
if (!info.valid || info.app?.app_id !== appId || info.app?.version !== manifest.version) throw new Error('Package identity or integrity check failed')
const sha256 = createHash('sha256').update(await readFile(file)).digest('hex')
await mkdir('releases', { recursive: true })
const release = `releases/binder-${manifest.version}.pikg`
await copyFile(file, release)
await writeFile(`${release}.sha256`, `${sha256}  binder-${manifest.version}.pikg\n`)
await writeFile(`releases/binder-${manifest.version}-verification.json`, JSON.stringify({ info, sha256 }, null, 2) + '\n')
console.log(JSON.stringify({ file: release, appId, sha256, valid: info.valid, signed: info.app_doc_form !== 'unsigned' }, null, 2))
