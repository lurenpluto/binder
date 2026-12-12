import type { Command } from 'prosemirror-state'
import type { EditorView } from 'prosemirror-view'
import {
  addColumnAfter, addColumnBefore, addRowAfter, addRowBefore, deleteColumn, deleteRow, deleteTable,
  isInTable, mergeCells, selectedRect, splitCell, toggleHeader,
} from 'prosemirror-tables'
import { ContextMenu, type MenuAnchor } from '../ui/ContextMenu.tsx'
import { MAX_TABLE_COLS, MAX_TABLE_ROWS } from '../domain/table.ts'
import { exitTable } from './tables.ts'

const toggleHeaderRow = toggleHeader('row')

export function TableMenu({ view, target, dismiss }: { view: EditorView; target: MenuAnchor; dismiss: () => void }) {
  if (view.isDestroyed || !view.editable || !isInTable(view.state)) return null
  const { map, left, right, top, bottom } = selectedRect(view.state)
  const close = (restore = false) => { dismiss(); if (restore && !view.isDestroyed) view.focus() }
  const item = (name: string, command: Command, enabled = true) =>
    <button role="menuitem" tabIndex={-1} className={command === deleteTable ? 'danger' : undefined}
      disabled={!enabled || !command(view.state)} onClick={() => {
        close(true)
        if (view.editable && isInTable(view.state)) command(view.state, view.dispatch, view)
      }}>{name}</button>
  return <ContextMenu label="表格操作" target={target} close={close}>
    {item('在上方插入行', addRowBefore, map.height < MAX_TABLE_ROWS)}
    {item('在下方插入行', addRowAfter, map.height < MAX_TABLE_ROWS)}
    {item('在左侧插入列', addColumnBefore, map.width < MAX_TABLE_COLS)}
    {item('在右侧插入列', addColumnAfter, map.width < MAX_TABLE_COLS)}
    <div role="separator" />
    {item('删除行', deleteRow, bottom - top < map.height)}
    {item('删除列', deleteColumn, right - left < map.width)}
    <div role="separator" />
    {item('合并单元格', mergeCells)}
    {item('拆分单元格', splitCell)}
    {item('切换首行表头', toggleHeaderRow)}
    {item('在表格下方输入', exitTable)}
    <div role="separator" />
    {item('删除表格', deleteTable)}
  </ContextMenu>
}
