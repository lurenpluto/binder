import { readdir, readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'

const files = ['/index.html', '/icon.svg', ...(await readdir('dist/assets')).map(name => `/assets/${name}`)]
const hash = createHash('sha256')
for (const file of files) hash.update(await readFile(`dist${file}`))
const cache = `binder-shell-${hash.digest('hex').slice(0, 16)}`
await writeFile('dist/sw.js', `const CACHE=${JSON.stringify(cache)}, FILES=${JSON.stringify(files)};
self.addEventListener('install', event => event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES))));
self.addEventListener('activate', event => event.waitUntil((async () => {
  for(const key of await caches.keys()) if(key.startsWith('binder-shell-') && key!==CACHE) await caches.delete(key);
  await self.clients.claim();
})()));
self.addEventListener('fetch', event => {
  const url=new URL(event.request.url);
  if(event.request.method!=='GET' || url.origin!==self.location.origin) return;
  if(event.request.mode==='navigate' && (url.pathname==='/' || url.pathname==='/index.html')) {
    event.respondWith(fetch(event.request).catch(()=>caches.match('/index.html'))); return;
  }
  if(FILES.includes(url.pathname)) event.respondWith(caches.match(url.pathname).then(cached=>cached || fetch(event.request)));
});
`)
console.log(`Offline shell: ${files.length} files, ${cache}`)
