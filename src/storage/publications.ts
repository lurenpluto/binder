import { same } from '../domain/model.ts'
import { matchingPosts, validatePublication, type HomeStationFeed, type Publication, type PublicationTarget, type SavedPublication } from '../sharing/publication.ts'
import { isCode, keyId, objectKey, type Binding, type NativeOptions } from './native.ts'

interface Options extends Pick<NativeOptions, 'codec' | 'documents' | 'register' | 'buckets'> {
  list(bucket: string, query: { prefix: string; limit: number; start_after?: string }): Promise<{
    items: (Binding & { key: string })[]; next_start_after?: string
  }>
  feed(cursor?: string): Promise<HomeStationFeed>
}

const prefix = (pageId: string) => `publications/${keyId(pageId)}/`
// Reverse chronological order in the bucket's lexicographic listing.
function indexKey(data: Publication) {
  return prefix(data.pageId) + String(Number.MAX_SAFE_INTEGER - data.preparedAt).padStart(16, '0') + '-' + data.handoffId
}

export class PublicationLog {
  private options: Options
  constructor(options: Options) { this.options = options }

  async prepare(data: Publication): Promise<SavedPublication> {
    validatePublication(data)
    if (data.target !== null) throw new Error('准备记录不能预填帖子')
    const { buckets, documents } = this.options
    const source = await buckets.get(documents, objectKey(data.source))
    if (source.obj_id !== data.source) throw new Error('找不到对应的页面版本，请重新同步')
    return this.write(data)
  }

  async list(pageId: string, cursor?: string) {
    const { documents, list, buckets, codec } = this.options
    const result = await list(documents, { prefix: prefix(pageId), limit: 5, start_after: cursor })
    const records = await Promise.all(result.items.map(async item => {
      if (!item.obj_id) throw new Error('发布记录缺少对象 ID')
      const response = await buckets.fetchObject(documents, objectKey(item.obj_id))
      if (!response.ok) throw new Error(`读取发布记录失败 (${response.status})`)
      const object = codec.decode(item.obj_id, await response.text())
      if (object.format !== 'binder' || object.version !== 1 || object.kind !== 'publication') throw new Error('不支持的发布记录格式')
      const data = object.data as Publication
      validatePublication(data)
      if (data.pageId !== pageId || indexKey(data) !== item.key) throw new Error('发布记录与页面不匹配')
      if (data.target) {
        const { preparationId, ...rest } = data
        if (this.encode({ ...rest, target: null }).id !== preparationId) throw new Error('帖子关联与原始准备记录不匹配')
      }
      return { id: item.obj_id, data }
    }))
    return { records, next: result.next_start_after }
  }

  async candidates(saved: SavedPublication, cursor?: string) {
    // Use the original binding's server time, so a fast browser clock cannot
    // exclude a real post made immediately after the editor opens.
    const { buckets, documents } = this.options
    const binding = await buckets.get(documents, objectKey(saved.id))
    if (binding.obj_id !== saved.id) throw new Error('准备记录与存储不匹配')
    const feed = await this.options.feed(cursor)
    return { posts: matchingPosts(feed, saved.data, binding.created_at), next: feed.nextCursor ?? undefined }
  }

  async link(saved: SavedPublication, target: PublicationTarget, cursor?: string): Promise<SavedPublication> {
    const { data } = saved
    validatePublication(data)
    if (data.target || this.encode(data).id !== saved.id) throw new Error('准备记录已变化，请刷新发布记录')
    const { buckets, documents } = this.options
    const current = await buckets.get(documents, indexKey(data))
    const linked = { ...data, target, preparationId: saved.id }
    validatePublication(linked)
    // A previous successful confirmation may have lost its response.
    if (current.obj_id === this.encode(linked).id) return { id: current.obj_id, data: linked }
    if (current.obj_id !== saved.id) throw new Error('其他窗口已关联该记录，请刷新查看')
    // Re-read the selected page of posts in case of a withdrawal or edit.
    const { posts } = await this.candidates(saved, cursor)
    if (!posts.some(post => same(post.target, target))) throw new Error('帖子已变化，请重新核对主页')
    return this.write(linked, current.version)
  }

  private encode(data: Publication) {
    return this.options.codec.encode({ format: 'binder', kind: 'publication', version: 1, data })
  }

  private async write(data: Publication, version?: number): Promise<SavedPublication> {
    const { buckets, documents, register } = this.options
    const { id, text } = this.encode(data)
    const key = indexKey(data)
    await register(id, text)
    try {
      // Preserve both immutable objects. Only this handoff's private index
      // advances, never heads/library or the user's visible edit history.
      await buckets.batch(documents, [
        { op: 'put', key: objectKey(id), obj_id: id, if_none_match: '*' },
        { op: 'put', key, obj_id: id, ...(version === undefined ? { if_none_match: '*' } : { if_version: version }) },
      ])
    } catch (error) {
      if (!isCode(error, 'precondition_failed')) throw error
      if ((await buckets.get(documents, key)).obj_id !== id) throw new Error('发布记录已在其他窗口改变，请刷新查看')
    }
    return { id, data }
  }
}
