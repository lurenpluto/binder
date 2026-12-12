import { MAX_SNAPSHOT_IMAGES } from './layout.ts'

export interface PublicationSource {
  pageId: string
  source: string
}
export interface PublicationTarget {
  objId: string
  entry: string
  publishedAt: number
}
export interface Publication extends PublicationSource {
  service: 'homestation'
  handoffId: string
  preparedAt: number
  snapshots: string[]
  target: PublicationTarget | null
  preparationId?: string
}
export interface SavedPublication {
  id: string
  data: Publication
}
export interface Candidate {
  target: PublicationTarget
  description: string
}

export const isFileId = (id: unknown): id is string => typeof id === 'string' && /^cyfile:[a-f0-9]{64}$/.test(id)
const isTime = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0 && n <= 8640000000000000
const isEntry = (url: unknown): url is string => {
  if (typeof url !== 'string' || url.length > 2048) return false
  try {
    const value = new URL(url)
    return value.protocol === 'https:' && !value.username && !value.password && !value.search && !value.hash &&
      /^\/home\/[^/]+\/feed\/@\/[^/]+$/.test(value.pathname)
  } catch { return false }
}
function validTarget(target: PublicationTarget): boolean {
  return !!target && typeof target.objId === 'string' && /^cyfeed:[a-f0-9]{64}$/.test(target.objId) &&
    isEntry(target.entry) && isTime(target.publishedAt)
}

export function validatePublication(data: Publication): void {
  if (!data || data.service !== 'homestation' || typeof data.pageId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(data.pageId) ||
      typeof data.source !== 'string' || !/^jobj:[a-f0-9]{64}$/.test(data.source) ||
      typeof data.handoffId !== 'string' || !/^[a-f0-9-]{36}$/.test(data.handoffId) || !isTime(data.preparedAt) ||
      !Array.isArray(data.snapshots) || !data.snapshots.length || data.snapshots.length > MAX_SNAPSHOT_IMAGES ||
      !data.snapshots.every(isFileId) || (data.target === null ? data.preparationId !== undefined :
        (!validTarget(data.target) || typeof data.preparationId !== 'string' || !/^jobj:[a-f0-9]{64}$/.test(data.preparationId)))) {
    throw new Error('发布记录无效，请检查页面与快照的对象 ID')
  }
}

// HomeStation published.list without owner/reader returns the signed-in user's
// profile. Entries and cards are separate arrays, not positionally aligned.
export interface HomeStationFeed {
  entries: (PublicationTarget & { kind: string; head: { state: string; currentObjId: string } })[]
  cards: { item: {
    isOwn: boolean
    objId: string
    verification: string
    object: { entry: string; content: { type: string; text?: string; media?: { object: string }[] } }
  } }[]
  nextCursor?: string | null
}

export function matchingPosts(feed: HomeStationFeed, data: Publication, since = data.preparedAt): Candidate[] {
  validatePublication(data)
  const candidates: Candidate[] = []
  for (const entry of feed.entries) {
    if (entry.kind !== 'post' || entry.head?.state !== 'active' || entry.head.currentObjId !== entry.objId ||
        !validTarget(entry) || entry.publishedAt < since) continue
    const item = feed.cards.find(card => card.item?.objId === entry.objId)?.item
    if (!item?.isOwn || item.verification !== 'verified' || item.object?.entry !== entry.entry) continue
    const content = item.object.content
    if (content?.type !== 'image' || !Array.isArray(content.media) || content.media.length !== data.snapshots.length ||
        !content.media.every((image, index) => image.object === data.snapshots[index])) continue
    const { entry: url, objId, publishedAt } = entry
    candidates.push({ target: { entry: url, objId, publishedAt }, description: content.text ?? '' })
  }
  return candidates
}
