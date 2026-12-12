import type { TypedTable } from 'buckyos/transfer'
import { Fragment, type Node as PMNode } from 'prosemirror-model'
import { closeHistory } from 'prosemirror-history'
import { Selection } from 'prosemirror-state'
import { selectedRect } from 'prosemirror-tables'
import type { EditorView } from 'prosemirror-view'
import { delimitedLines, insertTable, parseDelimited, tableValues } from './tables.ts'

export type Kind = 'text' | 'number' | 'percent' | 'boolean' | 'date'
export type Order = 'original' | 'asc' | 'desc'
export type Filter = {
  column: number // -1 searches all columns
  op: 'contains' | 'equals' | 'empty' | 'filled' | 'gt' | 'lt'
  input: string
}
type Column = { name: string; kind: Kind }
type Row = { index: number; cells: string[] }
const collator = new Intl.Collator('zh-CN')

// Don't reinterpret identifiers, very precise decimals or mixed columns.
function classify(text: string): Kind {
  if (/^(true|false)$/i.test(text)) return 'boolean'
  if (/^\d{4}-\d{2}-\d{2}$/.test(text)) {
    const date = new Date(text)
    if (Number.isFinite(date.getTime()) && date.toISOString().startsWith(text)) return 'date'
  }
  if (/^[+-]?(?:0|[1-9]\d*)(?:\.\d+)?%?$/.test(text) && text.replace(/\D/g, '').length <= 15) {
    return text.endsWith('%') ? 'percent' : 'number'
  }
  return 'text'
}

function infer(values: string[]): Kind {
  let kind: Kind | undefined
  for (const text of values) {
    if (!text.trim()) continue
    const next = classify(text.trim())
    if (next === 'text' || (kind && next !== kind)) return 'text'
    kind = next
  }
  return kind ?? 'text'
}

export function dataset(values: string[][], header: boolean, asText: ReadonlySet<number>) {
  const rows = values.map((cells, index) => ({ cells, index })).slice(header ? 1 : 0)
  const names = new Set<string>()
  const columns: Column[] = values[0].map((cell, i) => {
    const label = (header && cell.trim()) || '第 ' + (i + 1) + ' 列'
    let name = label, suffix = 2
    while (names.has(name)) name = label + ' (' + suffix++ + ')'
    names.add(name)
    return { name, kind: asText.has(i) ? 'text' : infer(rows.map(row => row.cells[i])) }
  })
  return { rows, columns }
}

function numeric(text: string) { return Number(text.trim().replace(/%$/, '')) }

function compare(a: string, b: string, kind: Kind) {
  if (kind === 'number' || kind === 'percent') return numeric(a) - numeric(b)
  return collator.compare(a.trim(), b.trim())
}

export function query(data: ReturnType<typeof dataset>, column: number, order: Order, filter: Filter) {
  const { op, input, column: key } = filter
  const needle = input.trim().toLowerCase()
  const filtering = op === 'empty' || op === 'filled' || !!needle
  const kind = data.columns[key]?.kind
  if (needle && (op === 'gt' || op === 'lt')) {
    const valid = kind === 'percent' ? ['number', 'percent'].includes(classify(needle)) : classify(needle) === kind
    if (!valid) return { rows: [], filtering, error: kind === 'date' ? '请输入有效日期，如 2026-12-01' : '请输入有效数值' }
  }
  const rows = data.rows.filter(({ cells }) => {
    if (!filtering) return true
    if (key === -1) return cells.some(text => text.toLowerCase().includes(needle))
    const text = cells[key].trim().toLowerCase()
    switch (op) {
      case 'contains': return text.includes(needle)
      case 'equals': return text === needle
      case 'empty': return !text
      case 'filled': return !!text
      case 'gt': return !!text && compare(text, needle, kind) > 0
      case 'lt': return !!text && compare(text, needle, kind) < 0
    }
  })
  if (order !== 'original') rows.sort((a, b) => {
    const left = a.cells[column], right = b.cells[column]
    if (!left.trim() || !right.trim()) return Number(!left.trim()) - Number(!right.trim())
    return (order === 'asc' ? 1 : -1) * compare(left, right, data.columns[column].kind)
  })
  return { rows, filtering }
}

