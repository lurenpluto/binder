import { useLayoutEffect, useRef } from 'react'
import { EditorState, type Command } from 'prosemirror-state'
import { EditorView } from 'prosemirror-view'
import { baseKeymap, chainCommands, setBlockType, toggleMark } from 'prosemirror-commands'
import { closeHistory, history, redo, undo } from 'prosemirror-history'
import { keymap } from 'prosemirror-keymap'
import { liftListItem, sinkListItem, splitListItem, wrapInList } from 'prosemirror-schema-list'
import { schema } from './schema.ts'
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
  const callbacks = useRef({ onChange, onFocus, readOnly }); callbacks.current = { onChange, onFocus, readOnly }
  useLayoutEffect(() => {
    const view = new EditorView(host.current!, {
      state: EditorState.create({ schema, doc: schema.nodeFromJSON(content), plugins: [history(), keymap({
        'Mod-b': toggleMark(schema.marks.strong), 'Mod-i': toggleMark(schema.marks.em), 'Mod-u': toggleMark(schema.marks.underline),
        'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo,
        Enter: chainCommands(splitListItem(schema.nodes.list_item), baseKeymap.Enter),
        Tab: sinkListItem(schema.nodes.list_item), 'Shift-Tab': liftListItem(schema.nodes.list_item),
      }), keymap(baseKeymap)] }),
      attributes: { role: 'textbox', 'aria-label': '笔记正文', 'aria-multiline': 'true', spellcheck: 'false' },
      editable: () => !callbacks.current.readOnly,
      dispatchTransaction(transaction) {
        // Clearing the editor must be undoable separately from recent typing.
        const content = transaction.docChanged ? transaction.doc.toJSON() as RichNode : undefined
        if (content && !view.composing && !hasContent(content) && hasContent(view.state.doc.toJSON())) closeHistory(transaction)
        view.updateState(view.state.apply(transaction))
        if (content) callbacks.current.onChange(content)
      },
      handleDOMEvents: {
        focus: () => { callbacks.current.onFocus(view); return false },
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
  return <div ref={host} className="editor-host" />
}
