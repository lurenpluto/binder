import type { RichNode } from './model.ts'

// A note table is edited, saved and rendered as part of one rich text block.
export const MAX_TABLE_ROWS = 200
export const MAX_TABLE_COLS = 32
export function checkTableSize(rows: number, cols: number): void {
  if (!Number.isInteger(rows) || !Number.isInteger(cols) || rows < 1 || cols < 1 || rows > MAX_TABLE_ROWS || cols > MAX_TABLE_COLS) {
    throw new Error(`表格需为 1–${MAX_TABLE_ROWS} 行、1–${MAX_TABLE_COLS} 列，请调整大小或分段粘贴`)
  }
}

// Validate untrusted backups and remote objects before a table map is built.
// Each slot stores the first row in which this column becomes free again.
export function validateTable(table: RichNode): void {
  const rows = table.content ?? []
  checkTableSize(rows.length, 1)
  const until: number[] = []
  const invalid = () => { throw new Error('笔记格式无效：表格结构或列宽异常') }
  rows.forEach((row, y) => {
    if (row.type !== 'table_row') invalid()
    let x = 0
    for (const cell of row.content ?? []) {
      while (until[x] > y) x++
      if (cell.type !== 'table_cell' && cell.type !== 'table_header') invalid()
      const { colspan, rowspan, colwidth } = cell.attrs ?? {}
      if (typeof colspan !== 'number' || !Number.isInteger(colspan) || colspan < 1 ||
          typeof rowspan !== 'number' || !Number.isInteger(rowspan) || rowspan < 1 || y + rowspan > rows.length) {
        return invalid()
      }
      checkTableSize(rows.length, x + colspan)
      if (y && x + colspan > until.length) invalid()
      if (colwidth != null && (!Array.isArray(colwidth) || colwidth.length !== colspan ||
        colwidth.some(w => typeof w !== 'number' || !Number.isFinite(w) || w < 0 || w > 1000000))) invalid()
      for (let i = 0; i < colspan; i++, x++) {
        if (until[x] > y) invalid()
        until[x] = y + rowspan
      }
    }
    if (!until.length || until.some(end => end <= y)) invalid()
  })
}
