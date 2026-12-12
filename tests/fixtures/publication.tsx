// Test-only entry point. No SDK login or requests to a user's Zone.
import { createRoot } from 'react-dom/client'
import { Controller } from '../../src/app/controller.ts'
import { App } from '../../src/ui/App.tsx'
import { homeStationPort } from '../../src/sharing/homestation.ts'
import type { PublicationTarget, SavedPublication } from '../../src/sharing/publication.ts'
import '../../src/ui/style.css'

async function mount() {
  const controller = await Controller.open('preview-test', '测试')
  const target = { publishedAt: Date.now(), objId: 'cyfeed:' + '3'.repeat(64), entry: 'https://zone.invalid/home/test/feed/@/p-42' }
  let saved: SavedPublication | undefined
  let opened = false
  controller.createHomeStationShare = page => homeStationPort({
    checkIdentity: async () => {},
    upload: async () => ({ obj_id: 'cyfile:' + '2'.repeat(64) }),
    register: async objId => ({ objId }),
    save: async data => (saved = { id: 'jobj:' + '4'.repeat(64), data }),
    openApp: async () => { opened = true; return { ok: true } },
  }, { pageId: page.id, source: 'jobj:' + '1'.repeat(64) })
  controller.publications = {
    list: async (pageId: string) => ({ records: saved?.data.pageId === pageId ? [saved] : [] }),
    candidates: async () => ({ posts: opened ? [{ target, description: '我的图文' }] : [] }),
    link: async (item: SavedPublication, post: PublicationTarget) => (saved = { id: 'jobj:' + '5'.repeat(64), data: { ...item.data, preparationId: item.id, target: post } }),
  } as typeof controller.publications
  createRoot(document.body).render(<App controller={controller} />)
}
void mount()
