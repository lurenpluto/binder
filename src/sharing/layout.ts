export const SNAPSHOT_TILE = 1280
export const MAX_SNAPSHOT_IMAGES = 9
export interface Tile { x: number; y: number; width: number; height: number }

// A narrow strip can contain real pixels as well as the page margin. Extend
// just the last tile to keep those pixels at 2x, up to 2880px per output side.
const TAIL_ALLOWANCE = SNAPSHOT_TILE / 8
function tileCount(length: number): number {
  return Math.max(1, Math.ceil((length - TAIL_ALLOWANCE) / SNAPSHOT_TILE))
}

export function snapshotTiles(width: number, height: number): Tile[] {
  if (![width, height].every(n => Number.isFinite(n) && n > 0)) throw new Error('页面尺寸无效')
  const columns = tileCount(width), rows = tileCount(height)
  if (columns * rows > MAX_SNAPSHOT_IMAGES) throw new Error('整页快照超过 9 张图片，请缩小内容之间的空白或拆分页面后再发布。')
  return Array.from({ length: rows * columns }, (_, index) => {
    const column = index % columns, row = Math.floor(index / columns)
    const x = column * SNAPSHOT_TILE, y = row * SNAPSHOT_TILE
    return {
      x, y,
      width: column === columns - 1 ? width - x : SNAPSHOT_TILE,
      height: row === rows - 1 ? height - y : SNAPSHOT_TILE,
    }
  })
}
