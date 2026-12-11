import { readFile, readdir, writeFile } from 'node:fs/promises'
const lock = JSON.parse(await readFile('package-lock.json', 'utf8'))
const sections = ['Binder third-party notices\n\nThese notices accompany the locked production dependency set. Some packages are only used by SDK Node/tooling paths.\n']
for (const [path, item] of Object.entries(lock.packages)) {
  if (!path || item.dev) continue
  const manifest = JSON.parse(await readFile(`${path}/package.json`, 'utf8'))
  const files = (await readdir(path)).filter(name => /^(license|notice|copying)(\.|$)/i.test(name))
  let notice = `\n${'='.repeat(72)}\n${manifest.name} ${manifest.version} — ${manifest.license ?? 'see license'}\n`
  for (const file of files) {
    try { notice += `\n${file}\n${await readFile(`${path}/${file}`, 'utf8')}\n` } catch (error) { if (error.code !== 'EISDIR') throw error }
  }
  if (!files.length) notice += `\nRepository: ${typeof manifest.repository === 'object' ? manifest.repository.url : manifest.repository ?? manifest.homepage ?? ''}\n`
  sections.push(notice)
}
await writeFile('dist/THIRD-PARTY-NOTICES.txt', sections.join('\n'))
await writeFile('dist/LICENSE.txt', await readFile('LICENSE'))
console.log(`License notices: ${sections.length - 1} packages`)
