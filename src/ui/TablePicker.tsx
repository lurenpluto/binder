import { useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { Node as PMNode } from 'prosemirror-model'
import type { EditorView } from 'prosemirror-view'
import { isInTable } from 'prosemirror-tables'
import { TableMenu } from '../editor/TableMenu.tsx'
import { TableConversion } from '../editor/TableConversion.tsx'
import { TableData } from '../editor/TableData.tsx'
import { TableImport } from '../editor/TableImport.tsx'
import { createTable, textSource } from '../editor/tables.ts'
import { menuAnchor, type MenuAnchor } from './ContextMenu.tsx'
import { MAX_TABLE_COLS, MAX_TABLE_ROWS } from '../domain/table.ts'
import { Icon } from './Icon.tsx'

const COLS = 8, ROWS = 6

export function TablePicker({ editor, disabled, insert, onLeave }: {
  editor: EditorView | null; disabled: boolean
  insert: (view: EditorView | null, table: PMNode) => void
  onLeave: () => void
}) {
  const button = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null)
  const [target, setTarget] = useState<{ view: EditorView | null } | null>(null)
  const [menu, setMenu] = useState<{ view: EditorView; anchor: MenuAnchor } | null>(null)
  const [convert, setConvert] = useState<EditorView | null>(null)
  const [inspect, setInspect] = useState<EditorView | null>(null)
  const [importing, setImporting] = useState<{ view: EditorView | null } | null>(null)
  const [rows, setRows] = useState('2'), [cols, setCols] = useState('3')
  const choose = (row: number, col: number) => { setRows(String(row)); setCols(String(col)) }
  function close(restore = false) {
    setTarget(null)
    if (restore) {
      if (target?.view && !target.view.isDestroyed) target.view.focus()
      else button.current?.focus()
    }
  }
  function submit(row: number, col: number) {
    if (!target || disabled || target.view?.isDestroyed) return
    close()
    insert(target.view, createTable(row, col))
  }
  useLayoutEffect(() => {
    if (!target) return
    const element = panel.current!
    const anchor = button.current!.getBoundingClientRect()
    element.style.left = Math.max(8, Math.min(anchor.left, innerWidth - element.offsetWidth - 8)) + 'px'
    element.style.top = Math.max(8, Math.min(anchor.bottom + 6, innerHeight - element.offsetHeight - 8)) + 'px'
    element.querySelector<HTMLButtonElement>('button[tabindex="0"]')?.focus({ preventScroll: true })
    const outside = (event: Event) => {
      if (event.target instanceof Node && (element.contains(event.target) || button.current?.contains(event.target))) return
      if (event.type === 'resize' || event.type === 'scroll') return close(true)
      // Blur from a React portal bubbles to the toolbar, bypassing the
      // text block's own handler when the user leaves without inserting.
      if (target.view && event.target instanceof Node && !target.view.dom.closest('article')?.contains(event.target)) onLeave()
      setTarget(null)
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('focusin', outside)
    window.addEventListener('resize', outside)
    window.addEventListener('scroll', outside, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('focusin', outside)
      window.removeEventListener('resize', outside)
      window.removeEventListener('scroll', outside, true)
    }
  }, [target])
  // Keep an empty, focused text block alive while choosing the table size.
  const container = target?.view?.dom.closest('article') ?? document.body
  const active = target?.view && !target.view.isDestroyed ? target.view : null
  const inTable = active && isInTable(active.state)
  return <>
    <button ref={button} disabled={disabled} aria-label="表格" title="插入表格" aria-expanded={!!target} aria-haspopup="dialog"
      onMouseDown={event => event.preventDefault()} onClick={() => {
        if (target) return close(true)
        choose(2, 3)
        setTarget({ view: editor && !editor.isDestroyed && editor.hasFocus() ? editor : null })
      }}><Icon name="table" /><span>表格</span><Icon name="chevron" size={12} /></button>
    {target && createPortal(<div ref={panel} className="table-picker" role="dialog" aria-label="插入表格"
      onKeyDown={event => { if (event.key === 'Escape') { event.preventDefault(); close(true) } }}>
      <div className="table-summary"><strong>插入表格</strong><span aria-live="polite">{cols || '–'} 列 × {rows || '–'} 行</span></div>
      <div className="table-sizes" onKeyDown={event => {
        const index = Array.from(event.currentTarget.children).indexOf(event.target as Element)
        const dx = Number(event.key === 'ArrowRight') - Number(event.key === 'ArrowLeft')
        const dy = Number(event.key === 'ArrowDown') - Number(event.key === 'ArrowUp')
        if (!dx && !dy) return
        event.preventDefault()
        const x = Math.max(0, Math.min(COLS - 1, index % COLS + dx))
        const y = Math.max(0, Math.min(ROWS - 1, Math.floor(index / COLS) + dy))
        choose(y + 1, x + 1)
        ;(event.currentTarget.children[y * COLS + x] as HTMLElement).focus()
      }}>
        {Array.from({ length: COLS * ROWS }, (_, i) => {
          const col = i % COLS + 1, row = Math.floor(i / COLS) + 1
          return <button key={i} aria-label={`${row} 行 ${col} 列`} className={row <= +rows && col <= +cols ? 'filled' : ''}
            tabIndex={row === +rows && col === +cols ? 0 : -1} onPointerEnter={() => choose(row, col)} onClick={() => submit(row, col)} />
        })}
      </div>
      <form onSubmit={event => { event.preventDefault(); submit(+rows, +cols) }}>
        <label>列<input type="number" min={1} max={MAX_TABLE_COLS} required value={cols} onChange={event => setCols(event.target.value)} /></label>
        <label>行<input type="number" min={1} max={MAX_TABLE_ROWS} required value={rows} onChange={event => setRows(event.target.value)} /></label>
        <button type="submit" className="primary">插入</button>
      </form>
      <div className="picker-actions">
        {inTable && <button onClick={() => {
          close(true)
          setMenu({ view: active, anchor: menuAnchor(button.current!) })
        }}>表格排版</button>}
        <button disabled={!active || (!inTable && !textSource(active))}
          title={inTable ? '转换整张表格' : '选择文字或把光标放在普通段落中'}
          onClick={() => { close(true); setConvert(active) }}>{inTable ? '表格转文字' : '文字转表格'}</button>
      </div>
      <div className="picker-actions">
        {inTable && <button onClick={() => { close(true); setInspect(active) }}>表格数据</button>}
        <button onClick={() => { close(); setImporting(target) }}>导入 CSV / TSV</button>
      </div>
    </div>, container)}
    {menu && createPortal(<TableMenu view={menu.view} target={menu.anchor} dismiss={() => setMenu(null)}
      inspect={() => setInspect(menu.view)} convert={() => setConvert(menu.view)} />, document.body)}
    {convert && <TableConversion view={convert} dismiss={() => setConvert(null)} />}
    {inspect && <TableData view={inspect} dismiss={() => setInspect(null)} />}
    {importing && <TableImport view={importing.view} insert={insert} disabled={disabled} dismiss={() => setImporting(null)} />}
  </>
}
