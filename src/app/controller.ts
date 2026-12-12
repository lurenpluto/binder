import { applyCommand, type Command } from '../domain/commands.ts'
import { assetIds, createLibrary, hasContent, ordered, same, uid, type Asset, type Library, type Page, type TextBlock } from '../domain/model.ts'
import type { HomeStationPort } from '../sharing/homestation.ts'
import type { PublicationLog } from '../storage/publications.ts'
import { appendLibrary } from '../domain/recovery.ts'
import { BrowserStore, type ViewState } from '../storage/local.ts'
import { exportBackup, importBackup } from '../storage/backup.ts'
import { SyncCoordinator, type LocalRecord, type RemoteHead, type RemoteRepository, type SyncEvent } from '../sync/coordinator.ts'

export interface Remote extends RemoteRepository { read(): Promise<RemoteHead | null>; image(asset: Asset): Promise<Blob> }
export interface PageCopy { page: Pick<Page, 'title' | 'blocks'>; assets: { asset: Asset; bytes: Blob }[] }
interface EmptyTextDraft { pageId: string; block: TextBlock; index: number }
export interface Snapshot { library: Library; record: LocalRecord; view: ViewState; saving: boolean; error: string | null; sync: SyncEvent['kind']; syncError: string | null; readOnly: boolean; emptyText?: EmptyTextDraft }
interface Mutation { id: string; commands: Command[]; assets: { id: string; bytes: Blob }[]; now: number }
function applyMutation(library: Library, mutation: Mutation): Library {
  // Optimistic rendering and durable replay must create the same recovery IDs.
  return mutation.commands.reduce((lib, command, index) => applyCommand(lib, command, mutation.now, () => `${mutation.id}_${index}`), library)
}

