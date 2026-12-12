import { useState, type KeyboardEvent } from 'react'
import type { Controller, PageCopy } from '../app/controller.ts'
import { titleOf, type Page } from '../domain/model.ts'
import { ContextMenu, menuAnchor, type MenuAnchor } from './ContextMenu.tsx'

interface MenuTarget extends MenuAnchor { pageId?: string; sectionId?: string }

export function PageList({ controller, pages, currentId, sectionId, search, readOnly, busy, choose, rename, remove, share, run, pasted }: {
  controller: Controller; pages: Page[]; currentId?: string; sectionId?: string; search: boolean; readOnly: boolean; busy: boolean
  choose: (id: string) => void; rename: (id: string) => void; remove: (id: string) => void; share: (id: string) => void
  run: (action: () => void | Promise<void>) => void; pasted: () => void
}) {
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [clipboard, setClipboard] = useState<PageCopy | null>(null)
  const disabled = readOnly || busy
  function close(restoreFocus = false) {
    if (restoreFocus && menu?.trigger.isConnected) menu.trigger.focus()
    setMenu(null)
  }
  function show(trigger: HTMLElement, id?: string, x?: number, y?: number) {
    const item = pages.find(page => page.id === id)
    if (item) controller.select(item.id)
    setMenu({ ...menuAnchor(trigger, x, y), pageId: item?.id, sectionId: item?.sectionId ?? sectionId })
  }
  function copy(id: string) { run(async () => { setClipboard(await controller.copyPage(id)) }) }
  function paste(destination?: string) {
    if (!clipboard || !destination || disabled) return
    run(async () => { await controller.pastePage(destination, clipboard); pasted() })
  }
  function keyboard(event: KeyboardEvent<HTMLDivElement>) {
    if (event.isDefaultPrevented() || event.nativeEvent.isComposing || event.altKey) return
    const row = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-page-id]')
    const id = row?.dataset.pageId, destination = pages.find(page => page.id === id)?.sectionId ?? sectionId
    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) {
      event.preventDefault(); show(row ?? event.currentTarget, id); return
    }
    const modifier = event.ctrlKey || event.metaKey
    if (modifier && !event.shiftKey && event.key.toLowerCase() === 'c' && id) { event.preventDefault(); if (!busy) copy(id) }
    else if (modifier && !event.shiftKey && event.key.toLowerCase() === 'v') { event.preventDefault(); paste(destination) }
    else if (!modifier && !event.shiftKey && event.key === 'Delete' && id) { event.preventDefault(); if (!disabled) remove(id) }
    else if (!modifier && !event.shiftKey && event.key === 'F2' && id) { event.preventDefault(); if (!disabled) rename(id) }
  }
  function action(callback: () => void) { close(true); callback() }
  return <>
    <div className="page-list" tabIndex={0} aria-label="页面标题列表" onKeyDown={keyboard} onContextMenu={event => {
      event.preventDefault()
      const row = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-page-id]')
      show(row ?? event.currentTarget, row?.dataset.pageId, event.clientX || undefined, event.clientY || undefined)
    }}>
      {pages.map(item => <button className={`page-card ${currentId === item.id ? 'current' : ''}`} key={item.id} data-page-id={item.id}
        title={titleOf(item)} onClick={() => choose(item.id)} aria-haspopup="menu" aria-current={currentId === item.id ? 'page' : undefined}>
        <span className="card-title">{titleOf(item)}</span>
      </button>)}
      {!pages.length && <p className="rail-empty">{search ? '没有找到匹配的笔记' : '这里还没有页面'}</p>}
    </div>
    {menu && <ContextMenu label="页面操作" target={menu} close={close}>
      {menu.pageId && <>
        <button role="menuitem" tabIndex={-1} disabled={disabled} onClick={() => action(() => rename(menu.pageId!))}>重命名<span>F2</span></button>
        <button role="menuitem" tabIndex={-1} disabled={busy} onClick={() => action(() => copy(menu.pageId!))}>复制页面</button>
      </>}
      <button role="menuitem" tabIndex={-1} disabled={disabled || !clipboard || !menu.sectionId} title={clipboard ? `粘贴「${titleOf(clipboard.page)}」到此分区末尾` : '先在当前窗口复制一个页面'} onClick={() => action(() => paste(menu.sectionId))}>粘贴页面</button>
      {menu.pageId && <><div role="separator" /><button role="menuitem" tabIndex={-1} disabled={disabled} onClick={() => action(() => share(menu.pageId!))}>发布到 HomeStation</button><button className="danger" role="menuitem" tabIndex={-1} disabled={disabled} onClick={() => action(() => remove(menu.pageId!))}>删除页面<span>Delete</span></button></>}
    </ContextMenu>}
  </>
}
