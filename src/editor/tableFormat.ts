import type { Command, EditorState } from 'prosemirror-state'
import { CellSelection, isInTable, selectedRect } from 'prosemirror-tables'
import { validCellStyle, type CellStyle } from '../domain/table.ts'
import { schema } from './schema.ts'

export const fills = [
  ['清除底色', null], ['浅灰底色', '#e9e9ef'], ['浅红底色', '#ffdbd9'], ['浅橙底色', '#ffe4c7'],
  ['浅黄底色', '#fff2ae'], ['浅绿底色', '#d2efdc'], ['浅蓝底色', '#d8eaff'], ['浅紫底色', '#e8defa'],
] as const

export function selectCells(part: 'row' | 'column' | 'table'): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false
    if (!dispatch) return true
    const { map, tableStart, top, bottom, left, right } = selectedRect(state)
    // Expand to whole spans even when the merged cell is in the middle
    // of an edge. Checking just the two corners can omit that cell.
    const rows = part === 'row'
    const length = rows ? map.height : map.width, breadth = rows ? map.width : map.height
    const offset = (line: number, across: number) => rows ? line * map.width + across : across * map.width + line
    function crosses(line: number) {
      for (let i = 0; i < breadth; i++) {
        if (map.map[offset(line, i)] === map.map[offset(line - 1, i)]) return true
      }
      return false
    }
    let start = part === 'table' ? 0 : rows ? top : left
    let end = part === 'table' ? length : rows ? bottom : right
    while (start > 0 && crosses(start)) start--
    while (end < length && crosses(end)) end++
    const anchor = tableStart + map.map[offset(start, 0)]
    const head = tableStart + map.map[offset(end - 1, breadth - 1)]
    dispatch(state.tr.setSelection(CellSelection.create(state.doc, anchor, head)))
    return true
  }
}

// A selection can contain different colors or alignments. Compare and
// update every cell, including when the anchor already has the new value.
export function commonStyles(state: EditorState) {
  const rect = selectedRect(state)
  const cells = rect.map.cellsInRect(rect).map(pos => rect.table.nodeAt(pos)!.attrs)
  const common = (key: CellStyle) => cells.every(attrs => attrs[key] === cells[0][key]) ? cells[0][key] : undefined
  return { background: common('background'), align: common('align'), verticalAlign: common('verticalAlign') }
}

export function styleCells(key: CellStyle, value: string | null): Command {
  return (state, dispatch) => {
    if (!isInTable(state) || (value !== null && !validCellStyle(key, value))) return false
    if (!dispatch) return true
    const rect = selectedRect(state), tr = state.tr
    for (const offset of rect.map.cellsInRect(rect)) {
      const cell = rect.table.nodeAt(offset)!
      if (cell.attrs[key] !== value) tr.setNodeMarkup(rect.tableStart + offset, null, { ...cell.attrs, [key]: value })
    }
    if (tr.docChanged) dispatch(tr)
    return true
  }
}

// Preserve the corner when the other axis is also a header. In a one-row
// or one-column table, the corner must remain independently toggleable.
export function toggleFirst(axis: 'row' | 'column'): Command {
  return (state, dispatch) => {
    if (!isInTable(state)) return false
    if (!dispatch) return true
    const { map, table, tableStart } = selectedRect(state)
    const row = map.cellsInRect({ left: 0, right: map.width, top: 0, bottom: 1 })
    const col = map.cellsInRect({ left: 0, right: 1, top: 0, bottom: map.height })
    const [targets, other] = axis === 'row' ? [row, col] : [col, row]
    const allHeaders = (cells: number[]) => cells.every(pos => table.nodeAt(pos)!.type === schema.nodes.table_header)
    const remove = allHeaders(targets)
    const keepCorner = remove && targets.length > 1 && other.length > 1 && allHeaders(other)
    const tr = state.tr
    for (const offset of targets) {
      if (keepCorner && offset === map.map[0]) continue
      tr.setNodeMarkup(tableStart + offset, remove ? schema.nodes.table_cell : schema.nodes.table_header, table.nodeAt(offset)!.attrs)
    }
    dispatch(tr)
    return true
  }
}
