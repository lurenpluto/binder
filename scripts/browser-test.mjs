import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { spawn } from 'node:child_process'

// Optional private libraries/fonts on minimal Linux hosts. Normal developer
// machines use their installed browser dependencies without this directory.
const local = resolve('.local/browser-libs')
const env = { ...process.env }
if (existsSync(`${local}/usr/lib/x86_64-linux-gnu/libnspr4.so`)) {
  env.LD_LIBRARY_PATH = `${local}/usr/lib/x86_64-linux-gnu${env.LD_LIBRARY_PATH ? `:${env.LD_LIBRARY_PATH}` : ''}`
}
if (existsSync(`${local}/usr/share/fonts`)) {
  const config = resolve('.local/fonts.conf'), cache = resolve('.local/font-cache')
  await mkdir(cache, { recursive: true })
  await writeFile(config, `<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><dir>${local}/usr/share/fonts</dir><cachedir>${cache}</cachedir></fontconfig>`)
  env.FONTCONFIG_FILE = config
}
const child = spawn(process.execPath, ['node_modules/@playwright/test/cli.js', 'test', ...process.argv.slice(2)], { env, stdio: 'inherit' })
child.on('error', error => { console.error(error.message); process.exitCode = 1 })
child.on('exit', code => { process.exitCode = code ?? 1 })
