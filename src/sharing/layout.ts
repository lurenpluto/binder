export const SNAPSHOT_TILE = 1280
export const MAX_SNAPSHOT_IMAGES = 9
export interface Tile { x: number; y: number; width: number; height: number }

// Crop only unused space beyond the content, then tile at a readable scale.
// Never shrink a large canvas to an illegible thumbnail or drop overflow.
export function snapshotTiles(width: number, height: number): Tile[] {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error('页面尺寸无效')
  const columns = Math.ceil(width / SNAPSHOT_TILE), rows = Math.ceil(height / SNAPSHOT_TILE)
  if (columns * rows > MAX_SNAPSHOT_IMAGES) throw new Error('整页快照超过 9 张图片，请缩小内容之间的空白或拆分页面后再发布。')
  return Array.from({ length: rows * columns }, (_, index) => {
    const x = index % columns * SNAPSHOT_TILE, y = Math.floor(index / columns) * SNAPSHOT_TILE
    return { x, y, width: Math.min(SNAPSHOT_TILE, width - x), height: Math.min(SNAPSHOT_TILE, height - y) }
  })
}
