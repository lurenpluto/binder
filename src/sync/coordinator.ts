import { same, uid, type Library } from '../domain/model.ts'
import { mergeLibraries, type Conflict } from '../domain/merge.ts'

export interface ConfirmedCommit { version?: number; rootId: string; library: Library }
export interface RemoteHead extends ConfirmedCommit { version: number }
export interface Submission { id: string; sequence: number; baseVersion: number | null; library: Library; draft: Library }
export interface StoredConflict { base: Library; local: Library; remote: ConfirmedCommit; conflicts: Conflict[] }
export interface LocalRecord {
  scope: string
  sequence: number
  syncedSequence: number
  library: Library
  base: Library
  remoteVersion: number | null
  remoteRootId: string | null
  pending: Submission | null
  conflict: StoredConflict | null
}
export interface LocalRepository {
  read(): Promise<LocalRecord>
  update(change: (current: LocalRecord) => LocalRecord): Promise<LocalRecord>
}
export interface RemoteRepository {
  read(): Promise<RemoteHead | null>
  receipt(id: string): Promise<ConfirmedCommit | null>
  commit(submission: Submission): Promise<RemoteHead>
}
export class PreconditionFailed extends Error { constructor() { super('远端版本已变化'); this.name = 'PreconditionFailed' } }
export type SyncEvent = { kind: 'syncing' | 'idle' | 'conflict' } | { kind: 'error'; message: string }

export class SyncCoordinator {
  private running: Promise<void> | null = null
  private stopped = false
  private local: LocalRepository
  private remote: RemoteRepository
  private onEvent: (event: SyncEvent) => void
  constructor(local: LocalRepository, remote: RemoteRepository, onEvent: (event: SyncEvent) => void = () => {}) {
    this.local = local; this.remote = remote; this.onEvent = onEvent
  }
  stop(): void { this.stopped = true }
  sync(): Promise<void> {
    if (this.stopped) return Promise.resolve()
    if (!this.running) this.running = this.perform().finally(() => { this.running = null })
    return this.running
  }
  private async acknowledge(submission: Submission, accepted: ConfirmedCommit): Promise<void> {
    await this.local.update(current => {
      const result = mergeLibraries(submission.draft, current.library, accepted.library)
      return {
        ...current, base: accepted.library, remoteVersion: accepted.version ?? null, remoteRootId: accepted.rootId,
        pending: null, syncedSequence: Math.max(current.syncedSequence, submission.sequence),
        library: result.ok ? result.library : current.library,
        conflict: result.ok ? null : { base: submission.draft, local: current.library, remote: accepted, conflicts: result.conflicts },
      }
    })
  }
  private async perform(): Promise<void> {
    this.onEvent({ kind: 'syncing' })
    try {
      for (let attempt = 0; attempt < 6 && !this.stopped; attempt++) {
        let current = await this.local.read()
        if (current.conflict) { this.onEvent({ kind: 'conflict' }); return }
        if (current.pending) {
          const submission = current.pending
          const receipt = await this.remote.receipt(submission.id)
          if (receipt) { await this.acknowledge(submission, receipt); continue }
          try { await this.acknowledge(submission, await this.remote.commit(submission)); continue }
          catch (error) {
            if (!(error instanceof PreconditionFailed)) throw error
            const accepted = await this.remote.receipt(submission.id)
            if (accepted) { await this.acknowledge(submission, accepted); continue }
            await this.local.update(record => ({ ...record, pending: null }))
          }
        }
        const head = await this.remote.read()
        if (this.stopped) return
        current = await this.local.read()
        if (head && (head.version !== current.remoteVersion || head.rootId !== current.remoteRootId)) {
          current = await this.local.update(record => {
            const merged = mergeLibraries(record.base, record.library, head.library)
            if (!merged.ok) return { ...record, conflict: { base: record.base, local: record.library, remote: head, conflicts: merged.conflicts } }
            const clean = same(merged.library, head.library)
            return { ...record, library: merged.library, base: head.library, remoteVersion: head.version, remoteRootId: head.rootId, syncedSequence: clean ? record.sequence : record.syncedSequence }
          })
          if (current.conflict) { this.onEvent({ kind: 'conflict' }); return }
        }
        if (head && same(current.library, current.base)) {
          await this.local.update(record => same(record.library, record.base) ? { ...record, syncedSequence: record.sequence } : record)
          this.onEvent({ kind: 'idle' }); return
        }
        if (!head && current.remoteVersion !== null) throw new Error('远端笔记入口已丢失，已保留本机内容，请先检查恢复。')
        await this.local.update(record => ({
          ...record,
          pending: { id: uid(), sequence: record.sequence, baseVersion: record.remoteVersion, library: structuredClone(record.library), draft: structuredClone(record.library) },
        }))
      }
      this.onEvent({ kind: 'idle' })
    } catch (error) {
      this.onEvent({ kind: 'error', message: error instanceof Error ? error.message : '同步失败' })
      throw error
    }
  }
}
