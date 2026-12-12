import { emptyText, ordered, same, titleOf, uid, validateLibrary, type Asset, type Block, type HistoryEntry, type Library, type Page, type TextBlock } from './model.ts'

export type Command =
  | { kind: 'notebook.add'; id: string; title: string; color?: string }
  | { kind: 'section.add'; id: string; notebookId: string; title: string }
  | { kind: 'page.add'; id: string; sectionId: string; title?: string; blocks?: Block[] }
  | { kind: 'rename'; type: 'notebook' | 'section' | 'page'; id: string; title: string }
  | { kind: 'page.move'; id: string; sectionId: string; beforeId?: string }
  | { kind: 'section.move'; id: string; notebookId: string; beforeId?: string }
  | { kind: 'notebook.move'; id: string; beforeId?: string }
  | { kind: 'block.patch'; pageId: string; blockId: string; patch: Partial<Omit<Block, 'id' | 'kind'>> & { content?: import('./model.ts').RichNode } }
  | { kind: 'block.set'; pageId: string; block: Block; index?: number }
  | { kind: 'block.delete'; pageId: string; blockId: string; expected?: Block }
  | { kind: 'asset.add'; asset: Asset }
  | { kind: 'delete'; type: 'notebook' | 'section' | 'page'; id: string }
  | { kind: 'trash.restore'; id: string; sectionId?: string }
  | { kind: 'trash.purge'; id: string }
  | { kind: 'history.save'; pageId: string; label: string }
  | { kind: 'history.restore'; id: string }

