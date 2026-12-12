import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { EditorView } from 'prosemirror-view'
import { typedTableRepresentations } from 'buckyos/transfer'
import { Modal } from '../ui/Modal.tsx'
import {
  applyRows, dataset, query, spreadsheet, summarize, tableSource, typedTable,
  type Filter, type Kind, type Order,
} from './tableData.ts'

const kinds: Record<Kind, string> = { text: '文本', number: '数字', percent: '百分比', date: '日期', boolean: '布尔值' }
const all: Filter = { column: -1, op: 'contains', input: '' }

function download(rows: string[][], format: 'csv' | 'tsv') {
  const csv = format === 'csv'
  const blob = new Blob(['\uFEFF', spreadsheet(rows, csv ? ',' : '\t')], {
    type: (csv ? 'text/csv' : 'text/tab-separated-values') + ';charset=utf-8',
  })
  const link = document.createElement('a')
  link.href = URL.createObjectURL(blob)
  link.download = 'Binder-表格.' + format
  link.click()
  setTimeout(() => URL.revokeObjectURL(link.href), 10000)
}

export function TableData({ view, dismiss }: { view: EditorView; dismiss: () => void }) {
  const [source] = useState(() => tableSource(view))
  const [header, setHeader] = useState(source.header)
  const [column, setColumn] = useState(source.left)
  const [asText, setAsText] = useState(new Set<number>())
  const [order, setOrder] = useState<Order>('original')
  const [filter, setFilter] = useState<Filter>(all)
  const [failure, setFailure] = useState('')
  const [copied, setCopied] = useState(false)
  const preview = useRef<HTMLDivElement>(null)
  const data = useMemo(() => dataset(source.values, header, asText), [source, header, asText])
  const { columns } = data, { kind, name } = columns[column]
  const filterKind = columns[filter.column]?.kind
  const noInput = filter.op === 'empty' || filter.op === 'filled'
  const { rows, filtering, error } = query(data, column, order, filter)
  const summary = summarize(rows, column, kind)
  const indices = [...(header ? [0] : []), ...rows.map(row => row.index)]
  const visible = indices.map(i => source.values[i])
  const reordered = order !== 'original' && indices.some((index, i) => index !== i)
  const options = columns.map(({ name }, i) => <option key={i} value={i}>{name}</option>)

  useLayoutEffect(() => {
    const box = preview.current!
    const active = box.querySelector('th button[aria-pressed=true]')!.getBoundingClientRect()
    const left = box.getBoundingClientRect().left + box.clientLeft
    const right = left + box.clientWidth
    if (active.left < left || active.width > box.clientWidth) box.scrollLeft += active.left - left
    else if (active.right > right) box.scrollLeft += active.right - right
    box.scrollTop = 0
  }, [column, order, filter, data])

  function close() {
    dismiss()
    queueMicrotask(() => { if (!view.isDestroyed) view.focus() })
  }
  function apply(copy: boolean) {
    try {
      applyRows(view, source, indices, copy)
      close()
    } catch (cause) { setFailure((cause as Error).message) }
  }
  async function copyTyped() {
    try {
      const html = typedTableRepresentations(typedTable(columns, rows))['text/html']
      const plain = spreadsheet([columns.map(c => c.name), ...rows.map(r => r.cells)], '\t')
      await navigator.clipboard.write([new ClipboardItem({
        'text/html': new Blob([html], { type: 'text/html' }),
        'text/plain': new Blob([plain], { type: 'text/plain' }),
      })])
      setFailure('')
      setCopied(true)
    } catch {
      setFailure('无法写入剪贴板，请允许浏览器复制，或导出 CSV / TSV。')
    }
  }
  return createPortal(<Modal title="表格数据" close={close}>
    <div className="table-data" onChange={() => { setFailure(''); setCopied(false) }}>
      <div className="data-tools">
        <label>当前列<select data-initial-focus value={column} onChange={event => setColumn(+event.target.value)}>{options}</select></label>
        <label>类型<select value={asText.has(column) ? 'text' : 'auto'} onChange={event => {
          const next = new Set(asText)
          if (event.target.value === 'text') next.add(column)
          else next.delete(column)
          setAsText(next)
          if (filter.column === column && ['lt', 'gt'].includes(filter.op)) setFilter(all)
        }}>
          <option value="auto">自动识别{asText.has(column) ? '' : ' · ' + kinds[kind]}</option>
          <option value="text">保留为文本</option>
        </select></label>
        <label>排序<select value={order} onChange={event => setOrder(event.target.value as Order)}>
          <option value="original">原顺序</option><option value="asc">升序 ↑</option><option value="desc">降序 ↓</option>
        </select></label>
        <label className="data-header"><input type="checkbox" checked={header} onChange={event => {
          setHeader(event.target.checked)
          setFilter(all)
        }} />首行作为表头</label>
      </div>
      <div className="data-tools">
        <label>筛选列<select value={filter.column} onChange={event => setFilter({ ...all, column: +event.target.value })}>
          <option value={-1}>全部列</option>{options}
        </select></label>
        {filter.column !== -1 && <select aria-label="筛选条件" value={filter.op}
          onChange={event => setFilter({ ...filter, op: event.target.value as Filter['op'], input: '' })}>
          <option value="contains">包含</option><option value="equals">文字等于</option>
          {['percent', 'number', 'date'].includes(filterKind) && <>
            <option value="gt">大于</option><option value="lt">小于</option>
          </>}
          <option value="empty">为空</option><option value="filled">非空</option>
        </select>}
        {!noInput && <input type="search" aria-label="筛选内容" placeholder={filterKind === 'percent' ? '如 75%' : '输入筛选内容'}
          value={filter.input} onChange={event => setFilter({ ...filter, input: event.target.value })} />}
        <button disabled={filter.column === -1 && !filter.input} onClick={() => { setFilter(all); setCopied(false) }}>清除筛选</button>
      </div>
      <div className="data-caption">
        <span aria-live="polite">显示 {rows.length} / {data.rows.length} 行</span>
        <span>{source.merged ? '合并格的值仅出现在左上格。请先拆分再写回。' :
          filtering ? '筛选仅影响预览、导出和副本。清除筛选后可排序原表。' : '点列名切换统计和排序列。应用排序后可撤销。'}</span>
      </div>
      <div className="conversion-preview data-preview" ref={preview}>
        <table aria-label="数据预览">
          <thead><tr>{columns.map((item, x) => <th key={x} aria-sort={x !== column || order === 'original' ? undefined :
            order === 'asc' ? 'ascending' : 'descending'}>
            <button aria-pressed={x === column} onClick={() => setColumn(x)}>
              <b>{item.name}{x === column && order !== 'original' ? order === 'asc' ? ' ↑' : ' ↓' : ''}</b>
              <span>{kinds[item.kind]}</span>
            </button>
          </th>)}</tr></thead>
          <tbody>{rows.map(({ cells, index }) => <tr key={index}>{cells.map((text, x) =>
            <td key={x} className={x === column ? 'current' : ''}>{text}</td>)}</tr>)}</tbody>
        </table>
        {!rows.length && <p className="muted">{error || (data.rows.length ? '没有符合条件的行' : '没有数据行，请检查表头设置')}</p>}
      </div>
      <div className="data-stats" aria-label="当前列统计">
        <strong title={name}>{name}</strong>
        {Object.entries(summary).map(([label, value]) => <span key={label}>{label} <b>{value}</b></span>)}
      </div>
      <div className="data-caption" role="status">
        {failure ? <span className="error-text">{failure}</span> : copied ? '已复制，可粘贴到 AI Workspace。' :
          '导出和复制使用当前结果。类型设置仅本次有效，CSV / TSV 中疑似公式的文字会加单引号。'}
      </div>
      <div className="modal-actions">
        <button disabled={!rows.length} onClick={copyTyped}>复制为 BuckyOS 表格</button>
        <button disabled={!rows.length} onClick={() => download(visible, 'csv')}>导出 CSV</button>
        <button disabled={!rows.length} onClick={() => download(visible, 'tsv')}>导出 TSV</button>
        <button className="data-insert" disabled={source.merged || !rows.length} onClick={() => apply(true)}>插入结果副本</button>
        <button className="primary" disabled={source.merged || filtering || !reordered} onClick={() => apply(false)}>应用排序到原表</button>
      </div>
    </div>
  </Modal>, document.body)
}
