import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { EditorView } from 'prosemirror-view'
import type { Node as PMNode } from 'prosemirror-model'
import { Controller, message, selection } from '../app/controller.ts'
import { textBlock } from '../domain/commands.ts'
import { ordered, pageText, plainText, titleOf, uid, visibleBlock, type Block, type Section } from '../domain/model.ts'
import { format, setLink, type Format } from '../editor/Editor.tsx'
import { clipboardTable, createTable, insertTable, pasteTable } from '../editor/tables.ts'
import { TablePicker } from './TablePicker.tsx'
import { Canvas } from './Canvas.tsx'
import { Icon } from './Icon.tsx'
import { PageList } from './PageList.tsx'
import { ContextMenu, menuAnchor, type MenuAnchor } from './ContextMenu.tsx'
import { HomeStationShare } from './HomeStationShare.tsx'
import { PublicationHistory } from './Publications.tsx'

type Dialog = 'new-notebook' | 'new-section' | 'rename-section' | 'rename-page' | 'history' | 'trash' | 'organize' | 'move-page' | 'link' | 'storage' | 'share' | null
function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const dialog = ref.current!
    dialog.showModal()
    dialog.querySelector<HTMLElement>('[data-initial-focus]')?.focus()
    const input = dialog.querySelector<HTMLInputElement>('form .field input')
    input?.focus()
    input?.select()
    return () => dialog.close()
  }, [])
  return <dialog ref={ref} aria-label={title} onCancel={close} onClick={event => { if (event.target === event.currentTarget) close() }}>
    <div className="modal-heading"><h2>{title}</h2><button className="icon-button" aria-label="关闭对话框" onClick={close}><Icon name="close" /></button></div>{children}
  </dialog>
}
function blockName(block: Block) { return block.kind === 'text' ? '文字框' : '图片' }
function DeleteBlockDialog({ block, cancel, confirm }: { block: Block; cancel: () => void; confirm: () => void }) {
  const name = blockName(block)
  const preview = block.kind === 'image' ? block.alt || '未命名图片' : plainText(block.content).trim().replace(/\s+/g, ' ') ||
    (block.content.content?.some(node => node.type === 'table') ? '空表格' : '分隔线')
  return <Modal title={`删除${name}？`} close={cancel}>
    <p className="block-preview">{preview.slice(0, 100)}{preview.length > 100 && '…'}</p>
    <p className="muted">{block.kind === 'text' ? '将删除整个文字框及其中的内容。' : '将从当前页面删除这张图片。'}可按 Ctrl / Cmd + Z 撤销。</p>
    <div className="modal-actions">
      <button data-initial-focus onClick={cancel}>取消</button>
      <button className="confirm-delete" onClick={confirm}>删除{name}</button>
    </div>
  </Modal>
}
function download(blob: Blob) {
  const url = URL.createObjectURL(blob), anchor = document.createElement('a')
  anchor.href = url; anchor.download = `Binder-${new Date().toISOString().slice(0, 10)}.binder.json`; anchor.click()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
export function App({ controller }: { controller: Controller }) {
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  const { library, readOnly, record } = snapshot
  const { notebook, section, sections, page, pages } = selection(snapshot)
  const [search, setSearch] = useState(''), [dialog, setDialog] = useState<Dialog>(null), [value, setValue] = useState('')
  const [notice, setNotice] = useState(''), [busy, setBusy] = useState(false), [selected, setSelected] = useState<string | null>(null)
  const [editor, setEditor] = useState<EditorView | null>(null), [destination, setDestination] = useState('')
  const [deleting, setDeleting] = useState<{ pageId: string; block: Block } | null>(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [sectionMenu, setSectionMenu] = useState<(MenuAnchor & { id: string }) | null>(null)
  const menuSection = sectionMenu && sections.find(item => item.id === sectionMenu.id)
  const [sharingPage, setSharingPage] = useState<string | null>(null)
  const [mobilePages, setMobilePages] = useState(false), [online, setOnline] = useState(navigator.onLine)
  const file = useRef<HTMLInputElement>(null), backupFile = useRef<HTMLInputElement>(null)
  const [blockHeights, setBlockHeights] = useState<Record<string, number>>({})
  const measureBlock = useCallback((id: string, height: number | null) => {
    setBlockHeights(current => {
      if (current[id] === (height ?? undefined)) return current
      const next = { ...current }
      if (height === null) delete next[id]
      else next[id] = height
      return next
    })
  }, [])
  function run(action: () => void | Promise<void>) {
    setNotice('')
    try { const result = action(); if (result instanceof Promise) { setBusy(true); void result.catch(error => setNotice(message(error))).finally(() => setBusy(false)) } }
    catch (error) { setNotice(message(error)) }
  }
  function open(next: Dialog, text = '') { setNotice(''); setValue(text); setDialog(next); setDestination(section?.id ?? '') }
  useEffect(() => {
    const status = () => { setOnline(navigator.onLine); if (navigator.onLine) void controller.sync() }
    const before = (event: BeforeUnloadEvent) => { if (controller.getSnapshot().saving || controller.getSnapshot().error) { event.preventDefault(); event.returnValue = '' } }
    const focus = () => void controller.checkForUpdates()
    const visibility = () => { if (!document.hidden) focus() }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('online', status); window.addEventListener('offline', status); window.addEventListener('beforeunload', before); window.addEventListener('focus', focus)
    return () => { document.removeEventListener('visibilitychange', visibility); window.removeEventListener('online', status); window.removeEventListener('offline', status); window.removeEventListener('beforeunload', before); window.removeEventListener('focus', focus) }
  }, [controller])
  useEffect(() => { setEditor(null); setSelected(null); document.title = page ? `${titleOf(page)} · Binder` : 'Binder · 笔记' }, [page?.id])
  function choose(id: string) { controller.select(id); setMobilePages(false) }
  function renamePage(id: string) {
    const item = library.pages.find(page => page.id === id)
    if (item) { setRenaming(id); open('rename-page', item.title) }
  }
  function closeSectionMenu(restoreFocus = false) {
    if (restoreFocus && sectionMenu?.trigger.isConnected) sectionMenu.trigger.focus()
    setSectionMenu(null)
  }
  function renameSection(item: Section) {
    if (disabled) return
    closeSectionMenu(true)
    setRenaming(item.id)
    open('rename-section', item.title)
  }
  function sharePage(id: string) { setSharingPage(id); open('share') }
  function removePage(id: string) {
    run(() => { controller.dispatch({ kind: 'delete', type: 'page', id }); setNotice('页面已移入回收站，可随时恢复。') })
  }
  function addPage() {
    if (!section) return open('new-section')
    const id = uid(); controller.dispatch({ kind: 'page.add', id, sectionId: section.id }); controller.select(id); setSearch(''); setMobilePages(false)
  }
  function addText(x?: number, y?: number, table?: PMNode) {
    if (!page) return
    const position = controller.getSnapshot().view.positions[page.id]
    const block = textBlock(x ?? (position?.x ?? 0) + 56, y ?? Math.max(180, (position?.y ?? 0) + 180, ...page.blocks.filter(visibleBlock).map(block => block.y + (blockHeights[block.id] ?? block.height + 20) + 60)))
    setSelected(block.id)
    if (table) {
      block.width = Math.max(block.width, Math.min(860, table.firstChild!.childCount * 112 + 26))
      block.content = { type: 'doc', content: [table.toJSON()] }
      controller.dispatch({ kind: 'block.set', pageId: page.id, block })
    } else controller.beginText(page.id, block)
  }
  async function images(files: FileList | File[]) {
    if (!page || readOnly) return
    const pageId = page.id, position = controller.getSnapshot().view.positions[pageId]
    for (const image of Array.from(files)) {
      const blocks = controller.getSnapshot().library.pages.find(item => item.id === pageId)?.blocks.filter(visibleBlock) ?? []
      await controller.addImage(pageId, image, (position?.x ?? 0) + 56, Math.max(180, (position?.y ?? 0) + 180, ...blocks.map(block => block.y + (blockHeights[block.id] ?? block.height + 20) + 60)))
    }
  }
  const query = search.trim().toLocaleLowerCase()
  const shownPages = query ? library.pages.filter(item => `${item.title}\n${pageText(item)}`.toLocaleLowerCase().includes(query)) : pages
  const status = snapshot.error ? '本机保存失败' : snapshot.saving ? '正在保存…' : record.conflict ? '有同步冲突' : !controller.remote ? '已在本机保存' : !online ? '已在本机保存 · 离线' : snapshot.syncError ? '已在本机保存 · 同步失败' : snapshot.sync === 'syncing' ? '正在同步…' : record.sequence > record.syncedSequence || record.pending ? '已在本机保存 · 等待同步' : '已同步'
  const disabled = readOnly || busy || !!deleting
  function replayDeletion(action: 'undo' | 'redo') {
    const target = controller.deletionTarget(action)
    if (!target || disabled || dialog) return
    run(() => {
      setEditor(null)
      setSelected(action === 'undo' ? target.id : null)
      controller.replayDeletion(action)
    })
  }
  useEffect(() => {
    if (disabled || dialog) return
    function handleHistory(event: KeyboardEvent) {
      if (event.defaultPrevented || event.isComposing || event.altKey || !(event.ctrlKey || event.metaKey)) return
      const key = event.key.toLowerCase()
      if (key !== 'z' && key !== 'y') return
      const target = event.target
      if (!(target instanceof HTMLElement) || target.closest('input,textarea,select,dialog,[role="dialog"],[role="menu"]')) return
      if (target !== document.body && !target.closest('.canvas-viewport,.toolbar')) return
      const action = event.shiftKey || key === 'y' ? 'redo' : 'undo'
      if (!controller.deletionTarget(action)) return
      event.preventDefault()
      event.stopPropagation()
      replayDeletion(action)
    }
    document.addEventListener('keydown', handleHistory, true)
    return () => document.removeEventListener('keydown', handleHistory, true)
  })
  useEffect(() => {
    if (!page || disabled || dialog) return
    // An unfocused canvas receives paste on the document body. Check for
    // tabular data before the image handler picks up a spreadsheet preview.
    function paste(event: ClipboardEvent) {
      const target = event.target
      if (!(target instanceof HTMLElement) || !event.clipboardData || event.defaultPrevented) return
      const view = editor && !editor.isDestroyed && editor.dom.contains(target) ? editor : null
      if (view?.state.selection.$from.parent.type.spec.code) return
      if (!view && target !== document.body && !target.matches('.canvas,.canvas-viewport,.blank-page')) return
      try {
        const table = clipboardTable(event.clipboardData)
        if (!table) return
        event.preventDefault()
        event.stopPropagation()
        setNotice('')
        if (view) pasteTable(view, table, event)
        else addText(undefined, undefined, table)
      } catch (error) {
        event.preventDefault()
        event.stopPropagation()
        setNotice(message(error))
      }
    }
    document.addEventListener('paste', paste, true)
    return () => document.removeEventListener('paste', paste, true)
  })
  const movePageOptions = library.sections.map(item => <option key={item.id} value={item.id}>{library.notebooks.find(n => n.id === item.notebookId)?.title} / {item.title}</option>)
  const toolbar: { action: Format; label: string; child: ReactNode }[] = [
    { action: 'paragraph', label: '正文样式', child: <span>Aa</span> }, { action: 'heading', label: '标题样式', child: <strong>H₂</strong> },
    { action: 'bold', label: '加粗', child: <b>B</b> }, { action: 'italic', label: '斜体', child: <i>I</i> }, { action: 'underline', label: '下划线', child: <u>U</u> },
    { action: 'list', label: '项目列表', child: <Icon name="list" /> }, { action: 'numbered', label: '编号列表', child: <span>1.</span> },
    { action: 'undo', label: '撤销文字编辑', child: <Icon name="undo" /> }, { action: 'redo', label: '重做文字编辑', child: <Icon name="redo" /> },
  ]
  return <div className="app-shell" onPasteCapture={event => {
    const files = Array.from(event.clipboardData.files).filter(file => file.type.startsWith('image/'))
    if (files.length && page && !disabled && !dialog) { event.preventDefault(); run(() => images(files)) }
  }}>
    <header className="app-header">
      <a className="brand" href="#" onClick={event => event.preventDefault()} aria-label="Binder 首页"><img src="/icon.svg" alt="" /><span>Binder</span></a>
      <div className="header-divider" />
      <div className="notebook-picker"><Icon name="book" /><select aria-label="选择笔记本" value={notebook?.id ?? ''} onChange={event => { controller.select(undefined, undefined, event.target.value); setSearch('') }}>
        {!notebook && <option value="">选择笔记本</option>}{ordered(library.notebooks).map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
      </select><Icon name="chevron" size={14} /></div>
      <button className="icon-button new-notebook" aria-label="新建笔记本" title="新建笔记本" disabled={disabled} onClick={() => open('new-notebook')}><Icon name="plus" size={17} /></button>
      <div className="header-spacer" />
      <label className="search"><Icon name="search" size={17} /><input placeholder="搜索笔记" aria-label="搜索笔记" value={search} onChange={event => { setSearch(event.target.value); setMobilePages(true) }} />{search && <button aria-label="清除搜索" onClick={() => setSearch('')}><Icon name="close" size={14} /></button>}</label>
      <button className={`save-status ${snapshot.error || record.conflict ? 'attention' : ''}`} onClick={() => open('storage')} title={`${status} · ${controller.label}`}><span className="status-dot" /><span role="status" data-testid="save-status">{status}</span></button>
      <details className="app-menu"><summary aria-label="更多操作"><Icon name="more" /></summary><div className="menu-popover" onClick={event => (event.currentTarget.parentElement as HTMLDetailsElement).removeAttribute('open')}>
        <button onClick={() => open('organize')}><Icon name="book" />整理笔记本与分区</button>
        <button onClick={() => open('trash')}><Icon name="trash" />回收站 <span>{library.trash.length}</span></button>
        <hr /><button disabled={busy} onClick={() => run(async () => download(await controller.backup()))}><Icon name="download" />导出完整备份</button>
        <button disabled={disabled} onClick={() => backupFile.current?.click()}><Icon name="upload" />导入备份</button>
        <button onClick={() => open('storage')}><Icon name="cloud" />保存与同步</button>
      </div></details>
    </header>
    <nav className="section-bar" aria-label="分区">
      <div className="section-tabs">{sections.map((item, index) => <button className={`section-tab ${section?.id === item.id ? 'current' : ''}`} key={item.id}
        style={{ '--section-color': ['#8c75bd', '#78a49b', '#c5a273', '#a384a3'][index % 4] } as React.CSSProperties}
        aria-current={section?.id === item.id ? 'page' : undefined} aria-haspopup="menu" aria-expanded={menuSection?.id === item.id} title={item.title}
        onClick={() => { if (section?.id !== item.id) controller.select(undefined, item.id); setSearch('') }}
        onDoubleClick={() => renameSection(item)}
        onContextMenu={event => {
          event.preventDefault()
          setSectionMenu({ ...menuAnchor(event.currentTarget, event.clientX, event.clientY), id: item.id })
        }}
        onKeyDown={event => {
          if (event.nativeEvent.isComposing || event.altKey || event.metaKey || event.ctrlKey) return
          if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
            event.preventDefault()
            setSectionMenu({ ...menuAnchor(event.currentTarget), id: item.id })
          } else if (!event.shiftKey && event.key === 'F2') {
            event.preventDefault()
            renameSection(item)
          }
        }}><span />{item.title}</button>)}
        <button className="add-section" disabled={disabled || !notebook} onClick={() => open('new-section')}><Icon name="plus" size={16} /><span>新分区</span></button></div>
      <span className="edition">{controller.remote ? 'BUCKYOS' : '仅本机'}</span>
    </nav>
    {sectionMenu && menuSection && <ContextMenu label="分区操作" target={sectionMenu} close={closeSectionMenu}>
      <button role="menuitem" tabIndex={-1} disabled={disabled} onClick={() => renameSection(menuSection)}>重命名<span aria-hidden="true">F2</span></button>
      <button role="menuitem" tabIndex={-1} onClick={() => { closeSectionMenu(true); open('organize') }}>整理笔记本与分区</button>
    </ContextMenu>}
    {readOnly && <div className="banner">此笔记库正在另一个窗口编辑，当前为只读。关闭该窗口后刷新即可编辑。<button onClick={() => location.reload()}>刷新</button></div>}
    {snapshot.error && <div className="banner error" role="alert">尚未保存：{snapshot.error}。请保留当前窗口，重试或导出备份。<button onClick={() => run(() => controller.flush())}>重试保存</button><button onClick={() => run(async () => download(await controller.backup()))}>导出备份</button></div>}
    {record.conflict && <div className="banner" role="alert">另一台设备修改了同一内容，两份笔记都已保留。<button disabled={disabled} onClick={() => run(() => controller.keepBoth())}>保留远端与本机副本</button></div>}
    {notice && <div className="banner error" role="alert">{notice}<button aria-label="关闭提示" onClick={() => setNotice('')}><Icon name="close" size={15} /></button></div>}
    <div className="workspace">
      <main className="note-main">
        <div className="toolbar" aria-label="编辑工具">
          <button disabled={disabled || !page} onClick={() => addText()}><Icon name="text" /><span>文字框</span></button>
          <button disabled={disabled || !page} onClick={() => file.current?.click()}><Icon name="image" /><span>图片</span></button>
          <TablePicker key={page?.id} editor={editor} disabled={disabled || !page} onLeave={() => {
            const draft = snapshot.emptyText
            if (draft) controller.discardEmptyText(draft.pageId, draft.block.id)
          }} insert={(view, rows, cols) => run(() => {
            const table = createTable(rows, cols)
            if (view) insertTable(view, table)
            else addText(undefined, undefined, table)
          })} />
          <span className="tool-divider" />
          {toolbar.map(({ action, label, child }) => {
            const history = action === 'undo' || action === 'redo' ? action : null
            const target = history && controller.deletionTarget(history)
            const title = target ? (action === 'undo' ? '撤销删除' : '重做删除') + blockName(target) : label
            return <button className="format-button" title={title} aria-label={title} key={action}
              disabled={disabled || (!target && (!editor || editor.isDestroyed))}
              onMouseDown={event => event.preventDefault()} onClick={() => history && target ? replayDeletion(history) : format(editor, action)}>{child}</button>
          })}
          <button className="format-button" title="编辑链接" aria-label="编辑链接" disabled={disabled || !editor || editor.isDestroyed} onMouseDown={event => event.preventDefault()} onClick={() => open('link')}><Icon name="link" /></button>
          <span className="toolbar-space" /><button title="发布到 HomeStation" aria-label="发布到 HomeStation" disabled={disabled || !page} onClick={() => page && sharePage(page.id)}><Icon name="upload" /><span>发布</span></button>
          <button title="页面历史" aria-label="页面历史" disabled={!page} onClick={() => open('history')}><Icon name="history" /></button>
          <button className="mobile-pages-toggle" aria-label="切换页面列表" onClick={() => setMobilePages(!mobilePages)}><Icon name="list" /></button>
        </div>
        {page ? <Canvas key={page.id} page={page} controller={controller} readOnly={readOnly} onEditor={setEditor} addText={addText} selected={selected} setSelected={setSelected} blockHeights={blockHeights} onMeasure={measureBlock}
          onDelete={block => setDeleting({ pageId: page.id, block })} /> : <div className="empty-library"><Icon name="book" size={42} /><h2>{notebook ? '给想法留一页位置' : '建立你的第一本笔记'}</h2><p>{section ? '添加页面，开始自由记录。' : '用分区整理不同主题，让记录慢慢积累。'}</p><button className="primary" disabled={disabled} onClick={() => notebook ? section ? addPage() : open('new-section') : open('new-notebook')}><Icon name="plus" />{notebook ? section ? '添加页面' : '新建分区' : '新建笔记本'}</button></div>}
        <footer className="note-footer"><span>{notebook?.title ?? 'Binder'}{section && <><Icon name="arrow" size={12} />{section.title}</>}</span><span>{page ? `${page.blocks.filter(visibleBlock).length} 个内容块` : ''}<span className="footer-tip">双击空白处添加文字</span></span></footer>
      </main>
      <aside className={`page-rail ${mobilePages ? 'mobile-open' : ''}`} aria-label="页面列表">
        <div className="rail-heading"><h2><span className="rail-title">{query ? '搜索结果' : section?.title ?? '页面'}</span><span className="rail-count">{shownPages.length}</span></h2><button className="icon-button" title="添加页面" aria-label="添加页面" disabled={disabled || !section} onClick={addPage}><Icon name="plus" /></button></div>
        <PageList controller={controller} pages={shownPages} currentId={page?.id} sectionId={section?.id} search={!!query} readOnly={readOnly} busy={busy}
          choose={choose} rename={renamePage} remove={removePage} share={sharePage} run={run} pasted={() => { setSearch(''); setMobilePages(false) }} />
        {page && <div className="page-actions"><button disabled={disabled} onClick={() => open('move-page')}>移动 / 排序</button><button disabled={disabled} onClick={() => removePage(page.id)}><Icon name="trash" size={15} />删除页面</button></div>}
      </aside>
    </div>
    <input ref={file} data-testid="image-input" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" multiple hidden onChange={event => { if (event.target.files) run(() => images(event.target.files!)); event.target.value = '' }} />
    <input ref={backupFile} data-testid="backup-input" type="file" accept=".json,.binder.json" hidden onChange={event => { const file = event.target.files?.[0]; if (file) run(() => controller.import(file)); event.target.value = '' }} />
    {deleting && <DeleteBlockDialog block={deleting.block} cancel={() => setDeleting(null)} confirm={() => {
      setDeleting(null)
      run(() => {
        controller.deleteBlock(deleting.pageId, deleting.block)
        setSelected(null)
        setEditor(null)
      })
    }} />}
    {dialog && <Modal title={({ 'new-notebook': '新建笔记本', 'new-section': '新建分区', 'rename-section': '重命名分区', 'rename-page': '重命名页面', history: '页面历史', trash: '回收站', organize: '整理笔记', 'move-page': '移动与排序', link: '编辑链接', storage: '保存与同步', share: '发布笔记快照' })[dialog]} close={() => setDialog(null)}>
      {dialog === 'share' && sharingPage && <HomeStationShare controller={controller} pageId={sharingPage} />}
      {dialog === 'history' && page && controller.publications && <PublicationHistory key={page.id} pageId={page.id} log={controller.publications} readOnly={readOnly} />}
      {notice && <p className="error-text" role="alert">{notice}</p>}
      {(dialog === 'new-notebook' || dialog === 'new-section' || dialog === 'rename-section' || dialog === 'rename-page' || dialog === 'link') && <form onSubmit={event => {
        event.preventDefault()
        if (disabled) return
        run(() => {
          const title = value.trim()
          if (dialog === 'link') setLink(editor, title)
          else if (dialog === 'rename-page') {
            if (renaming) controller.dispatch({ kind: 'rename', type: 'page', id: renaming, title })
          } else if (!title) throw new Error('请输入名称')
          else if (dialog === 'rename-section') {
            const target = sections.find(item => item.id === renaming)
            if (!target) throw new Error('该分区已移动或删除，请重新选择')
            if (title !== target.title) controller.dispatch({ kind: 'rename', type: 'section', id: target.id, title })
          } else if (dialog === 'new-notebook') {
            const id = uid()
            controller.dispatch({ kind: 'notebook.add', id, title })
            controller.select(undefined, undefined, id)
          } else if (notebook) {
            const id = uid()
            controller.dispatch({ kind: 'section.add', id, notebookId: notebook.id, title })
            controller.select(undefined, id)
          }
          setDialog(null)
        })
      }}>
        <label className="field">{dialog === 'link' ? '链接地址（留空移除链接）' : '名称'}
          <input value={value} onChange={event => setValue(event.target.value)} placeholder={dialog === 'link' ? 'https://' : '例如：工作手记'} maxLength={dialog === 'rename-page' ? 10000 : 200} />
        </label>
        <div className="modal-actions">
          <button type="button" onClick={() => setDialog(null)}>取消</button>
          <button className="primary" type="submit" disabled={disabled || (dialog === 'rename-section' && !value.trim())}>确定</button>
        </div>
      </form>}
      {dialog === 'move-page' && page && <><p className="muted">移动保留页面内容、图片和历史。</p><label className="field">目标分区<select value={destination} onChange={event => setDestination(event.target.value)}>{movePageOptions}</select></label><div className="modal-actions"><button disabled={disabled} onClick={() => run(() => { controller.dispatch({ kind: 'page.move', id: page.id, sectionId: destination, beforeId: ordered(library.pages.filter(p => p.sectionId === destination && p.id !== page.id))[0]?.id }); controller.select(page.id); setDialog(null) })}>移到最前</button><button className="primary" disabled={disabled} onClick={() => run(() => { controller.dispatch({ kind: 'page.move', id: page.id, sectionId: destination }); controller.select(page.id); setDialog(null) })}>移到末尾</button></div></>}
      {dialog === 'history' && page && <><p className="muted">自动记录会合并中间状态。恢复前也会保留当前版本。</p><form className="inline-form" onSubmit={event => { event.preventDefault(); run(() => { controller.dispatch({ kind: 'history.save', pageId: page.id, label: value.trim() || '手动保存的版本' }); setValue('') }) }}><input aria-label="版本名称" placeholder="为当前版本命名" value={value} onChange={event => setValue(event.target.value)} /><button type="submit" disabled={disabled}>保存版本</button></form><div className="recovery-list">{library.history.filter(item => item.pageId === page.id).slice().sort((a, b) => b.savedAt - a.savedAt).map(item => <div className="recovery-row" key={item.id}><div><strong>{item.label || '自动历史'}</strong><time>{new Date(item.savedAt).toLocaleString('zh-CN')}</time><p>{item.page.title || pageText(item.page).slice(0, 120) || '空白页面'}</p></div><button disabled={disabled} onClick={() => run(() => { controller.dispatch({ kind: 'history.restore', id: item.id }); setDialog(null) })}>恢复</button></div>)}{!library.history.some(item => item.pageId === page.id) && <p className="muted">记录变化后，历史版本会出现在这里。</p>}</div></>}
      {dialog === 'trash' && <><p className="muted">删除的笔记保留在这里。原分区不存在时，可选择新的恢复位置。</p><label className="field">页面恢复位置<select value={destination} onChange={event => setDestination(event.target.value)}><option value="">原位置</option>{movePageOptions}</select></label><div className="recovery-list">{library.trash.slice().reverse().map(item => <div className="recovery-row" key={item.id}><div><strong>{item.title || '无标题页面'}</strong><time>{new Date(item.deletedAt).toLocaleString('zh-CN')} · {item.pages.length} 页</time></div><button disabled={disabled} onClick={() => run(() => controller.dispatch({ kind: 'trash.restore', id: item.id, sectionId: item.kind === 'page' && destination ? destination : undefined }))}>恢复</button><button className="icon-button danger" aria-label={`移除回收站条目 ${item.title}`} disabled={disabled} onClick={() => { if (window.confirm('从回收站移除此条目？已有历史版本仍可能保留内容；此操作不会立即清理远端空间。')) run(() => controller.dispatch({ kind: 'trash.purge', id: item.id })) }}><Icon name="trash" size={15} /></button></div>)}{!library.trash.length && <p className="muted">回收站是空的。</p>}</div></>}
      {dialog === 'organize' && <div className="organize-list"><p className="muted">修改名称后自动保存。删除笔记本或分区时，所有页面一起进入回收站。</p>{ordered(library.notebooks).map((item, index, all) => <div className="organize-notebook" key={item.id}><div className="organize-row"><Icon name="book" /><input aria-label={`笔记本名称 ${item.title}`} value={item.title} readOnly={readOnly} onChange={event => controller.dispatch({ kind: 'rename', type: 'notebook', id: item.id, title: event.target.value })} /><button disabled={disabled || !index} onClick={() => controller.dispatch({ kind: 'notebook.move', id: item.id, beforeId: all[index - 1]?.id })}>上移</button><button className="icon-button" aria-label={`删除笔记本 ${item.title}`} disabled={disabled} onClick={() => { if (confirm(`将「${item.title}」及其所有页面移入回收站？`)) controller.dispatch({ kind: 'delete', type: 'notebook', id: item.id }) }}><Icon name="trash" size={15} /></button></div>{ordered(library.sections.filter(s => s.notebookId === item.id)).map((child, index, all) => <div className="organize-row section" key={child.id}><input aria-label={`分区名称 ${child.title}`} value={child.title} readOnly={readOnly} onChange={event => controller.dispatch({ kind: 'rename', type: 'section', id: child.id, title: event.target.value })} /><select aria-label={`移动分区 ${child.title}`} value={child.notebookId} disabled={disabled} onChange={event => controller.dispatch({ kind: 'section.move', id: child.id, notebookId: event.target.value })}>{library.notebooks.map(n => <option key={n.id} value={n.id}>{n.title}</option>)}</select><button disabled={disabled || !index} onClick={() => controller.dispatch({ kind: 'section.move', id: child.id, notebookId: child.notebookId, beforeId: all[index - 1]?.id })}>上移</button><button className="icon-button" aria-label={`删除分区 ${child.title}`} disabled={disabled} onClick={() => { if (confirm(`将「${child.title}」及其页面移入回收站？`)) controller.dispatch({ kind: 'delete', type: 'section', id: child.id }) }}><Icon name="trash" size={15} /></button></div>)}</div>)}</div>}
      {dialog === 'storage' && <div className="storage-info"><div className="storage-status"><Icon name="cloud" size={32} /><strong>{status}</strong><span>{controller.label}</span></div><p>{controller.remote ? '笔记通过 BuckyOS 原生对象保存。本机修改会自动提交；发生冲突时保留双方内容。' : '当前笔记保存在这个浏览器中，未连接 BuckyOS。清除浏览器站点数据会删除本机笔记，请定期导出备份。'}</p>{snapshot.syncError && <p className="error-text">{snapshot.syncError}</p>}<p className="muted">自动历史保留最近 20 个版本，最长 30 天；命名版本和回收站不自动过期。远端中间对象的自动清理仍在验证中。</p><div className="storage-actions">{controller.remote && <><button disabled={disabled} onClick={() => run(() => controller.sync())}>立即同步</button><button disabled={disabled} onClick={() => run(async () => { await controller.cacheImages(); setNotice('图片已下载到本机。') })}>下载全部图片供离线使用</button></>}<button onClick={() => run(async () => { const persisted = await navigator.storage.persist(); setNotice(persisted ? '浏览器已允许持久存储。' : '浏览器未授予持久存储；请保留定期备份。') })}>申请本机持久存储</button><button className="primary" disabled={busy} onClick={() => run(async () => download(await controller.backup()))}><Icon name="download" />导出完整备份</button></div></div>}
    </Modal>}
  </div>
}
