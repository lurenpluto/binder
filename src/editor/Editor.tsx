import { useLayoutEffect, useRef, useState } from 'react'
import { EditorState, Selection, type Command } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { baseKeymap, chainCommands, setBlockType, toggleMark } from 'prosemirror-commands'
import { closeHistory, history, redo, undo } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list'
import { schema } from './schema.ts'
import { CellSelection, columnResizing, deleteCellSelection, goToNextCell, isInTable, tableEditing } from 'prosemirror-tables'
import { CELL_WIDTH, clipboardText, exitTable, nextCell } from './tables.ts'
import { TableMenu } from './TableMenu.tsx'
import { menuAnchor, type MenuAnchor } from '../ui/ContextMenu.tsx'
import { hasContent, same, type RichNode } from '../domain/model.ts'

export type Format = 'bold' | 'italic' | 'underline' | 'paragraph' | 'heading' | 'list' | 'numbered' | 'undo' | 'redo'
export function format(view: EditorView | null, action: Format): void {
  if (!view || view.isDestroyed) return
  const commands: Record<Format, Command> = {
    bold: toggleMark(schema.marks.strong), italic: toggleMark(schema.marks.em), underline: toggleMark(schema.marks.underline),
    paragraph: setBlockType(schema.nodes.paragraph), heading: setBlockType(schema.nodes.heading, { level: 2 }),
    list: wrapInList(schema.nodes.bullet_list), numbered: wrapInList(schema.nodes.ordered_list), undo, redo,
  }
  commands[action](view.state, view.dispatch, view); view.focus()
}
export function setLink(view: EditorView | null, href: string): void {
  if (!view || view.isDestroyed) return
  if (href && !/^(https?:|mailto:)/i.test(href)) throw new Error('链接需以 https://、http:// 或 mailto: 开头')
  const { from, to } = view.state.selection
  if (from === to) throw new Error('请先选中需要添加链接的文字')
  const tr = view.state.tr.removeMark(from, to, schema.marks.link)
  if (href) tr.addMark(from, to, schema.marks.link.create({ href }))
  view.dispatch(tr); view.focus()
}
export function Editor({ content, onChange, onFocus, readOnly, autoFocus }: {
  content: RichNode; onChange: (content: RichNode) => void; onFocus: (view: EditorView) => void; readOnly: boolean; autoFocus: boolean
}) {
  const host = useRef<HTMLDivElement>(null), editor = useRef<EditorView | null>(null)
  const [menu, setMenu] = useState<MenuAnchor | null>(null)
  const callbacks = useRef({ onChange, onFocus, readOnly }); callbacks.current = { onChange, onFocus, readOnly }
  useLayoutEffect(() => {
    const view = new EditorView(host.current!, {
      state: EditorState.create({ schema, doc: schema.nodeFromJSON(content), plugins: [history(),
        columnResizing({ cellMinWidth: 40, defaultCellMinWidth: CELL_WIDTH }), keymap({
        'Mod-b': toggleMark(schema.marks.strong), 'Mod-i': toggleMark(schema.marks.em), 'Mod-u': toggleMark(schema.marks.underline),
        'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo,
        Enter: chainCommands(splitListItem(schema.nodes.list_item), baseKeymap.Enter),
        'Shift-Enter': (state, dispatch) => {
          if (!isInTable(state)) return false
          dispatch?.(state.tr.replaceSelectionWith(schema.nodes.hard_break.create()).scrollIntoView())
          return true
        },
        'Mod-Enter': exitTable,
        Tab: chainCommands(nextCell, sinkListItem(schema.nodes.list_item)),
        'Shift-Tab': chainCommands(goToNextCell(-1), liftListItem(schema.nodes.list_item)),
        Delete: deleteCellSelection, Backspace: deleteCellSelection,
      }), keymap(baseKeymap), tableEditing()] }),
      clipboardTextSerializer: clipboardText,
      attributes: { role: 'textbox', 'aria-label': '笔记正文', 'aria-multiline': 'true', spellcheck: 'false' },
      editable: () => !callbacks.current.readOnly,
      dispatchTransaction(transaction) {
        if (callbacks.current.readOnly && transaction.docChanged) return
        const content = transaction.docChanged ? transaction.doc.toJSON() : null
        if (content && !view.composing && !hasContent(content) && hasContent(view.state.doc.toJSON())) closeHistory(transaction)
        // Table plugins can append column repairs. Persist the final document.
        const next = view.state.apply(transaction)
        const changed = next.doc !== view.state.doc
        view.updateState(next)
        if (changed) callbacks.current.onChange(content && next.doc === transaction.doc ? content : next.doc.toJSON())
      },
      handleDOMEvents: {
        focus: () => { callbacks.current.onFocus(view); return false },
        contextmenu: (view, event) => {
          const cell = (event.target as HTMLElement).closest<HTMLElement>('td,th')
          if (!view.editable || !cell) return false
          event.preventDefault()
          if (!cell.classList.contains('selectedCell') || !(view.state.selection instanceof CellSelection)) {
            const pos = view.posAtDOM(cell, 0)
            view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(pos))))
          }
          setMenu(menuAnchor(cell, event.clientX, event.clientY))
          return true
        },
        keydown: (view, event) => {
          if (!view.editable || !isInTable(view.state) || !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return false
          const cell = view.domAtPos(view.state.selection.from).node
          const trigger = (cell instanceof Element ? cell : cell.parentElement)?.closest<HTMLElement>('td,th')
          if (!trigger) return false
          event.preventDefault()
          setMenu(menuAnchor(trigger))
          return true
        },
        click: (_view, event) => {
          const anchor = (event.target as HTMLElement).closest('a')
          if (anchor && !(event.ctrlKey || event.metaKey)) { event.preventDefault(); return true }
          return false
        },
      },
    })
    editor.current = view
    if (autoFocus) view.focus()
    return () => { editor.current = null; view.destroy() }
  }, [])
  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    view.setProps({ editable: () => !readOnly })
    // Local transactions already have their state and history. Only replace on
    // an external revision (remote sync, history restore), never an old save ack.
    if (!view.composing && !same(view.state.doc.toJSON(), content)) {
      view.updateState(EditorState.create({ schema, doc: schema.nodeFromJSON(content), plugins: view.state.plugins }))
    }
  }, [content, readOnly])
  return <>
    <div ref={host} className="editor-host" />
    {menu && editor.current && <TableMenu view={editor.current} target={menu} dismiss={() => setMenu(null)} />}
  </>
}
