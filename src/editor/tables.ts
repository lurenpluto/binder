import { DOMParser, Fragment, Slice, type Node as PMNode } from 'prosemirror-model'
import { Selection, TextSelection, type Command } from 'prosemirror-state'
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

export function createTable(rows: number, cols: number, values?: string[][], header = false): PMNode {
  checkTableSize(rows, cols)
  return schema.nodes.table.create(null, Array.from({ length: rows }, (_, y) =>
    schema.nodes.table_row.create(null, Array.from({ length: cols }, (_, x) =>
      (header && !y ? schema.nodes.table_header : schema.nodes.table_cell).create(null, paragraph(values?.[y]?.[x] ?? ''))))))
}

// Insert at the cursor, splitting a paragraph when necessary. Inside an
// existing table the toolbar inserts a sibling, never a nested table.
export function insertTable(view: EditorView, table: PMNode, replace?: Selection) {
  const { state } = view
  const parent = findTable(state.selection.$from)
  const tr = closeHistory(state.tr)
  if (replace) tr.setSelection(replace)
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
export function parseDelimited(text: string, separator: string, source: 'text' | 'clipboard' | 'file' = 'text'): string[][] {
  const rows: string[][] = []
  let row: string[] = [], field = '', quoted = false
  let input = text.replace(/\r\n?/g, '\n')
  if (source !== 'text') input = input.replace(/\n$/, '')
  let breaks = 0
  for (let i = 0; i < input.length; i++) {
    const ch = input[i]
    if (quoted) {
      // Every in-cell newline becomes a separate hard_break node. A small
      // file can otherwise expand to millions of nodes within one cell.
      if (source === 'file' && ch === '\n' && ++breaks > 10000) throw new Error('格内换行超过 10000 个，请分段导入')
      if (ch !== '"') field += ch
      else if (input[i + 1] === '"') { field += '"'; i++ }
      else {
        if (source === 'file' && i + 1 < input.length && input[i + 1] !== separator && input[i + 1] !== '\n') {
          throw new Error('结束引号后需要分隔符或换行，请检查文件和列分隔符')
        }
        quoted = false
      }
    } else if (ch === '"' && !field) quoted = true
    else if (ch === separator || ch === '\n') {
      row.push(field); field = ''
      checkTableSize(rows.length + 1, row.length)
      if (ch === '\n') { rows.push(row); row = [] }
    } else field += ch
  }
  if (quoted) throw new Error('表格中的引号未闭合，请检查内容')
  row.push(field); rows.push(row)
  checkTableSize(rows.length, row.length)
  return rows
}
export function parseTsv(text: string) { return parseDelimited(text, '\t', 'clipboard') }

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
  const rect = selectedRect(view.state)
  return delimitedLines(tableValues(rect.table, rect), '\t').join('\n')
}

export function tableValues(table: PMNode, bounds?: { top: number; bottom: number; left: number; right: number }) {
  const map = TableMap.get(table)
  const { top, bottom, left, right } = bounds ?? { top: 0, bottom: map.height, left: 0, right: map.width }
  const rows: string[][] = []
  for (let y = top; y < bottom; y++) {
    const row: string[] = []
    for (let x = left; x < right; x++) {
      const i = y * map.width + x, offset = map.map[i]
      // A merged cell contributes its text once, in its top left slot.
      if ((x && map.map[i - 1] === offset) || (y && map.map[i - map.width] === offset)) row.push('')
      else {
        const cell = table.nodeAt(offset)!
        row.push(cell.textBetween(0, cell.content.size, '\n', '\n'))
      }
    }
    rows.push(row)
  }
  return rows
}

export function delimitedLines(rows: string[][], separator: string) {
  return rows.map(row => row.map(text => text.includes(separator) || /["\n]/.test(text)
    ? '"' + text.replaceAll('"', '""') + '"' : text).join(separator))
}

// Use only the selected paragraphs, or the current paragraph for a caret.
// Reject mixed selections rather than silently discarding tables or lists.
export function textSource(view: EditorView) {
  const { doc, selection } = view.state
  const { empty, $from } = selection
  const range = empty && $from.parent.isTextblock
    ? TextSelection.create(doc, $from.start(), $from.end()) : selection
  let valid = true
  doc.nodesBetween(range.from, range.to, node => {
    if (node.isBlock && node.type !== schema.nodes.paragraph) valid = false
  })
  const text = doc.textBetween(range.from, range.to, '\n', '\n')
  return valid && text.trim() ? { text, range } : null
}

export function tableToText(view: EditorView, lines: string[]) {
  const table = findTable(view.state.selection.$from)
  if (!table || !lines.some(line => line.trim())) throw new Error('没有可转换的表格内容')
  const paragraphs = Fragment.fromArray(lines.map(paragraph))
  const tr = closeHistory(view.state.tr).replaceWith(table.pos, table.pos + table.node.nodeSize, paragraphs)
  tr.setSelection(TextSelection.create(tr.doc, table.pos + 1, table.pos + paragraphs.size - 1))
  view.dispatch(tr.scrollIntoView())
  view.focus()
}
