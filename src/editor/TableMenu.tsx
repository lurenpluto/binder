import type { Command } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import { closeHistory } from 'prosemirror-history'
import {
  addColumnAfter, addColumnBefore, addRowAfter, addRowBefore, deleteColumn, deleteRow, deleteTable,
  isInTable, mergeCells, selectedRect, splitCell,
} from 'prosemirror-tables'
import { ContextMenu, type MenuAnchor } from '../ui/ContextMenu.tsx'
import { MAX_TABLE_COLS, MAX_TABLE_ROWS } from '../domain/table.ts'
import { exitTable } from './tables.ts'
import { commonStyles, fills, selectCells, styleCells, toggleFirst } from './tableFormat.ts'
import { Icon } from '../ui/Icon.tsx'

export function TableMenu({ view, target, dismiss, convert, inspect }: {
  view: EditorView; target: MenuAnchor; dismiss: () => void; convert: () => void; inspect: () => void
}) {
  if (view.isDestroyed || !view.editable || !isInTable(view.state)) return null
  const { map, left, right, top, bottom } = selectedRect(view.state)
  const close = (restore = false) => { dismiss(); if (restore && !view.isDestroyed) view.focus() }
  const styles = commonStyles(view.state)
  const apply = (command: Command) => {
    close(true)
    if (!view.isDestroyed && view.editable && isInTable(view.state)) {
      command(view.state, tr => view.dispatch(tr.docChanged ? closeHistory(tr) : tr), view)
    }
  }
  const item = (name: string, command: Command, enabled = true) =>
    <button role="menuitem" tabIndex={-1} className={command === deleteTable ? 'danger' : undefined}
      disabled={!enabled || !command(view.state)} onClick={() => apply(command)}>{name}</button>
  const align = (name: string, value: string, vertical = false) => {
    const key = vertical ? 'verticalAlign' : 'align'
    const fallback = vertical ? 'top' : 'left'
    const current = styles[key] === null ? fallback : styles[key]
    return <button role="menuitem" aria-label={name} title={name} tabIndex={-1} aria-current={current === value}
      onClick={() => apply(styleCells(key, value === fallback ? null : value))}><Icon name={'align-' + value} size={17} /></button>
  }
  return <ContextMenu className="table-menu" label="表格操作" target={target} close={close}>
    <div className="table-choices">
      {item('选择整行', selectCells('row'))}
      {item('选择整列', selectCells('column'))}
      {item('选择表格', selectCells('table'))}
    </div>
    <div role="separator" />
    <div className="table-choices cell-align">
      {align('左对齐', 'left')}{align('水平居中', 'center')}{align('右对齐', 'right')}
      <i />
      {align('顶端对齐', 'top', true)}{align('垂直居中', 'middle', true)}{align('底端对齐', 'bottom', true)}
    </div>
    <div className="table-choices cell-fills" role="group" aria-label="单元格底色">
      {fills.map(([name, color]) => <button key={name} role="menuitem" title={name} aria-label={name} tabIndex={-1}
        aria-current={styles.background === color} onClick={() => apply(styleCells('background', color))}>
        <i style={color ? { backgroundColor: color } : undefined} className={color ? '' : 'clear-fill'} />
      </button>)}
    </div>
    <div role="separator" />
    <div className="table-pairs">
      {item('在上方插入行', addRowBefore, map.height < MAX_TABLE_ROWS)}
      {item('在下方插入行', addRowAfter, map.height < MAX_TABLE_ROWS)}
      {item('在左侧插入列', addColumnBefore, map.width < MAX_TABLE_COLS)}
      {item('在右侧插入列', addColumnAfter, map.width < MAX_TABLE_COLS)}
      {item('删除行', deleteRow, bottom - top < map.height)}
      {item('删除列', deleteColumn, right - left < map.width)}
    </div>
    <div role="separator" />
    <div className="table-pairs">
      {item('合并单元格', mergeCells)}
      {item('拆分单元格', splitCell)}
      {item('切换首行表头', toggleFirst('row'))}
      {item('切换首列表头', toggleFirst('column'))}
    </div>
    <div role="separator" />
    <div className="table-pairs">
      <button role="menuitem" tabIndex={-1} onClick={() => { close(true); inspect() }}>表格数据</button>
      <button role="menuitem" tabIndex={-1} onClick={() => { close(true); convert() }}>表格转文字</button>
    </div>
    {item('在表格下方输入', exitTable)}
    <div role="separator" />
    {item('删除表格', deleteTable)}
  </ContextMenu>
}
