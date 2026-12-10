import type { Library } from '../domain/model.ts'
import type { LocalRecord, LocalRepository } from '../sync/coordinator.ts'

export interface ViewState { notebookId?: string; sectionId?: string; pageId?: string; positions: Record<string, { x: number; y: number }> }
const request = <T>(req: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error) })
const finished = (tx: IDBTransaction): Promise<void> => new Promise((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onabort = () => reject(tx.error ?? new Error('本机保存事务中断')); tx.onerror = () => reject(tx.error) })

export class BrowserStore implements LocalRepository {
  readonly scope: string
  private db: IDBDatabase
  private constructor(scope: string, db: IDBDatabase) { this.scope = scope; this.db = db }
  static async open(scope: string): Promise<BrowserStore> {
    const req = indexedDB.open(`binder-v1:${scope}`, 1)
    req.onupgradeneeded = () => {
      for (const name of ['records', 'assets', 'preferences']) req.result.createObjectStore(name)
    }
    const db = await request(req)
    db.onversionchange = () => db.close()
    return new BrowserStore(scope, db)
  }
  async exists(): Promise<boolean> {
    const tx = this.db.transaction('records')
    return !!await request(tx.objectStore('records').get('library'))
  }
  async initialize(library: Library, remote?: { version: number; rootId: string }): Promise<LocalRecord> {
    const tx = this.db.transaction('records', 'readwrite', { durability: 'strict' })
    const done = finished(tx), store = tx.objectStore('records')
    const known = await request(store.get('library')) as LocalRecord | undefined
    if (known) { await done; return known }
    const record: LocalRecord = { scope: this.scope, sequence: remote ? 0 : 1, syncedSequence: 0, library, base: remote ? structuredClone(library) : { schema: 1, id: 'library', notebooks: [], sections: [], pages: [], assets: {}, history: [], trash: [] }, remoteVersion: remote?.version ?? null, remoteRootId: remote?.rootId ?? null, pending: null, conflict: null }
    store.put(record, 'library'); await done
    return record
  }
  async read(): Promise<LocalRecord> {
    const tx = this.db.transaction('records')
    const record = await request(tx.objectStore('records').get('library')) as LocalRecord | undefined
    if (!record || record.scope !== this.scope) throw new Error('本机笔记库尚未初始化')
    return record
  }
  async update(change: (current: LocalRecord) => LocalRecord): Promise<LocalRecord> {
    return this.transaction(change)
  }
  async transaction(change: (current: LocalRecord) => LocalRecord, assets: { id: string; bytes: Blob }[] = []): Promise<LocalRecord> {
    const tx = this.db.transaction(['records', 'assets'], 'readwrite', { durability: 'strict' })
    const done = finished(tx), store = tx.objectStore('records')
    try {
      const current = await request(store.get('library')) as LocalRecord | undefined
      if (!current || current.scope !== this.scope) throw new Error('本机笔记库身份不匹配')
      const next = change(current)
      if (next.scope !== this.scope) throw new Error('不能跨账号写入本机笔记')
      store.put(next, 'library')
      for (const asset of assets) tx.objectStore('assets').put(asset.bytes, asset.id)
      await done
      return next
    } catch (error) {
      try { tx.abort() } catch { /* The transaction may already have aborted. */ }
      await done.catch(() => {})
      throw error
    }
  }
  async asset(id: string): Promise<Blob | undefined> {
    return request(this.db.transaction('assets').objectStore('assets').get(id))
  }
  async cacheAsset(id: string, bytes: Blob): Promise<void> {
    const tx = this.db.transaction('assets', 'readwrite'), done = finished(tx)
    tx.objectStore('assets').put(bytes, id); await done
  }
  async view(): Promise<ViewState> {
    return (await request(this.db.transaction('preferences').objectStore('preferences').get('view'))) ?? { positions: {} }
  }
  async setView(view: ViewState): Promise<void> {
    const tx = this.db.transaction('preferences', 'readwrite'), done = finished(tx)
    tx.objectStore('preferences').put(view, 'view'); await done
  }
  close(): void { this.db.close() }
}