export class Controller {
  createHomeStationShare?: (page: Page, assets: Library['assets']) => HomeStationPort
  publications?: PublicationLog
  readonly store: BrowserStore
  readonly remote?: Remote
  readonly label: string
  private record: LocalRecord
  private view: ViewState
  private emptyText?: EmptyTextDraft
  private queue: Mutation[] = []
  private listeners = new Set<() => void>()
  private saving: Promise<void> | null = null
  private synchronizing: Promise<void> | null = null
  private error: string | null = null
  private syncError: string | null = null
  private syncState: SyncEvent['kind'] = 'idle'
  private timer?: ReturnType<typeof setTimeout>
  private maxTimer?: ReturnType<typeof setTimeout>
  private interval?: ReturnType<typeof setInterval>
  private lastCheck = -Infinity
  private releaseLock?: () => void
  private channel: BroadcastChannel
  private coordinator?: SyncCoordinator
  private readOnly = false
  private closed = false
  snapshot: Snapshot
  private constructor(store: BrowserStore, record: LocalRecord, view: ViewState, label: string, remote?: Remote) {
    this.store = store; this.record = record; this.view = view; this.remote = remote; this.label = label
    this.snapshot = { library: record.library, record, view, saving: false, error: null, sync: 'idle', syncError: null, readOnly: false }
    this.channel = new BroadcastChannel(`binder:${store.scope}`)
    this.channel.onmessage = () => { if (this.readOnly) void this.refresh() }
    if (remote) this.coordinator = new SyncCoordinator(store, remote, event => {
      // Finish together with the refreshed record, so the UI never shows an
      // old pending sequence between "syncing" and "synced".
      if (event.kind !== 'syncing' || this.closed) return
      this.syncState = 'syncing'
      this.syncError = null
      this.publish()
    })
  }
  static async open(scope: string, label: string, remote?: Remote): Promise<Controller> {
    const store = await BrowserStore.open(scope)
    let fetchedHead = false
    if (!await store.exists()) {
      // A new online device must read the remote root successfully. A network or
      // authorization failure must never be mistaken for an empty notebook.
      const head = await remote?.read()
      await store.initialize(head?.library ?? createLibrary(), head ?? undefined)
      fetchedHead = !!head
    }
    const controller = new Controller(store, await store.read(), await store.view(), label, remote)
    if (!navigator.locks) throw new Error('当前浏览器缺少安全的多窗口编辑锁，请使用新版浏览器。')
    await new Promise<void>((resolve, reject) => {
      void navigator.locks.request(`binder-editor:${scope}`, { ifAvailable: true }, lock => {
        controller.readOnly = !lock
        resolve()
        if (lock) return new Promise<void>(release => { controller.releaseLock = release })
      }).catch(reject)
    })
    controller.publish()
    if (!controller.readOnly && remote) {
      controller.interval = setInterval(() => void controller.checkForUpdates(), 15000)
      if (fetchedHead) controller.lastCheck = performance.now()
      else void controller.checkForUpdates()
    }
    return controller
  }
  subscribe = (listener: () => void): (() => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener) }
  getSnapshot = (): Snapshot => this.snapshot
  private publish(): void {
    let library = this.record.library
    try { for (const mutation of this.queue) library = applyMutation(library, mutation) }
    catch (error) { this.error = message(error); library = this.snapshot.library }
    this.snapshot = { library, record: this.record, view: this.view, saving: this.queue.length > 0, error: this.error, sync: this.syncState, syncError: this.syncError, readOnly: this.readOnly, emptyText: this.emptyText }
    for (const listener of this.listeners) listener()
  }
  dispatch(commands: Command | Command[], assets: Mutation['assets'] = []): void {
    if (this.readOnly || this.closed) throw new Error('当前窗口仅供查看')
    const mutation = { id: uid(), commands: Array.isArray(commands) ? commands : [commands], assets, now: Date.now() }
    // Validate before accepting an optimistic change.
    applyMutation(this.snapshot.library, mutation)
    this.queue.push(mutation); this.publish()
    if (!this.error) void this.flush().catch(() => {})
  }
  // A focused empty editor lives outside the library. Keeping its ID and slot
  // lets ProseMirror retain focus, formatting and undo across the last deletion.
  beginText(pageId: string, block: TextBlock): void {
    const page = this.snapshot.library.pages.find(item => item.id === pageId)
    if (!page || this.readOnly || this.closed) return
    this.emptyText = { pageId, block, index: page.blocks.length }
    this.publish()
  }
  discardEmptyText(pageId: string, blockId: string): void {
    if (this.emptyText?.pageId !== pageId || this.emptyText.block.id !== blockId) return
    this.emptyText = undefined
    this.publish()
  }
  patchBlock(pageId: string, blockId: string, patch: Extract<Command, { kind: 'block.patch' }>['patch']): void {
    if (this.readOnly || this.closed) return
    const draft = this.emptyText
    if (draft?.pageId === pageId && draft.block.id === blockId) {
      const block = { ...draft.block, ...patch }
      if (!hasContent(block.content)) {
        this.emptyText = { ...draft, block }
        this.publish()
        return
      }
      this.emptyText = undefined
      this.dispatch({ kind: 'block.set', pageId, block, index: draft.index })
      return
    }
    if (patch.content && !hasContent(patch.content)) {
      const page = this.snapshot.library.pages.find(item => item.id === pageId)
      const index = page?.blocks.findIndex(block => block.id === blockId) ?? -1
      const block = page?.blocks[index]
      if (block?.kind !== 'text') return
      this.emptyText = { pageId, index, block: { ...block, ...patch } }
      this.dispatch({ kind: 'block.delete', pageId, blockId })
      return
    }
    this.dispatch({ kind: 'block.patch', pageId, blockId, patch })
  }
  async flush(): Promise<void> {
    if (this.saving) return this.saving
    this.error = null
    if (!this.queue.length) return
    this.saving = (async () => {
      while (this.queue.length) {
        const mutation = this.queue[0]
        this.record = await this.store.transaction(current => ({ ...current, sequence: current.sequence + 1,
          library: applyMutation(current.library, mutation),
        }), mutation.assets)
        this.queue.shift(); this.publish(); this.channel.postMessage('changed')
      }
      this.schedule()
    })().catch(error => { this.error = message(error); this.publish(); throw error }).finally(() => { this.saving = null })
    return this.saving
  }
  private schedule(): void {
    if (!this.remote || this.readOnly || this.closed) return
    clearTimeout(this.timer)
    const submit = () => {
      this.cancelSchedule()
      if (navigator.onLine !== false) void this.sync()
    }
    this.timer = setTimeout(submit, 1000)
    this.maxTimer ??= setTimeout(submit, 5000)
  }
  private cancelSchedule(): void {
    clearTimeout(this.timer); clearTimeout(this.maxTimer)
    this.timer = this.maxTimer = undefined
  }
  async checkForUpdates(): Promise<void> {
    if (navigator.onLine === false || this.record.conflict || this.synchronizing || this.saving || this.maxTimer !== undefined) return
    if (globalThis.document?.hidden && !this.record.pending && this.record.sequence === this.record.syncedSequence) return
    // Browser focus, visibility and App Frame focus often arrive together.
    if (performance.now() - this.lastCheck < 1000) return
    await this.sync()
  }
  async refresh(): Promise<void> {
    if (this.queue.length) return
    const record = await this.store.read()
    if (!this.queue.length && record.sequence >= this.record.sequence) { this.record = record; this.publish() }
  }
  async sync(): Promise<void> {
    if (!this.coordinator || this.readOnly || this.closed || this.error) return
    if (this.synchronizing) {
      const sequence = this.record.sequence
      await this.synchronizing
      // The edit timer can expire while a slow idle check is still in flight.
      if (!this.syncError && !this.record.conflict && this.record.syncedSequence < sequence) await this.sync()
      return
    }
    this.lastCheck = performance.now()
    this.cancelSchedule()
    this.synchronizing = this.runSync(this.coordinator).finally(() => { this.synchronizing = null })
    return this.synchronizing
  }
  private async runSync(coordinator: SyncCoordinator): Promise<void> {
    let failure: string | null = null
    try {
      await this.flush()
      this.cancelSchedule()
      await navigator.locks.request(`binder-sync:${this.store.scope}`, () => coordinator.sync())
    } catch (error) { failure = message(error) }
    if (this.closed) return
    const active = this.syncState === 'syncing'
    if (!active && this.syncError === failure) return
    this.syncError = failure
    this.syncState = failure ? 'error' : 'idle'
    // After an error the previous transfer may have reached IndexedDB even
    // if refreshing the editor failed. Read it again before clearing the error.
    if (active || !failure) {
      try { await this.refresh() }
      catch (error) { this.syncError = message(error); this.syncState = 'error'; this.publish() }
      if (active && !this.closed) this.channel.postMessage('changed')
    } else this.publish()
  }
  select(pageId?: string, sectionId?: string, notebookId?: string): void {
    const library = this.snapshot.library
    const page = library.pages.find(item => item.id === pageId)
    const section = library.sections.find(item => item.id === (page?.sectionId ?? sectionId))
    this.view = { ...this.view, pageId: page?.id, sectionId: section?.id, notebookId: section?.notebookId ?? notebookId }
    this.publish(); void this.store.setView(this.view).catch(error => { this.error = message(error); this.publish() })
  }
  position(pageId: string, x: number, y: number): void {
    this.view = { ...this.view, positions: { ...this.view.positions, [pageId]: { x, y } } }
    void this.store.setView(this.view).catch(() => {})
  }
  async image(id: string): Promise<Blob> {
    const pending = this.queue.flatMap(item => item.assets).find(item => item.id === id)
    if (pending) return pending.bytes
    const bytes = await this.store.asset(id)
    if (bytes) return bytes
    const asset = this.snapshot.library.assets[id]
    if (!asset || !this.remote) throw new Error('图片尚未下载到本机，请联网后重试')
    const downloaded = await this.remote.image(asset)
    await this.store.cacheAsset(id, downloaded)
    return downloaded
  }
  async addImage(pageId: string, file: File, x: number, y: number): Promise<void> {
    if (!/^image\/(png|jpeg|webp|gif|avif)$/.test(file.type) || file.size > 32 * 1024 * 1024 || !file.size) throw new Error('请选择不超过 32 MiB 的 PNG、JPEG、WebP、GIF 或 AVIF 图片')
    const bitmap = await createImageBitmap(file)
    const width = Math.max(64, Math.min(bitmap.width, 560)), height = Math.max(24, Math.round(width * bitmap.height / bitmap.width))
    bitmap.close()
    const assetId = uid()
    this.dispatch([
      { kind: 'asset.add', asset: { id: assetId, name: file.name || '粘贴的图片', mime: file.type, size: file.size } },
      { kind: 'block.set', pageId, block: { id: uid(), kind: 'image', assetId, alt: file.name || '粘贴的图片', x, y, width, height } },
    ], [{ id: assetId, bytes: file }])
    await this.flush()
  }
  async copyPage(pageId: string): Promise<PageCopy> {
    const library = this.snapshot.library
    const page = library.pages.find(item => item.id === pageId)
    if (!page) throw new Error('要复制的页面已不存在')
    const copy = structuredClone({ title: page.title, blocks: page.blocks })
    const ids = [...new Set(copy.blocks.flatMap(block => block.kind === 'image' ? [block.assetId] : []))]
    const assets = await Promise.all(ids.map(async id => ({ asset: structuredClone(library.assets[id]), bytes: await this.image(id) })))
    return { page: copy, assets }
  }
  async pastePage(sectionId: string, copy: PageCopy): Promise<void> {
    const id = uid(), remapped = new Map(copy.assets.map(({ asset }) => [asset.id, uid()]))
    const assets = copy.assets.map(({ asset, bytes }) => ({ id: remapped.get(asset.id)!, bytes }))
    const commands: Command[] = copy.assets.map(({ asset }) => {
      const { objectId: _objectId, ...metadata } = asset
      return { kind: 'asset.add', asset: { ...metadata, id: remapped.get(asset.id)! } }
    })
    commands.push({ kind: 'page.add', id, sectionId, title: copy.page.title, blocks: structuredClone(copy.page.blocks).map(block =>
      block.kind === 'image' ? { ...block, id: uid(), assetId: remapped.get(block.assetId)! } : { ...block, id: uid() },
    ) })
    // The copied document and all of its image bytes share one durable write.
    this.dispatch(commands, assets)
    await this.flush()
    this.select(id)
  }
  backup(): Promise<Blob> { return exportBackup(this.snapshot.library, id => this.image(id)) }
  async import(blob: Blob): Promise<void> {
    if (this.readOnly || this.closed) throw new Error('当前窗口仅供查看')
    await this.flush()
    const source = await importBackup(blob)
    for (const bytes of source.images.values()) {
      try { (await createImageBitmap(bytes)).close() }
      catch { throw new Error('备份包含无法读取的图片；本机笔记未修改') }
    }
    const before = this.record
    const copied = appendLibrary(before.library, source.library, '导入')
    const assets = copied.assetCopies.map(item => ({ id: item.to, bytes: source.images.get(item.from)! }))
    this.record = await this.store.transaction(current => {
      if (!same(current, before)) throw new Error('笔记刚刚变化，请重试导入')
      return { ...current, library: copied.library, sequence: current.sequence + 1 }
    }, assets)
    this.publish(); this.select(undefined, undefined, copied.notebookIds[0]); this.schedule(); this.channel.postMessage('changed')
  }
  async keepBoth(): Promise<void> {
    if (this.readOnly || this.closed) throw new Error('当前窗口仅供查看')
    await this.flush()
    const before = this.record
    const conflict = before.conflict
    if (!conflict) return
    const copied = appendLibrary(conflict.remote.library, before.library, '本机恢复副本')
    const assets = await Promise.all(copied.assetCopies.map(async item => ({ id: item.to, bytes: await this.image(item.from) })))
    this.record = await this.store.transaction(current => {
      if (this.queue.length || !same(current, before)) throw new Error('笔记刚刚变化，请重试')
      return { ...current, library: copied.library, base: conflict.remote.library, remoteRootId: conflict.remote.rootId, remoteVersion: conflict.remote.version ?? null, sequence: current.sequence + 1, pending: null, conflict: null }
    }, assets)
    this.publish(); this.schedule(); this.channel.postMessage('changed')
  }
  async cacheImages(): Promise<void> {
    for (const id of assetIds(this.snapshot.library)) await this.image(id)
  }
  close(): void {
    this.closed = true; this.coordinator?.stop()
    this.cancelSchedule(); clearInterval(this.interval)
    this.channel.close(); this.releaseLock?.(); this.store.close()
  }
}
export const message = (error: unknown): string => error instanceof Error ? error.message : '操作失败，请重试'
export function selection(snapshot: Snapshot) {
  const { library, view } = snapshot
  const notebook = library.notebooks.find(item => item.id === view.notebookId) ?? ordered(library.notebooks)[0]
  const sections = ordered(library.sections.filter(item => item.notebookId === notebook?.id))
  const section = sections.find(item => item.id === view.sectionId) ?? sections[0]
  const pages = ordered(library.pages.filter(item => item.sectionId === section?.id))
  const page = pages.find(item => item.id === view.pageId) ?? pages[0]
  return { notebook, sections, section, pages, page }
}
