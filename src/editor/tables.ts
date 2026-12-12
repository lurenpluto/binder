import { DOMParser, Fragment, Slice, type Node as PMNode } from 'prosemirror-model'
import { Selection, TextSelection, type Command, type EditorState } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { closeHistory } from 'prosemirror-history'
import {
  addRow, CellSelection, findTable, goToNextCell, handlePaste, isInTable, selectedRect, TableMap,
} from 'prosemirror-tables'
import { checkTableSize, MAX_TABLE_ROWS, validateTable } from '../domain/table.ts'
import { schema } from './schema.ts'

export const CELL_WIDTH = 64

function paragraph(value: string) {
  const content = value.split('\n').flatMap((line, i) => [
    ...(i ? [schema.nodes.hard_break.create()] : []), ...(line ? [schema.text(line)] : []),
  ])
  return schema.nodes.paragraph.create(null, content)
}

export function createTable(rows: number, cols: number, values?: string[][]): PMNode {
  checkTableSize(rows, cols)
  return schema.nodes.table.create(null, Array.from({ length: rows }, (_, y) =>
    schema.nodes.table_row.create(null, Array.from({ length: cols }, (_, x) =>
      schema.nodes.table_cell.create(null, paragraph(values?.[y]?.[x] ?? ''))))))
}

// Insert at the cursor, splitting a paragraph when necessary. Inside an
// existing table the toolbar inserts a sibling, never a nested table.
export function insertTable(view: EditorView, table: PMNode) {
  const { state } = view
  const parent = findTable(state.selection.$from)
  const tr = closeHistory(state.tr)
  if (parent) tr.insert(parent.pos + parent.node.nodeSize, table)
  else tr.replaceSelectionWith(table, false)
  let at: number | undefined
  tr.doc.descendants((node, pos) => {
    if (node === table) at = pos
    return at === undefined
  })
  if (at === undefined) throw new Error('当前位置不能插入表格，请在普通段落中重试')
  tr.setSelection(Selection.near(tr.doc.resolve(at + 1)))
  view.dispatch(tr.scrollIntoView())
  view.focus()
}

export const nextCell: Command = (state, dispatch) => {
  if (!isInTable(state)) return false
  if (goToNextCell(1)(state, dispatch)) return true
  const rect = selectedRect(state)
  if (rect.map.height >= MAX_TABLE_ROWS) return false
  const tr = addRow(state.tr, rect, rect.map.height)
  const table = tr.doc.nodeAt(rect.tableStart - 1)!
  const start = rect.tableStart + table.content.size - table.lastChild!.nodeSize
  dispatch?.(tr.setSelection(Selection.near(tr.doc.resolve(start + 1))).scrollIntoView())
  return true
}

export const exitTable: Command = (state, dispatch) => {
  const parent = findTable(state.selection.$from)
  if (!parent) return false
  const after = parent.pos + parent.node.nodeSize
  const tr = state.tr
  if (!tr.doc.resolve(after).nodeAfter?.isTextblock) tr.insert(after, paragraph(''))
  dispatch?.(tr.setSelection(TextSelection.create(tr.doc, after + 1)).scrollIntoView())
  return true
}

// Spreadsheets quote fields containing tabs, line breaks or double quotes.
export function parseTsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = [], field = '', quoted = false
  const input = text.replace(/\r\n?/g, '\n').replace(/\n$/, '')
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      if (ch !== '"') field += ch
      else if (input[i + 1] === '"') { field += '"'; i++ }
      else quoted = false
    } else if (ch === '"' && !field) quoted = true
    else if (ch === '\t' || ch === '\n') {
      row.push(field); field = ''
      checkTableSize(rows.length + 1, row.length)
      if (ch === '\n') { rows.push(row); row = [] }
    } else field += ch
  }
  if (quoted) throw new Error('表格中的引号未闭合，请检查复制的范围')
  row.push(field); rows.push(row)
  checkTableSize(rows.length, row.length)
  return rows
}

