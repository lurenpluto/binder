import { useEffect, useMemo, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { Modal } from '../ui/Modal.tsx'
import { MAX_TABLE_COLS, MAX_TABLE_ROWS } from '../domain/table.ts'
import { createTable } from './tables.ts'
import { parseFile } from './tableData.ts'

async function readFile(file: File) {
  if (file.size > 2 * 1024 * 1024) throw new Error('文件超过 2 MiB，请分段导入')
  const bytes = await file.arrayBuffer()
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  catch { throw new Error('无法识别文字，请将文件另存为 UTF-8 后重试') }
}

export function TableImport({ view, disabled, insert, dismiss }: {
  view: EditorView | null; disabled: boolean
  insert: (view: EditorView | null, table: PMNode) => void; dismiss: () => void
}) {
  const [source] = useState(view?.state)
  const [file, setFile] = useState<File>()
  const [text, setText] = useState<string>()
  const [separator, setSeparator] = useState(',')
  const [header, setHeader] = useState(true)
  const [failure, setFailure] = useState('')
  useEffect(() => {
    if (!file) return
    let active = true
    readFile(file).then(value => { if (active) setText(value) })
      .catch(error => { if (active) setFailure(error.message) })
    return () => { active = false }
  }, [file])
  const { rows, error } = useMemo(() => {
    if (text === undefined) return { rows: [] }
    try { return { rows: parseFile(text, separator) } }
    catch (cause) { return { rows: [], error: (cause as Error).message } }
  }, [text, separator])
  const cols = Math.max(0, ...rows.map(row => row.length))
  function close() {
    dismiss()
    queueMicrotask(() => { if (view && !view.isDestroyed) view.focus() })
  }
  function submit() {
    if (view && (view.isDestroyed || !view.editable || !source?.doc.eq(view.state.doc) || !source.selection.eq(view.state.selection))) {
      return setFailure('内容或选区已变化，请关闭后重新导入')
    }
    insert(view, createTable(rows.length, cols, rows, header))
    close()
  }
  // A new, empty text block must keep focus within its article during import.
  return createPortal(<Modal title="导入 CSV / TSV" close={close}>
    <div className="table-import">
      <input data-initial-focus aria-label="选择表格文件" type="file" accept=".csv,.tsv" onChange={event => {
        const selected = event.target.files?.[0]
        setFile(selected)
        setSeparator(selected?.name.toLowerCase().endsWith('.tsv') ? '\t' : ',')
        setText(undefined)
        setFailure('')
      }} />
      <p className="muted">请使用 UTF-8 文件，最大 2 MiB，最多 {MAX_TABLE_ROWS} 行、{MAX_TABLE_COLS} 列。按文字导入，短行补空，公式不会执行。</p>
      <div className="conversion-options">
        <label>列分隔符<select value={separator} onChange={event => setSeparator(event.target.value)}>
          <option value=",">逗号 (CSV)</option><option value={'\t'}>制表符 (TSV)</option>
        </select></label>
        <label><input type="checkbox" checked={header} onChange={event => setHeader(event.target.checked)} />首行作为表头</label>
      </div>
      {rows.length > 0 && <>
        <div className="conversion-caption">预览 · {rows.length} 行 × {cols} 列{rows.length > 5 && '（前 5 行）'}</div>
        <div className="conversion-preview"><table><tbody>
          {rows.slice(0, 5).map((row, y) => {
            const Cell = !y && header ? 'th' : 'td'
            return <tr key={y}>{Array.from({ length: cols }, (_, x) => <Cell key={x}>{row[x]}</Cell>)}</tr>
          })}
        </tbody></table></div>
      </>}
      {(failure || error) && <p role="alert" className="error-text">{failure || error}</p>}
      <div className="modal-actions">
        <button onClick={close}>取消</button>
        <button className="primary" disabled={disabled || !rows.length || !!failure} onClick={submit}>导入表格</button>
      </div>
    </div>
  </Modal>, view?.dom.closest('article') ?? document.body)
}
