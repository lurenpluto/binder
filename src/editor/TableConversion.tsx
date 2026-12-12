import { useState } from 'react'
import { createPortal } from 'react-dom'
import { findTable } from 'prosemirror-tables'
import type { EditorView } from 'prosemirror-view'
import { Modal } from '../ui/Modal.tsx'
import { createTable, delimitedLines, insertTable, parseDelimited, tableToText, tableValues, textSource } from './tables.ts'

const separators = [
  ['\t', '制表符 (Tab)'], [',', '英文逗号 (,)'], ['，', '中文逗号 (，)'], ['|', '竖线 (|)'],
  [';', '分号 (;)'], ['；', '中文分号 (；)'], [' ', '空格'],
] as const

export function TableConversion({ view, dismiss }: { view: EditorView; dismiss: () => void }) {
  const [source] = useState(() => {
    const { doc, selection } = view.state
    const table = findTable(selection.$from)
    return { doc, selection, values: table ? tableValues(table.node) : null, input: table ? null : textSource(view) }
  })
  const { values, input } = source
  const [separator, setSeparator] = useState<string>(() =>
    separators.find(([sep]) => sep !== ' ' && input?.text.includes(sep))?.[0] ?? '\t')
  const [header, setHeader] = useState(false)
  const [failure, setFailure] = useState('')
  let rows: string[][] = [], error = ''
  try {
    if (!values && !input) error = '请先选择要转换的普通段落'
    else rows = values ?? parseDelimited(input!.text, separator)
    if (values && !values.some(row => row.some(cell => cell.trim()))) error = '空表格没有可转换的文字'
  } catch (cause) { error = (cause as Error).message }
  const cols = Math.max(0, ...rows.map(row => row.length))
  const lines = values ? delimitedLines(values, separator) : []
  function close() {
    dismiss()
    queueMicrotask(() => { if (!view.isDestroyed) view.focus() })
  }
  function convert() {
    if (view.isDestroyed || !view.editable || !source.doc.eq(view.state.doc) || !source.selection.eq(view.state.selection)) {
      setFailure('内容或选区已变化，请取消后重新选择')
      return
    }
    try {
      if (values) tableToText(view, lines)
      else if (input) insertTable(view, createTable(rows.length, cols, rows, header), input.range)
      close()
    } catch (cause) { setFailure((cause as Error).message) }
  }
  return createPortal(<Modal title={values ? '表格转文字' : '文字转表格'} close={close}>
    <div className="table-conversion">
      <div className="conversion-options">
        <label>列分隔符<select data-initial-focus value={separator} onChange={event => setSeparator(event.target.value)}>
          {separators.map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select></label>
        {!values && <label><input type="checkbox" checked={header} onChange={event => setHeader(event.target.checked)} />首行作为表头</label>}
      </div>
      <p className="muted">{values
        ? '转换整张表格，每行一个段落。合并格的内容保留在左上格，其余位置留空。'
        : '每行一条记录，缺少的单元格会留空。引号可包住含分隔符或换行的文字。'}转换只保留文字，可撤销。</p>
      {!error && <>
        <div className="conversion-caption">预览 · {rows.length} 行 × {cols} 列{rows.length > 5 && '（前 5 行）'}</div>
        <div className="conversion-preview">
          {values ? <pre>{lines.slice(0, 5).join('\n').split('\t').map((part, i) =>
            <span key={i}>{i > 0 && <i title="制表符">⇥</i>}{part}</span>)}</pre>
            : <table><tbody>{rows.slice(0, 5).map((row, y) => {
              const Cell = !y && header ? 'th' : 'td'
              return <tr key={y}>{Array.from({ length: cols }, (_, x) => <Cell key={x}>{row[x]}</Cell>)}</tr>
            })}</tbody></table>}
        </div>
      </>}
      {(failure || error) && <p role="alert" className="error-text">{failure || error}</p>}
      <div className="modal-actions">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={!!(error || failure)} onClick={convert}>转换</button>
      </div>
    </div>
  </Modal>, document.body)
}