// Return null for ordinary prose. HTML takes precedence over an accompanying
// screenshot, retaining the displayed values in BuckyOS typed tables too.
export function clipboardTable(data: DataTransfer): PMNode | null {
  const html = data.getData('text/html'), text = data.getData('text/plain')
  if (/<table[\s>]/i.test(html)) {
    const template = document.createElement('template')
    template.innerHTML = html
    const elements = template.content.querySelectorAll('table')
    let table: PMNode | null = null
    // Validate even mixed selections before the editing plugin computes
    // their table maps. Large or overlapping spans must not reach that step.
    for (const element of elements) {
      if (element.querySelector('table')) throw new Error('暂不支持嵌套表格，请单独复制内部表格')
      checkTableSize(element.rows.length, 1)
      for (const row of element.rows) {
        checkTableSize(1, Math.max(1, row.cells.length))
        for (const cell of row.cells) {
          checkTableSize(Number(cell.getAttribute('rowspan') ?? 1), Number(cell.getAttribute('colspan') ?? 1))
        }
      }
      const fragment = template.content.ownerDocument.createDocumentFragment()
      fragment.append(element)
      table = DOMParser.fromSchema(schema).parse(fragment).firstChild
      if (!table || table.type !== schema.nodes.table) throw new Error('无法读取表格')
      validateTable(table.toJSON())
    }
    if (table) {
      template.content.querySelectorAll('style,script,title').forEach(node => node.remove())
      // Let ProseMirror preserve a mixed selection of text and tables.
      return elements.length === 1 && !template.content.textContent?.trim() ? table : null
    }
  }
  if (!text.includes('\t')) return null
  const rows = parseTsv(text)
  const cols = Math.max(...rows.map(row => row.length))
  return cols > 1 ? createTable(rows.length, cols, rows) : null
}

export function pasteTable(view: EditorView, table: PMNode, event: ClipboardEvent) {
  // A click moves the browser caret immediately, but selectionchange can
  // arrive after paste. Honor that caret without collapsing a cell range.
  const native = view.dom.ownerDocument.getSelection()
  if (native?.isCollapsed && native.anchorNode && view.dom.contains(native.anchorNode)) {
    const pos = view.posAtDOM(native.anchorNode, native.anchorOffset)
    if (pos >= 0 && view.state.doc.resolve(pos).parent.inlineContent && pos !== view.state.selection.from) {
      view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)))
    }
  }
  if (!isInTable(view.state)) return insertTable(view, table)
  const rect = selectedRect(view.state), map = TableMap.get(table)
  checkTableSize(rect.top + map.height, rect.left + map.width)
  // The default CellSelection paste crops to the selection. A larger
  // incoming range should grow the table from the top left instead.
  if (view.state.selection instanceof CellSelection && (map.width > rect.right - rect.left || map.height > rect.bottom - rect.top)) {
    const pos = rect.tableStart + rect.map.map[rect.top * rect.map.width + rect.left]
    view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(pos + 1))))
  }
  if (!handlePaste(view, event, new Slice(Fragment.from(table), 0, 0))) throw new Error('无法粘贴表格')
}

export function clipboardText(slice: Slice, view: EditorView): string {
  if (!(view.state.selection instanceof CellSelection)) return slice.content.textBetween(0, slice.content.size, '\n\n')
  return selectedText(view.state)
}

function selectedText(state: EditorState): string {
  const { table, map, top, bottom, left, right } = selectedRect(state)
  const lines: string[] = []
  for (let y = top; y < bottom; y++) {
    const row: string[] = []
    for (let x = left; x < right; x++) {
      const offset = map.map[y * map.width + x]
      const rect = map.findCell(offset), cell = table.nodeAt(offset)!
      const text = rect.top === y && rect.left === x ? cell.textBetween(0, cell.content.size, '\n', '\n') : ''
      row.push(/[\t"\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text)
    }
    lines.push(row.join('\t'))
  }
  return lines.join('\n')
}