export function summarize(rows: Row[], column: number, kind: Kind) {
  const items = rows.map(row => row.cells[column].trim()).filter(Boolean)
  const counts = { 非空: items.length, 空白: rows.length - items.length }
  if (!items.length) return counts
  if (kind === 'date') {
    items.sort()
    return { ...counts, 最早: items[0], 最晚: items.at(-1) }
  }
  if (kind === 'boolean') return { ...counts, TRUE: items.filter(item => item.toLowerCase() === 'true').length }
  if (kind === 'text') return { ...counts, 不重复: new Set(items).size }
  // Sum in base 10, even when large positive and negative values cancel.
  const decimals = items.map(text => text.replace(/%$/, '').split('.'))
  const scale = Math.max(...decimals.map(([, fraction]) => fraction?.length ?? 0))
  const numbers = decimals.map(([whole, fraction = '']) => BigInt(whole + fraction.padEnd(scale, '0')))
  const total = numbers.reduce((sum, n) => sum + n, 0n)
  const formatted = (n: bigint, places: number) => {
    const digits = (n < 0n ? -n : n).toString().padStart(places + 1, '0')
    const fraction = places ? digits.slice(-places).replace(/0+$/, '') : ''
    return (n < 0n ? '-' : '') + digits.slice(0, digits.length - places) +
      (fraction && '.' + fraction) + (kind === 'percent' ? '%' : '')
  }
  const count = BigInt(numbers.length)
  const average = (total * 1000000n + (total < 0n ? -1n : 1n) * (count / 2n)) / count
  return {
    ...counts, 合计: formatted(total, scale), 平均: formatted(average, scale + 6),
    最小: formatted(numbers.reduce((a, b) => a < b ? a : b), scale),
    最大: formatted(numbers.reduce((a, b) => a > b ? a : b), scale),
  }
}

export function typedTable(columns: Column[], rows: Row[]): TypedTable {
  return {
    fields: columns.map(({ name, kind }) => ({ name, type: kind === 'percent' ? 'number' : kind })),
    rows: rows.map(({ cells }) => cells.map((text, i) => {
      if (!text.trim()) return {}
      switch (columns[i].kind) {
        case 'text': return { value: text, text }
        case 'date': return { value: text.trim(), text }
        case 'boolean': return { value: text.trim().toLowerCase() === 'true', text }
        case 'percent': return { value: Number(text.trim().replace(/%$/, 'e-2')), text }
        case 'number': return { value: numeric(text), text }
      }
    })),
  }
}

export function tableSource(view: EditorView) {
  const { table, tableStart, left, map } = selectedRect(view.state)
  return {
    table, pos: tableStart - 1, left, values: tableValues(table),
    header: table.child(0).children.every(cell => cell.type.spec.tableRole === 'header_cell'),
    merged: new Set(map.map).size !== map.width * map.height,
    doc: view.state.doc, selection: view.state.selection,
  }
}

// Keep original row nodes, including rich text, marks, widths and styling.
export function applyRows(view: EditorView, source: ReturnType<typeof tableSource>, indexes: number[], copy: boolean) {
  if (view.isDestroyed || !view.editable || !source.doc.eq(view.state.doc) || !source.selection.eq(view.state.selection)) {
    throw new Error('内容或选区已变化，请关闭后重新打开表格数据')
  }
  const { pos, table } = source
  if (source.merged || !indexes.length || new Set(indexes).size !== indexes.length ||
      (!copy && indexes.length !== table.childCount)) throw new Error('无法应用到原表')
  const result: PMNode = table.copy(Fragment.fromArray(indexes.map(i => table.child(i))))
  if (copy) return insertTable(view, result)
  const tr = closeHistory(view.state.tr).replaceWith(pos, pos + table.nodeSize, result)
  view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(pos + 1))).scrollIntoView())
}

export function parseFile(text: string, separator: string) {
  text = text.replace(/^\uFEFF/, '')
  if (!text.trim()) throw new Error('文件没有可导入的内容')
  if (text.includes('\0')) throw new Error('请使用 UTF-8 编码的 CSV 或 TSV 文件')
  return parseDelimited(text, separator, 'file')
}

// Escape spreadsheet formula prefixes only in the external text format.
function spreadsheetText(text: string) {
  if (/^[+-]\d+(?:\.\d+)?%?$/.test(text)) return text
  return /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/.test(text) ? "'" + text : text
}

export function spreadsheet(rows: string[][], separator: string) {
  return delimitedLines(rows.map(row => row.map(spreadsheetText)), separator).join('\r\n') + '\r\n'
}
