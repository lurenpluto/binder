import { useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react'
import type { EditorView } from 'prosemirror-view'
import type { EditorState } from 'prosemirror-state'
import { Editor, retainHistory } from '../editor/Editor.tsx'
import { visibleBlock, type Block, type Page, type Placement } from '../domain/model.ts'
import type { Controller } from '../app/controller.ts'
import { Icon } from './Icon.tsx'

function Picture({ block, controller }: { block: Extract<Block, { kind: 'image' }>; controller: Controller }) {
  const [url, setUrl] = useState(''), [error, setError] = useState(''), [retry, setRetry] = useState(0)
  useEffect(() => {
    let disposed = false, objectUrl = ''
    setError('')
    void controller.image(block.assetId).then(blob => {
      if (!disposed) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl) }
    }).catch(error => { if (!disposed) setError(error.message) })
    return () => { disposed = true; if (objectUrl) URL.revokeObjectURL(objectUrl) }
  }, [block.assetId, controller, retry])
  if (error) return <div className="image-error"><Icon name="image" /><p>{error}</p><button onClick={() => setRetry(retry + 1)}>重试图片</button></div>
  return url ? <img src={url} alt={block.alt} draggable={false} onError={() => setError('图片无法解码，请重试或检查备份来源')} /> : <div className="image-error">正在读取图片…</div>
}
function ContentBlock({ block, pageId, controller, readOnly, active, onSelect, onEditor, autoFocus, onMeasure, onDelete, sessions }: {
  sessions: WeakMap<Block, EditorState>
  onDelete: (block: Block) => void
  block: Block; pageId: string; controller: Controller; readOnly: boolean; active: boolean; onSelect: () => void; onEditor: (view: EditorView) => void; autoFocus: boolean
  onMeasure: (id: string, height: number | null) => void
}) {
  const [draft, setDraft] = useState<Placement | null>(null)
  const gesture = useRef<{ x: number; y: number; placement: Placement; resize: boolean } | null>(null)
  const element = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    // Rendered height is device-local layout, not a document edit. Observing it
    // also keeps read-only canvases and insertion positions clear of long text.
    const measure = () => onMeasure(block.id, Math.ceil(element.current!.getBoundingClientRect().height))
    const observer = new ResizeObserver(measure)
    measure()
    observer.observe(element.current!)
    return () => { observer.disconnect(); onMeasure(block.id, null) }
  }, [block.id, onMeasure])
  function start(event: ReactPointerEvent<HTMLButtonElement>, resize: boolean) {
    if (readOnly || event.button !== 0) return
    event.preventDefault(); onSelect()
    const placement = { x: block.x, y: block.y, width: block.width, height: block.height }
    gesture.current = { x: event.clientX, y: event.clientY, placement, resize }
    setDraft(placement); event.currentTarget.setPointerCapture(event.pointerId)
  }
  function drag(event: ReactPointerEvent<HTMLButtonElement>) {
    const start = gesture.current
    if (!start) return
    const dx = event.clientX - start.x, dy = event.clientY - start.y
    setDraft(start.resize ? { ...start.placement, width: Math.max(120, start.placement.width + dx), height: block.kind === 'text' ? start.placement.height : Math.max(60, start.placement.height + dy) }
      : { ...start.placement, x: Math.max(0, start.placement.x + dx), y: Math.max(140, start.placement.y + dy) })
  }
  function end(event: ReactPointerEvent<HTMLButtonElement>) {
    if (!gesture.current) return
    if (draft) {
      const patch = gesture.current.resize
        ? block.kind === 'text' ? { width: draft.width } : { width: draft.width, height: draft.height }
        : { x: draft.x, y: draft.y }
      if (Object.entries(patch).some(([key, value]) => block[key as keyof Placement] !== value)) controller.patchBlock(pageId, block.id, patch)
    }
    gesture.current = null; setDraft(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }
  function keyboard(event: React.KeyboardEvent, resize: boolean) {
    if (readOnly || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
    event.preventDefault()
    if (resize && block.kind === 'text' && ['ArrowUp', 'ArrowDown'].includes(event.key)) return
    const delta = event.shiftKey ? 1 : 10
    const dx = event.key === 'ArrowRight' ? delta : event.key === 'ArrowLeft' ? -delta : 0
    const dy = event.key === 'ArrowDown' ? delta : event.key === 'ArrowUp' ? -delta : 0
    controller.patchBlock(pageId, block.id, resize
      ? block.kind === 'text' ? { width: Math.max(120, block.width + dx) } : { width: Math.max(120, block.width + dx), height: Math.max(60, block.height + dy) }
      : { x: Math.max(0, block.x + dx), y: Math.max(140, block.y + dy) })
  }
  const placement = draft ?? block
  const restored = controller.deletionTarget('redo')
  return <article ref={element} className={`content-block ${block.kind} ${active ? 'active' : ''} ${draft ? 'dragging' : ''}`} data-block-id={block.id}
    style={{ left: placement.x, top: placement.y, width: placement.width }} onPointerDown={onSelect}
    onBlur={event => {
      if (readOnly || block.kind !== 'text' || event.currentTarget.contains(event.relatedTarget)) return
      // Let pending composition / DOM changes reach ProseMirror before disposal.
      const article = event.currentTarget
      queueMicrotask(() => {
        if (!article.contains(document.activeElement)) controller.discardEmptyText(pageId, block.id)
      })
    }}>
    {!readOnly && <div className="block-handle">
      <button aria-label="移动内容块" title="拖动移动，也可使用方向键微调" onPointerDown={event => start(event, false)} onPointerMove={drag} onPointerUp={end} onPointerCancel={() => { gesture.current = null; setDraft(null) }} onKeyDown={event => keyboard(event, false)}><Icon name="move" size={14} /><span>{block.kind === 'text' ? '文字' : '图片'}</span></button>
      {visibleBlock(block)
        ? <button aria-label="删除内容块" className="delete-block" title={block.kind === 'text' ? '删除文字框…' : '删除图片…'}
          onClick={() => onDelete(block)}><Icon name="trash" size={13} /></button>
        : <button aria-label="关闭空文字框" title="关闭空文字框" onClick={() => controller.discardEmptyText(pageId, block.id)}><Icon name="close" size={14} /></button>}
    </div>}
    {block.kind === 'text' ? <Editor content={block.content} readOnly={readOnly} autoFocus={autoFocus} onFocus={onEditor}
      restored={restored?.id === block.id ? sessions.get(restored) : undefined}
      onDispose={state => {
        const deleted = controller.deletionTarget('undo')
        if (deleted?.id === block.id) sessions.set(deleted, retainHistory(state))
      }}
      onChange={(content, replay) => controller.patchBlock(pageId, block.id, { content }, replay)} />
      : <div className="picture" style={{ height: placement.height }}><Picture block={block} controller={controller} /></div>}
    {!readOnly && <button className="resize-handle" aria-label={block.kind === 'text' ? '调整文字框宽度' : '调整内容块大小'} title={block.kind === 'text' ? '左右拖动调整宽度，也可使用左右方向键；高度随内容变化' : '拖动调整大小，也可使用方向键'} onPointerDown={event => start(event, true)} onPointerMove={drag} onPointerUp={end} onPointerCancel={() => { gesture.current = null; setDraft(null) }} onKeyDown={event => keyboard(event, true)}><Icon name={block.kind === 'text' ? 'resize-width' : 'resize'} size={16} /></button>}
  </article>
}
export function Canvas({ page, controller, readOnly, onEditor, addText, selected, setSelected, blockHeights, onMeasure, onDelete }: {
  onDelete: (block: Block) => void
  page: Page; controller: Controller; readOnly: boolean; onEditor: (view: EditorView | null) => void; addText: (x: number, y: number) => void; selected: string | null; setSelected: (id: string | null) => void
  blockHeights: Record<string, number>; onMeasure: (id: string, height: number | null) => void
}) {
  const viewport = useRef<HTMLDivElement>(null)
  // The deletion entry keeps a stable reference even as saves clone the
  // page. Dropping the entry releases the associated editor history.
  const [sessions] = useState(() => new WeakMap<Block, EditorState>())
  useLayoutEffect(() => {
    const position = controller.getSnapshot().view.positions[page.id]
    viewport.current!.scrollTo(position?.x ?? 0, position?.y ?? 0)
    onEditor(null)
    return () => {
      onEditor(null)
      const empty = controller.getSnapshot().emptyText
      if (empty) controller.discardEmptyText(page.id, empty.block.id)
    }
  }, [page.id])
  const empty = controller.getSnapshot().emptyText
  const blocks = page.blocks.slice()
  if (empty?.pageId === page.id && !blocks.some(block => block.id === empty.block.id)) blocks.splice(empty.index, 0, empty.block)
  const displayed = blocks.filter(block => block.id === empty?.block.id || visibleBlock(block))
  function select(id: string | null) {
    if (empty && id !== empty.block.id) controller.discardEmptyText(page.id, empty.block.id)
    setSelected(id)
  }
  const width = Math.max(1040, ...displayed.map(block => block.x + block.width + 160))
  const height = Math.max(1100, ...displayed.map(block => block.y + (blockHeights[block.id] ?? block.height) + 400))
  return <div className="canvas-viewport" ref={viewport} data-testid="canvas-viewport" onScroll={event => controller.position(page.id, event.currentTarget.scrollLeft, event.currentTarget.scrollTop)}>
    <div className="canvas" style={{ width, minHeight: height }} data-testid="canvas" onDoubleClick={event => {
      if (readOnly || event.target !== event.currentTarget) return
      const bounds = event.currentTarget.getBoundingClientRect(); addText(Math.max(0, event.clientX - bounds.left), Math.max(140, event.clientY - bounds.top))
    }} onPointerDown={event => { if (event.target === event.currentTarget) { setSelected(null); onEditor(null) } }}>
      <div className="page-heading">
        <input aria-label="页面标题" placeholder="无标题页面" value={page.title} readOnly={readOnly} maxLength={10000} onChange={event => controller.dispatch({ kind: 'rename', type: 'page', id: page.id, title: event.target.value })} />
        <div className="page-date">{new Date(page.createdAt).toLocaleDateString('zh-CN', { year: 'numeric', month: 'long', day: 'numeric', weekday: 'long' })}<span>·</span>{new Date(page.createdAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })}</div>
      </div>
      {!displayed.length && <div className="blank-page"><span className="blank-symbol"><Icon name="text" size={28} /></span><h2>从一个想法开始</h2><p>双击空白处写下文字，也可以粘贴图片或表格。</p><button disabled={readOnly} onClick={() => addText(56, 180)}><Icon name="plus" size={16} />开始记录</button><span className="blank-note">自由摆放，让笔记按你的方式展开</span></div>}
      {displayed.map(block => <ContentBlock key={`${page.id}:${block.id}`} block={block} pageId={page.id} controller={controller} readOnly={readOnly} active={selected === block.id} onDelete={onDelete}
        sessions={sessions} onSelect={() => select(block.id)} onEditor={view => { select(block.id); onEditor(view) }} autoFocus={selected === block.id || block.id === empty?.block.id} onMeasure={onMeasure} />)}
    </div>
  </div>
}
