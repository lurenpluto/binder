import { useLayoutEffect, useRef, useState } from 'react'
import { EditorState, Selection, type Command } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { baseKeymap, chainCommands, setBlockType, toggleMark } from 'prosemirror-commands'
import { closeHistory, history, redo, redoDepth, undo } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list'
import { schema } from './schema.ts'
import { CellSelection, columnResizing, deleteCellSelection, goToNextCell, isInTable, tableEditing } from 'prosemirror-tables'
import { CELL_WIDTH, clipboardText, exitTable, nextCell } from './tables.ts'
import { TableMenu } from './TableMenu.tsx'
import { TableConversion } from './TableConversion.tsx'
import { TableData } from './TableData.tsx'
import { menuAnchor, type MenuAnchor } from '../ui/ContextMenu.tsx'
import { hasContent, type RichNode } from '../domain/model.ts'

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
// Keep the selection and edit history without retaining table interaction
// state. After remount, new typing must start its own undo group.
export function retainHistory(state: EditorState): EditorState {
  const saved = state.reconfigure({ plugins: [history()] })
  return saved.apply(closeHistory(saved.tr))
}

export function Editor({ content, onChange, onFocus, readOnly, autoFocus, restored, onDispose }: {
  content: RichNode; onChange: (content: RichNode, replay?: 'undo' | 'redo') => void; onFocus: (view: EditorView) => void; readOnly: boolean; autoFocus: boolean
  restored?: EditorState; onDispose: (state: EditorState) => void
}) {
  const host = useRef<HTMLDivElement>(null), editor = useRef<EditorView | null>(null)
  const [menu, setMenu] = useState<MenuAnchor | null>(null)
  const [converting, setConverting] = useState(false)
  const [inspecting, setInspecting] = useState(false)
  const callbacks = useRef({ onChange, onFocus, readOnly }); callbacks.current = { onChange, onFocus, readOnly }
  useLayoutEffect(() => {
    const edits = history()
    const plugins = [
      edits, columnResizing({ cellMinWidth: 40, defaultCellMinWidth: CELL_WIDTH }),
      keymap({
        'Mod-b': toggleMark(schema.marks.strong), 'Mod-i': toggleMark(schema.marks.em), 'Mod-u': toggleMark(schema.marks.underline),
        // Consume Shift+Z even with an empty redo stack. Otherwise the
        // keymap retries the unshifted binding and undoes the new typing.
        'Mod-z': undo, 'Mod-Shift-z': chainCommands(redo, () => true), 'Mod-y': redo,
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
      }), keymap(baseKeymap), tableEditing(),
    ]
    const doc = schema.nodeFromJSON(content)
    const state = restored?.doc.eq(doc) ? restored.reconfigure({ plugins }) : EditorState.create({ schema, doc, plugins })
    let beforeClear: EditorState | undefined
    let deleting = false
    const view = new EditorView(host.current!, {
      state,
      clipboardTextSerializer: clipboardText,
      attributes: { role: 'textbox', 'aria-label': '笔记正文', 'aria-multiline': 'true', spellcheck: 'false' },
      editable: () => !callbacks.current.readOnly,
      dispatchTransaction(transaction) {
        if (callbacks.current.readOnly && transaction.docChanged) return
        const previous = view.state
        const replay = transaction.getMeta(edits)
        const content = transaction.docChanged ? transaction.doc.toJSON() : null
        if (content && !view.composing && !replay) {
          // Rapid typing followed by Backspace should undo the removals
          // together, separately from the original typing.
          const shrinking = transaction.doc.content.size < previous.doc.content.size
          if (shrinking !== deleting || (!hasContent(content) && hasContent(previous.doc.toJSON()))) closeHistory(transaction)
          deleting = shrinking
        }
        // Table plugins can append column repairs. Persist the final document.
        const next = previous.apply(transaction)
        view.updateState(next)
        if (next.doc !== previous.doc) {
          const value = content && next.doc === transaction.doc ? content : next.doc.toJSON()
          if (hasContent(value)) beforeClear = undefined
          else if (hasContent(previous.doc.toJSON())) beforeClear = previous
          const action = replay ? (redoDepth(next) > redoDepth(previous) ? 'undo' : 'redo') : undefined
          callbacks.current.onChange(value, action)
        }
      },
      handleDOMEvents: {
        focus: () => { callbacks.current.onFocus(view); return false },
        mousedown: (view, event) => {
          // Reopening the menu on a range must not become a triple click
          // or move the browser caret into just one of the selected cells.
          if (view.editable && event.button === 2 && (event.target as Element).closest('td,th')) {
            event.preventDefault()
            return true
          }
          return false
        },
        contextmenu: (view, event) => {
          const cell = (event.target as HTMLElement).closest<HTMLElement>('td,th')
          if (!view.editable || !cell) return false
          event.preventDefault()
          const { selection } = view.state
          const inside = selection instanceof CellSelection ? cell.classList.contains('selectedCell')
            : cell.contains(view.domAtPos(selection.from).node) && cell.contains(view.domAtPos(selection.to).node)
          if (!inside) {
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
    return () => {
      onDispose(beforeClear ?? view.state)
      editor.current = null
      view.destroy()
    }
  }, [])
  useLayoutEffect(() => {
    const view = editor.current
    if (!view) return
    view.setProps({ editable: () => !readOnly })
    // Local transactions already have their state and history. Only replace on
    // an external revision (remote sync, history restore), never an old save ack.
    if (!view.composing) {
      // Older tables omit optional cell styles. Compare normalized nodes
      // so a save acknowledgement doesn't reset the cursor or undo stack.
      const doc = schema.nodeFromJSON(content)
      if (!view.state.doc.eq(doc)) view.updateState(EditorState.create({ schema, doc, plugins: view.state.plugins }))
    }
  }, [content, readOnly])
  return <>
    <div ref={host} className="editor-host" />
    {menu && editor.current && <TableMenu view={editor.current} target={menu} dismiss={() => setMenu(null)}
      inspect={() => setInspecting(true)} convert={() => setConverting(true)} />}
    {converting && editor.current && <TableConversion view={editor.current} dismiss={() => setConverting(false)} />}
    {inspecting && editor.current && <TableData view={editor.current} dismiss={() => setInspecting(false)} />}
  </>
}
