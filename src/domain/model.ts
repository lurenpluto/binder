import { validateTable } from './table.ts'

export type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
export interface RichNode { type: string; text?: string; attrs?: Record<string, Json>; marks?: { type: string; attrs?: Record<string, Json> }[]; content?: RichNode[] }
export interface Placement { x: number; y: number; width: number; height: number }
export interface TextBlock extends Placement { id: string; kind: 'text'; content: RichNode }
export interface ImageBlock extends Placement { id: string; kind: 'image'; assetId: string; alt: string }
export type Block = TextBlock | ImageBlock
export function hasContent(node: RichNode): boolean {
  return node.type === 'table' || node.type === 'horizontal_rule' || (node.type === 'text' && /[^\s\u200b]/u.test(node.text ?? '')) ||
    !!node.content?.some(hasContent)
}
export function visibleBlock(block: Block): boolean {
  return block.kind === 'image' || hasContent(block.content)
}
export interface Notebook { id: string; title: string; color: string; order: number; createdAt: number }
export interface Section { id: string; notebookId: string; title: string; order: number; createdAt: number }
export interface Page { id: string; sectionId: string; title: string; order: number; createdAt: number; modifiedAt: number; blocks: Block[] }
export interface Asset { id: string; name: string; mime: string; size: number; objectId?: string }
export interface HistoryEntry { id: string; pageId: string; savedAt: number; label: string; named: boolean; page: Page }
export interface TrashEntry { id: string; kind: 'page' | 'section' | 'notebook'; title: string; deletedAt: number; notebooks: Notebook[]; sections: Section[]; pages: Page[] }
export interface Library {
  schema: 1
  id: string
  notebooks: Notebook[]
  sections: Section[]
  pages: Page[]
  assets: Record<string, Asset>
  history: HistoryEntry[]
  trash: TrashEntry[]
}

