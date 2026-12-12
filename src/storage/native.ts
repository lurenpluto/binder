import { assetIds, type Asset } from '../domain/model.ts'
import { PreconditionFailed, type ConfirmedCommit, type RemoteHead, type RemoteRevision, type RemoteRepository, type Submission } from '../sync/coordinator.ts'
import { decodeLibrary, encodeLibrary, type ObjectCodec } from './graph.ts'

// This small port is implemented by the BuckyOS SDK. Keeping it injectable lets
// the same protocol run against the actual nfs_server in integration tests.
export interface Binding { version: number; obj_id?: string; created_at?: number; metadata?: Record<string, string> }
export interface Put { key: string; obj_id: string; if_none_match?: string; if_version?: number; metadata?: Record<string, string> }
export interface NativeBuckets {
  get(bucket: string, key: string): Promise<Binding>
  put(bucket: string, value: Put): Promise<unknown>
  batch(bucket: string, operations: (Put & { op: 'put' })[]): Promise<{ version?: number }[]>
  fetchObject(bucket: string, key: string): Promise<Response>
  putBytes(bucket: string, key: string, bytes: Blob, options: { contentType: string; if_none_match: string }): Promise<{ obj_id: string }>
}
export interface NativeOptions {
  buckets: NativeBuckets
  documents: string
  assets: string
  codec: ObjectCodec
  register: (id: string, text: string) => Promise<void>
  localAsset: (id: string) => Promise<Blob | undefined>
}
export const isCode = (error: unknown, code: string): boolean => !!error && typeof error === 'object' && 'code' in error && error.code === code
export const keyId = (id: string): string => {
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id)) throw new Error('无效的提交或附件标识')
  return id
}
export const objectKey = (id: string): string => {
  if (!/^jobj:[a-f0-9]{64}$/.test(id)) throw new Error('无效文档对象 ID')
  return `objects/${id}`
}

export class NativeRepository implements RemoteRepository {
  private options: NativeOptions
  constructor(options: NativeOptions) { this.options = options }
  private async binding(bucket: string, key: string): Promise<Binding | null> {
    try { return await this.options.buckets.get(bucket, key) }
    catch (error) { if (isCode(error, 'no_such_key')) return null; throw error }
  }
  async readLibrary(rootId: string) {
    return decodeLibrary(rootId, async id => {
      const response = await this.options.buckets.fetchObject(this.options.documents, objectKey(id))
      if (!response.ok) throw new Error(`读取文档失败 (${response.status})`)
      return response.text()
    }, this.options.codec)
  }
  async readHead(): Promise<RemoteRevision | null> {
    const head = await this.binding(this.options.documents, 'heads/library')
    if (!head) return null
    if (!head.obj_id || !Number.isSafeInteger(head.version)) throw new Error('笔记入口不完整')
    objectKey(head.obj_id)
    return { version: head.version, rootId: head.obj_id }
  }
  async read(): Promise<RemoteHead | null> {
    const head = await this.readHead()
    return head && { ...head, library: await this.readLibrary(head.rootId) }
  }
  async receipt(id: string): Promise<ConfirmedCommit | null> {
    const receipt = await this.binding(this.options.documents, `commits/${keyId(id)}`)
    if (!receipt) return null
    if (!receipt.obj_id || receipt.metadata?.submission !== id) throw new Error('提交回执不匹配')
    // A receipt key's version is NOT the head key's version. On recovery the
    // coordinator reads the current head again before making another commit.
    return { rootId: receipt.obj_id, library: await this.readLibrary(receipt.obj_id) }
  }
  private async upload(asset: Asset): Promise<Asset> {
    const key = `images/${keyId(asset.id)}`
    const known = await this.binding(this.options.assets, key)
    if (known?.obj_id) {
      if (asset.objectId && known.obj_id !== asset.objectId) throw new Error('图片内容引用与存储不一致')
      return { ...asset, objectId: known.obj_id }
    }
    const bytes = await this.options.localAsset(asset.id)
    if (!bytes) throw new Error(`找不到待上传的图片：${asset.name}`)
    if (bytes.size !== asset.size || bytes.type !== asset.mime) throw new Error('本机图片与元信息不一致')
    try {
      const result = await this.options.buckets.putBytes(this.options.assets, key, bytes, { contentType: asset.mime, if_none_match: '*' })
      if (asset.objectId && result.obj_id !== asset.objectId) throw new Error('上传后的图片内容不匹配')
      return { ...asset, objectId: result.obj_id }
    } catch (error) {
      if (!isCode(error, 'precondition_failed')) throw error
      const raced = await this.binding(this.options.assets, key)
      if (!raced?.obj_id || (asset.objectId && raced.obj_id !== asset.objectId)) throw new Error('图片并发上传结果不匹配')
      return { ...asset, objectId: raced.obj_id }
    }
  }
  async commit(submission: Submission): Promise<RemoteHead> {
    keyId(submission.id)
    const library = structuredClone(submission.library)
    for (const id of assetIds(library)) library.assets[id] = await this.upload(library.assets[id])
    const graph = encodeLibrary(library, this.options.codec)
    // Every custom-object dependency receives its own durable binding. The
    // platform cannot infer retention from arbitrary JSON references.
    for (const [id, text] of graph.objects) {
      const key = objectKey(id), known = await this.binding(this.options.documents, key)
      if (known) {
        if (known.obj_id !== id) throw new Error('对象保留绑定不匹配')
        continue
      }
      await this.options.register(id, text)
      try { await this.options.buckets.put(this.options.documents, { key, obj_id: id, if_none_match: '*' }) }
      catch (error) {
        if (!isCode(error, 'precondition_failed')) throw error
        if ((await this.binding(this.options.documents, key))?.obj_id !== id) throw new Error('对象绑定出现并发冲突')
      }
    }
    const operations: (Put & { op: 'put' })[] = [
      { op: 'put', key: 'heads/library', obj_id: graph.rootId, ...(submission.baseVersion === null ? { if_none_match: '*' } : { if_version: submission.baseVersion }) },
      { op: 'put', key: `commits/${submission.id}`, obj_id: graph.rootId, if_none_match: '*', metadata: { submission: submission.id } },
    ]
    try {
      const result = await this.options.buckets.batch(this.options.documents, operations)
      const version = result[0]?.version
      if (typeof version !== 'number' || !Number.isSafeInteger(version)) throw new Error('提交结果缺少当前版本；将通过回执恢复')
      const canonical = await decodeLibrary(graph.rootId, async id => {
        const text = graph.objects.get(id)
        if (!text) throw new Error('待提交对象图不完整')
        return text
      }, this.options.codec)
      return { version, rootId: graph.rootId, library: canonical }
    } catch (error) {
      if (isCode(error, 'precondition_failed')) throw new PreconditionFailed()
      throw error
    }
  }
  async image(asset: Asset): Promise<Blob> {
    const key = `images/${keyId(asset.id)}`
    const binding = await this.binding(this.options.assets, key)
    if (!asset.objectId || binding?.obj_id !== asset.objectId) throw new Error('图片引用不匹配')
    const response = await this.options.buckets.fetchObject(this.options.assets, key)
    if (!response.ok) throw new Error(`读取图片失败 (${response.status})`)
    const blob = await response.blob()
    if (blob.size !== asset.size) throw new Error('图片长度与文档记录不一致')
    return blob.type === asset.mime ? blob : new Blob([blob], { type: asset.mime })
  }
}
