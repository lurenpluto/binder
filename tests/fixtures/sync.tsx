import { createRoot } from 'react-dom/client'
import { Controller } from '../../src/app/controller.ts'
import { applyCommand } from '../../src/domain/commands.ts'
import { createLibrary } from '../../src/domain/model.ts'
import { App } from '../../src/ui/App.tsx'
import '../../src/ui/style.css'

async function mount() {
  let head = { version: 1, rootId: 'root-1', library: createLibrary() }
  const id = head.library.pages[0].id
  const counts = { checks: 0, downloads: 0, commits: 0, notifications: 0, syncing: 0 }
  const gate = Promise.withResolvers<void>()
  let blocked = false, fail = false
  const controller = await Controller.open('sync-test', '测试', {
    read: async () => structuredClone(head),
    readHead: async () => {
      counts.checks++
      if (blocked) await gate.promise
      if (fail) throw new Error('连接失败')
      return { version: head.version, rootId: head.rootId }
    },
    readLibrary: async () => { counts.downloads++; return structuredClone(head.library) },
    receipt: async () => null,
    commit: async submission => {
      counts.commits++
      head = { version: head.version + 1, rootId: `root-${head.version + 1}`, library: structuredClone(submission.library) }
      return structuredClone(head)
    },
    image: async () => { throw new Error('unexpected image') },
  })
  controller.subscribe(() => {
    counts.notifications++
    if (controller.getSnapshot().sync === 'syncing') counts.syncing++
  })
  const probe = {
    counts,
    async edit(title = '本机正在编辑') {
      controller.dispatch({ kind: 'rename', type: 'page', id, title })
      await controller.flush()
    },
    remoteEdit() {
      head = { version: 2, rootId: 'root-2', library: applyCommand(head.library, { kind: 'rename', type: 'page', id, title: '另一台设备' }) }
    },
    block() { blocked = true },
    release() { gate.resolve() },
    fail(value: boolean) { fail = value },
    flush: () => controller.flush(),
    title: () => head.library.pages[0].title,
  }
  Object.assign(window, { probe })
  createRoot(document.body).render(<App controller={controller} />)
  return probe
}
declare global { interface Window { probe: Awaited<ReturnType<typeof mount>> } }
void mount()