export class MissingEntity extends Error {
  constructor(type: string) { super(`${type}已不存在，请刷新或从回收站恢复。`) }
}
function required<T extends { id: string }>(items: T[], id: string, type: string): T {
  const result = items.find(item => item.id === id)
  if (!result) throw new MissingEntity(type)
  return result
}
function checkpoint(library: Library, page: Page, now: number, makeId: () => string, label = '', mode: 'auto' | 'deletion' | 'named' = 'auto') {
  // Multiple operations can share a millisecond. Prefer the last one appended.
  const last = library.history.filter(item => item.pageId === page.id).reverse().sort((a, b) => b.savedAt - a.savedAt)[0]
  if (mode === 'auto' && last && (now - last.savedAt < 300_000 || same(last.page, page))) return
  // Keep recent typing recoverable even if the block is immediately deleted.
  // Undo followed by redo only changes modifiedAt, so reuse that checkpoint.
  if (mode === 'deletion' && last?.label === label && same({ ...last.page, modifiedAt: page.modifiedAt }, page)) return
  const named = mode === 'named'
  library.history.push({ id: makeId(), pageId: page.id, page: structuredClone(page), savedAt: now, label, named })
  const automatic = library.history.filter(item => !item.named && item.pageId === page.id).reverse().sort((a, b) => b.savedAt - a.savedAt)
  const kept = new Set(automatic.filter((item, index) => index < 20 && now - item.savedAt < 30 * 86400_000).map(item => item.id))
  library.history = library.history.filter(item => item.named || item.pageId !== page.id || kept.has(item.id))
}
export function applyCommand(source: Library, command: Command, now = Date.now(), makeId = uid): Library {
  const library = structuredClone(source)
  const page = (id: string) => required(library.pages, id, '页面')
  const nextOrder = (items: { order: number }[]) => Math.max(-1, ...items.map(item => item.order)) + 1
  switch (command.kind) {
    case 'notebook.move': {
      const item = required(library.notebooks, command.id, '笔记本')
      const siblings = ordered(library.notebooks.filter(n => n.id !== item.id))
      const at = command.beforeId ? siblings.findIndex(n => n.id === command.beforeId) : siblings.length
      if (at < 0) throw new MissingEntity('排序目标')
      siblings.splice(at, 0, item); siblings.forEach((n, i) => { n.order = i }); break
    }
    case 'block.patch': {
      const item = page(command.pageId)
      const block = required(item.blocks, command.blockId, '内容块')
      return applyCommand(source, { kind: 'block.set', pageId: item.id, block: { ...block, ...command.patch, id: block.id, kind: block.kind } as Block }, now, makeId)
    }
    case 'notebook.add':
      library.notebooks.push({ id: command.id, title: command.title, color: command.color ?? '#7162bd', order: nextOrder(library.notebooks), createdAt: now }); break
    case 'section.add':
      required(library.notebooks, command.notebookId, '笔记本')
      library.sections.push({ id: command.id, notebookId: command.notebookId, title: command.title, order: nextOrder(library.sections.filter(s => s.notebookId === command.notebookId)), createdAt: now }); break
    case 'page.add':
      required(library.sections, command.sectionId, '分区')
      library.pages.push({ id: command.id, sectionId: command.sectionId, title: command.title ?? '', order: nextOrder(library.pages.filter(p => p.sectionId === command.sectionId)), createdAt: now, modifiedAt: now, blocks: structuredClone(command.blocks ?? []) }); break
    case 'rename': {
      const items = command.type === 'page' ? library.pages : command.type === 'section' ? library.sections : library.notebooks
      const item = required<{ id: string; title: string }>(items, command.id, '内容')
      if (command.type === 'page') { checkpoint(library, page(command.id), now, makeId); page(command.id).modifiedAt = now }
      item.title = command.title; break
    }
    case 'page.move': {
      required(library.sections, command.sectionId, '目标分区')
      const item = page(command.id)
      checkpoint(library, item, now, makeId, '移动前')
      const siblings = ordered(library.pages.filter(p => p.sectionId === command.sectionId && p.id !== item.id))
      const at = command.beforeId ? siblings.findIndex(p => p.id === command.beforeId) : siblings.length
      if (at < 0) throw new MissingEntity('排序目标')
      item.sectionId = command.sectionId
      siblings.splice(at, 0, item); siblings.forEach((p, i) => { p.order = i }); break
    }
    case 'section.move': {
      required(library.notebooks, command.notebookId, '目标笔记本')
      const item = required(library.sections, command.id, '分区')
      const siblings = ordered(library.sections.filter(s => s.notebookId === command.notebookId && s.id !== item.id))
      const at = command.beforeId ? siblings.findIndex(s => s.id === command.beforeId) : siblings.length
      if (at < 0) throw new MissingEntity('排序目标')
      item.notebookId = command.notebookId
      siblings.splice(at, 0, item); siblings.forEach((s, i) => { s.order = i }); break
    }
    case 'block.set': {
      const item = page(command.pageId)
      const index = item.blocks.findIndex(b => b.id === command.block.id)
      if (command.index !== undefined && index >= 0) throw new Error('原内容块已存在，无法重复恢复')
      if (index >= 0 && same(item.blocks[index], command.block)) return source
      checkpoint(library, item, now, makeId)
      if (index < 0) item.blocks.splice(command.index ?? item.blocks.length, 0, command.block)
      else item.blocks[index] = command.block
      item.modifiedAt = now; break
    }
    case 'block.delete': {
      const item = page(command.pageId)
      const block = required(item.blocks, command.blockId, '内容块')
      if (command.expected && !same(block, command.expected)) throw new Error('内容已更新，请检查后再删除')
      checkpoint(library, item, now, makeId, '删除内容前', 'deletion')
      item.blocks = item.blocks.filter(b => b.id !== command.blockId); item.modifiedAt = now; break
    }
    case 'asset.add': library.assets[command.asset.id] = command.asset; break
    case 'delete': {
      const notebooks = command.type === 'notebook' ? [required(library.notebooks, command.id, '笔记本')] : []
      const sections = command.type === 'section' ? [required(library.sections, command.id, '分区')] : library.sections.filter(s => notebooks.some(n => n.id === s.notebookId))
      const pages = command.type === 'page' ? [page(command.id)] : library.pages.filter(p => sections.some(s => s.id === p.sectionId))
      const title = command.type === 'page' ? titleOf(pages[0]) : (command.type === 'section' ? sections[0].title : notebooks[0].title)
      library.trash.push({ id: makeId(), kind: command.type, title, deletedAt: now, notebooks, sections, pages })
      library.notebooks = library.notebooks.filter(n => !notebooks.includes(n))
      library.sections = library.sections.filter(s => !sections.includes(s))
      library.pages = library.pages.filter(p => !pages.includes(p)); break
    }
    case 'trash.restore': {
      const item = required(library.trash, command.id, '回收站条目')
      if (command.sectionId) required(library.sections, command.sectionId, '目标分区')
      for (const notebook of item.notebooks) if (!library.notebooks.some(n => n.id === notebook.id)) library.notebooks.push(notebook)
      for (const section of item.sections) {
        required(library.notebooks, section.notebookId, '原笔记本')
        if (!library.sections.some(s => s.id === section.id)) library.sections.push(section)
      }
      for (const restored of item.pages) {
        if (library.pages.some(p => p.id === restored.id)) throw new Error('该页面已经存在，无法覆盖恢复。')
        if (command.sectionId) restored.sectionId = command.sectionId
        required(library.sections, restored.sectionId, '原分区；请先选择恢复位置')
        restored.order = nextOrder(library.pages.filter(p => p.sectionId === restored.sectionId)); library.pages.push(restored)
      }
      library.trash = library.trash.filter(t => t.id !== item.id); break
    }
    case 'trash.purge': library.trash = library.trash.filter(item => item.id !== command.id); break
    case 'history.save': checkpoint(library, page(command.pageId), now, makeId, command.label || '手动保存的版本', 'named'); break
    case 'history.restore': {
      const version = required<HistoryEntry>(library.history, command.id, '历史版本')
      const current = page(version.pageId)
      checkpoint(library, current, now, makeId, '恢复前的版本', 'named')
      current.title = version.page.title; current.blocks = structuredClone(version.page.blocks); current.modifiedAt = now; break
    }
  }
  validateLibrary(library)
  return library
}

export function textBlock(x = 80, y = 80): TextBlock {
  return { id: uid(), kind: 'text', x, y, width: 420, height: 140, content: emptyText() }
}