export const uid = (): string => crypto.randomUUID()
export const titleOf = (page: Pick<Page, 'title'>): string => page.title.trim() || '无标题页面'
export const emptyText = (): RichNode => ({ type: 'doc', content: [{ type: 'paragraph' }] })
export function plainText(node: RichNode): string {
  if (node.text) return node.text
  if (node.type === 'hard_break') return '\n'
  const separator = node.type === 'table_row' ? '\t' : ['doc', 'bullet_list', 'ordered_list', 'table', 'table_cell', 'table_header'].includes(node.type) ? '\n' : ''
  return (node.content ?? []).map(plainText).join(separator)
}
export function pageText(page: Page): string {
  return page.blocks.map(block => block.kind === 'text' ? plainText(block.content) : block.alt).join('\n')
}
export function ordered<T extends { order: number; id: string }>(items: T[]): T[] {
  return [...items].sort((a, b) => a.order - b.order || a.id.localeCompare(b.id))
}
export function createLibrary(now = Date.now()): Library {
  const notebookId = uid(), sectionId = uid()
  return {
    schema: 1, id: 'library',
    notebooks: [{ id: notebookId, title: '我的笔记', color: '#7162bd', order: 0, createdAt: now }],
    sections: [{ id: sectionId, notebookId, title: '随手记', order: 0, createdAt: now }],
    pages: [{ id: uid(), sectionId, title: '', order: 0, createdAt: now, modifiedAt: now, blocks: [] }],
    assets: {}, history: [], trash: [],
  }
}
export function stableString(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableString).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().filter(k => (value as Record<string, unknown>)[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableString((value as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(value) ?? 'undefined'
}
export const same = (a: unknown, b: unknown): boolean => stableString(a) === stableString(b)

export function assetIds(library: Library): Set<string> {
  const pages = [...library.pages, ...library.history.map(item => item.page), ...library.trash.flatMap(item => item.pages)]
  return new Set(pages.flatMap(page => page.blocks.flatMap(block => block.kind === 'image' ? [block.assetId] : [])))
}

export function validateLibrary(value: unknown): asserts value is Library {
  const record = (item: unknown): item is Record<string, unknown> => !!item && typeof item === 'object' && !Array.isArray(item)
  const fail = (message: string): never => { throw new Error(`笔记格式无效：${message}`) }
  if (!record(value) || value.schema !== 1 || value.id !== 'library') fail('不支持的数据版本')
  const lib = value as unknown as Library
  for (const field of ['notebooks', 'sections', 'pages', 'history', 'trash'] as const) {
    if (!Array.isArray(lib[field]) || lib[field].length > 100000) fail(field)
  }
  if (!record(lib.assets)) fail('附件表')
  const text = (item: unknown, max = 10000): item is string => typeof item === 'string' && item.length <= max
  const id = (item: unknown): item is string => typeof item === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(item) && !['__proto__', 'constructor', 'prototype'].includes(item)
  const number = (item: unknown): item is number => typeof item === 'number' && Number.isFinite(item) && Math.abs(item) <= 1e15
  const unique = (items: { id: string }[], name: string) => {
    const ids = new Set<string>()
    for (const item of items) { if (!record(item) || !id(item.id) || ids.has(item.id)) fail(`${name} ID`); ids.add(item.id) }
  }
  const checkNotebook = (item: Notebook) => { if (!text(item.title) || !text(item.color, 32) || !number(item.order) || !number(item.createdAt)) fail('笔记本') }
  const checkSection = (item: Section) => { if (!text(item.title) || !id(item.notebookId) || !number(item.order) || !number(item.createdAt)) fail('分区') }
  const blockTypes = new Set(['paragraph', 'heading', 'bullet_list', 'ordered_list', 'blockquote', 'code_block', 'horizontal_rule', 'table'])
  const nodeTypes = new Set([...blockTypes, 'doc', 'text', 'list_item', 'hard_break', 'table_row', 'table_cell', 'table_header'])
  const markTypes = new Set(['strong', 'em', 'code', 'link', 'underline'])
  const checkNode = (node: RichNode, depth = 0): void => {
    if (!record(node) || depth > 40 || !nodeTypes.has(node.type) || (node.text !== undefined && !text(node.text, 2_000_000))) fail('富文本')
    if (node.attrs !== undefined && !record(node.attrs)) fail('富文本属性')
    if (node.type === 'heading' && ![1, 2, 3].includes(node.attrs?.level as number)) fail('标题级别')
    if (node.type === 'ordered_list' && node.attrs?.order !== undefined && (!Number.isSafeInteger(node.attrs.order) || (node.attrs.order as number) < 1 || (node.attrs.order as number) > 1000000)) fail('列表起始编号')
    if (node.type === 'text' ? !node.text : node.text !== undefined) fail('文字节点')
    if (node.marks !== undefined) {
      if (!Array.isArray(node.marks) || node.marks.length > 8) fail('文字格式')
      for (const mark of node.marks) {
        if (!record(mark) || !markTypes.has(mark.type)) fail('文字格式')
        if (mark.type === 'link' && (typeof mark.attrs?.href !== 'string' || !/^(https?:|mailto:)/i.test(mark.attrs.href))) fail('链接地址')
      }
    }
    if (node.content !== undefined) {
      if (!Array.isArray(node.content) || node.content.length > 100000) fail('富文本内容')
      node.content.forEach(child => checkNode(child, depth + 1))
    }
    const children = node.content ?? []
    if (node.type === 'table') validateTable(node)
    if (['table_cell', 'table_header'].includes(node.type) && (!children.length || children.some(child => child.type !== 'paragraph'))) fail('单元格内容')
    if (['text', 'hard_break', 'horizontal_rule'].includes(node.type) && children.length) fail('叶节点内容')
    if (['doc', 'blockquote'].includes(node.type) && (!children.length || children.some(child => !blockTypes.has(child.type)))) fail('文档块结构')
    if (['paragraph', 'heading'].includes(node.type) && children.some(child => !['text', 'hard_break'].includes(child.type))) fail('段落结构')
    if (node.type === 'code_block' && children.some(child => child.type !== 'text' || !!child.marks?.length)) fail('代码块结构')
    if (['bullet_list', 'ordered_list'].includes(node.type) && (!children.length || children.some(child => child.type !== 'list_item'))) fail('列表结构')
    if (node.type === 'list_item' && (children[0]?.type !== 'paragraph' || children.some(child => !blockTypes.has(child.type)))) fail('列表条目结构')
    if (!['text', 'hard_break'].includes(node.type) && node.marks?.length) fail('块节点文字格式')
  }
  const checkPage = (page: Page) => {
    if (!record(page) || !id(page.id) || !id(page.sectionId) || !text(page.title) || !number(page.order) || !number(page.createdAt) || !number(page.modifiedAt) || !Array.isArray(page.blocks) || page.blocks.length > 10000) fail('页面')
    unique(page.blocks, '内容块')
    for (const block of page.blocks) {
      if (![block.x, block.y, block.width, block.height].every(number) || block.x < 0 || block.y < 0 || block.width < 32 || block.height < 24 || Math.max(block.x, block.y, block.width, block.height) > 1000000) fail('页面布局')
      if (block.kind === 'text') { if (block.content?.type !== 'doc') fail('文字框'); checkNode(block.content) }
      else if (block.kind === 'image') { if (!id(block.assetId) || !lib.assets[block.assetId] || !text(block.alt)) fail('图片引用') }
      else fail('内容块类型')
    }
  }
  unique(lib.notebooks, '笔记本'); unique(lib.sections, '分区'); unique(lib.pages, '页面'); unique(lib.history, '历史'); unique(lib.trash, '回收站')
  lib.notebooks.forEach(checkNotebook); lib.sections.forEach(checkSection)
  for (const [key, asset] of Object.entries(lib.assets)) {
    if (!record(asset) || !id(key) || asset.id !== key || !text(asset.name) || !/^image\/(png|jpeg|webp|gif|avif)$/.test(asset.mime) || !number(asset.size) || asset.size <= 0 || asset.size > 32 * 1024 * 1024 || (asset.objectId !== undefined && (typeof asset.objectId !== 'string' || !/^cyfile:[a-f0-9]{64}$/.test(asset.objectId)))) fail('图片元信息')
  }
  for (const section of lib.sections) if (!lib.notebooks.some(n => n.id === section.notebookId)) fail('悬空分区')
  for (const page of lib.pages) { checkPage(page); if (!lib.sections.some(s => s.id === page.sectionId)) fail('悬空页面') }
  for (const entry of lib.history) {
    if (!id(entry.pageId) || !number(entry.savedAt) || !text(entry.label) || typeof entry.named !== 'boolean' || entry.page.id !== entry.pageId) fail('历史记录')
    checkPage(entry.page)
  }
  for (const entry of lib.trash) {
    if (!['page', 'section', 'notebook'].includes(entry.kind) || !text(entry.title) || !number(entry.deletedAt) || !Array.isArray(entry.pages) || !Array.isArray(entry.sections) || !Array.isArray(entry.notebooks)) fail('回收站记录')
    unique(entry.notebooks, '已删除笔记本'); unique(entry.sections, '已删除分区'); unique(entry.pages, '已删除页面')
    entry.notebooks.forEach(checkNotebook); entry.sections.forEach(checkSection); entry.pages.forEach(checkPage)
  }
}
