import { isFileId, type Publication, type PublicationSource, type SavedPublication } from './publication.ts'

export const SHARE_BUCKET = 'share-drafts'
export const SHARE_TTL_MS = 7 * 86400_000
export const MAX_POST_INTRO = 120
export interface SnapshotImage { blob: Blob; width: number; height: number }
export interface HomeStationAttachment { kind: 'image'; name: string; object: string; status: 'uploaded' }
export interface PreparedShare { attachments: HomeStationAttachment[]; publication: SavedPublication }
export interface HomeStationPort {
  prepare(images: SnapshotImage[], progress: (done: number, total: number) => void): Promise<PreparedShare>
  open(prepared: PreparedShare, text: string): Promise<void>
}
export interface HomeStationAdapter {
  checkIdentity(): Promise<void>
  upload(key: string, bytes: Blob, expiresAt: number): Promise<{ obj_id: string }>
  register(objId: string): Promise<{ objId: string }>
  save(data: Publication): Promise<SavedPublication>
  openApp(path: string): Promise<{ ok: boolean }>
}

export function composePath(attachments: HomeStationAttachment[], text: string): string {
  if (!attachments.length || attachments.length > 9 || attachments.some(item => !isFileId(item.object) || item.kind !== 'image' || item.status !== 'uploaded' || !/^binder-\d+\.png$/.test(item.name))) throw new Error('发布图片不完整，请重新准备快照')
  if ([...text].length > MAX_POST_INTRO) throw new Error(`说明最多 ${MAX_POST_INTRO} 个字；可在 HomeStation 中继续补充`)
  const path = `/?${new URLSearchParams({ compose: JSON.stringify({ text, attachments }) })}`
  if (path.length > 4096) throw new Error('发布内容的打开地址过长，请缩短说明后重试')
  return path
}

export function homeStationPort(adapter: HomeStationAdapter, version: PublicationSource): HomeStationPort {
  // One preparation per port instance (one preview). Retry resumes after the
  // last successful upload/registration, and never publishes a post itself.
  const id = crypto.randomUUID()
  const uploaded = new Map<number, { objId: string; registered: boolean }>()
  let source: SnapshotImage[] | undefined
  let preparing: Promise<PreparedShare> | undefined
  let expiresAt = 0
  let record: Publication | undefined
  let ready: PreparedShare | undefined
  return {
    prepare(images, progress) {
      if (preparing) return preparing
      preparing = (async () => {
        await adapter.checkIdentity()
        if (!images.length || images.length > 9 || images.some(image => image.blob.type !== 'image/png' || !image.blob.size || image.blob.size > 32 * 1024 * 1024)) throw new Error('快照图片无效或超过上传大小限制')
        if (source && source !== images) throw new Error('快照已变化，请重新打开发布预览')
        source = images
        expiresAt ||= Date.now() + SHARE_TTL_MS
        if (expiresAt <= Date.now()) throw new Error('临时快照已过期，请重新打开发布预览')
        const attachments: HomeStationAttachment[] = []
        progress(0, images.length)
        for (let index = 0; index < images.length; index++) {
          await adapter.checkIdentity()
          let item = uploaded.get(index)
          if (!item) {
            const result = await adapter.upload(`homestation/${id}/${index + 1}.png`, images[index].blob, expiresAt)
            if (!isFileId(result.obj_id)) throw new Error('上传没有返回有效的图片对象')
            item = { objId: result.obj_id, registered: false }; uploaded.set(index, item)
          }
          await adapter.checkIdentity()
          if (!item.registered) {
            const registered = await adapter.register(item.objId)
            if (registered.objId !== item.objId) throw new Error('HomeStation 接收的图片与快照不一致')
            item.registered = true
          }
          attachments.push({ kind: 'image', name: `binder-${index + 1}.png`, object: item.objId, status: 'uploaded' })
          progress(index + 1, images.length)
        }
        await adapter.checkIdentity()
        // Cache the full payload before writing. An ambiguous result must retry
        // with the same timestamp and object ID, even after the binding exists.
        record ??= { ...version, service: 'homestation', handoffId: id, preparedAt: Date.now(),
          snapshots: attachments.map(item => item.object), target: null }
        const publication = await adapter.save(record)
        await adapter.checkIdentity()
        ready = { attachments, publication }
        return ready
      })().finally(() => { preparing = undefined })
      return preparing
    },
    async open(prepared, text) {
      if (!ready || prepared !== ready || expiresAt <= Date.now()) throw new Error('请先准备发布图片，已过期的快照需要重新生成')
      const path = composePath(prepared.attachments, text)
      await adapter.checkIdentity()
      const result = await adapter.openApp(path)
      if (!result.ok) throw new Error('未能打开 HomeStation。请允许打开新窗口后重试，或从 BuckyOS 桌面内打开 Binder。')
    },
  }
}
