import { assetIds, validateLibrary, type Library } from '../domain/model.ts'

const MAX_BYTES = 64 * 1024 * 1024
const MAX_ARCHIVE = 128 * 1024 * 1024
interface BackupAsset { id: string; sha256: string; base64: string }
interface Backup { format: 'binder-backup'; version: 1; exportedAt: string; library: Library; images: BackupAsset[] }
const digest = async (bytes: Uint8Array): Promise<string> => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>))].map(b => b.toString(16).padStart(2, '0')).join('')
function base64(bytes: Uint8Array): string {
  const chunks: string[] = []
  for (let start = 0; start < bytes.length; start += 8192) chunks.push(String.fromCharCode(...bytes.subarray(start, start + 8192)))
  return btoa(chunks.join(''))
}

export async function exportBackup(library: Library, image: (id: string) => Promise<Blob | undefined>): Promise<Blob> {
  validateLibrary(library)
  const backup: Backup = { format: 'binder-backup', version: 1, exportedAt: new Date().toISOString(), library: structuredClone(library), images: [] }
  let total = 0
  for (const id of assetIds(library)) {
    const asset = library.assets[id], blob = await image(id)
    if (!blob || blob.size !== asset.size) throw new Error(`备份缺少完整图片：${asset.name}`)
    total += blob.size
    if (total > MAX_BYTES) throw new Error('当前版本单次备份最多包含 64 MiB 图片')
    const bytes = new Uint8Array(await blob.arrayBuffer())
    backup.images.push({ id, sha256: await digest(bytes), base64: base64(bytes) })
  }
  const result = new Blob([JSON.stringify(backup)], { type: 'application/json' })
  if (result.size > MAX_ARCHIVE) throw new Error('备份超过当前版本 128 MiB 限制')
  return result
}

export async function importBackup(blob: Blob): Promise<{ library: Library; images: Map<string, Blob> }> {
  if (blob.size > MAX_ARCHIVE) throw new Error('备份超过当前版本 128 MiB 限制')
  const backup = JSON.parse(await blob.text()) as Backup
  if (backup?.format !== 'binder-backup' || backup.version !== 1 || !Array.isArray(backup.images)) throw new Error('不是支持的 Binder 备份')
  validateLibrary(backup.library)
  const required = assetIds(backup.library), images = new Map<string, Blob>()
  if (backup.images.length !== required.size) throw new Error('备份图片数量不完整')
  let total = 0
  for (const image of backup.images) {
    if (!image || !required.has(image.id) || images.has(image.id) || typeof image.base64 !== 'string' || typeof image.sha256 !== 'string') throw new Error('备份图片目录无效')
    const asset = backup.library.assets[image.id]
    if (image.base64.length > Math.ceil(asset.size / 3) * 4) throw new Error('备份图片大小不匹配')
    const bytes = Uint8Array.from(atob(image.base64), character => character.charCodeAt(0))
    total += bytes.length
    if (total > MAX_BYTES || bytes.length !== asset.size || await digest(bytes) !== image.sha256) throw new Error(`备份图片校验失败：${asset.name}`)
    images.set(image.id, new Blob([bytes], { type: asset.mime }))
  }
  return { library: backup.library, images }
}
