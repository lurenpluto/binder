import { ordered, validateLibrary, type Asset, type Block, type Library, type Page } from '../domain/model.ts'

export interface DocumentObject { format: 'binder'; version: 1; kind: 'library' | 'notebook' | 'section' | 'page' | 'trash' | 'publication'; data: unknown }
export interface EncodedObject { id: string; text: string }
export interface ObjectCodec { encode(value: DocumentObject): EncodedObject; decode(id: string, text: string): DocumentObject }
export interface ObjectGraph { rootId: string; objects: Map<string, string>; assets: Map<string, Asset> }
type Edge = { id: string; ref: string; order: number }
type SavedBlock = Block & { asset?: Asset }
type SavedPage = Omit<Page, 'sectionId' | 'order' | 'blocks'> & { blocks: SavedBlock[] }

// The share preview and the document tree must identify exactly the same page.
// Folder placement belongs to the section edge, not to the saved page.
export function encodePage(page: Page, assets: Library['assets'], codec: ObjectCodec): EncodedObject {
  const { sectionId: _section, order: _order, ...body } = page
  const blocks = page.blocks.map(block => {
    if (block.kind === 'text') return block
    const asset = assets[block.assetId]
    if (!asset?.objectId) throw new Error(`图片尚未上传：${asset?.name ?? block.alt}`)
    return { ...block, asset }
  })
  return codec.encode({ format: 'binder', version: 1, kind: 'page', data: { ...body, blocks } })
}

export function encodeLibrary(library: Library, codec: ObjectCodec): ObjectGraph {
  validateLibrary(library)
  const objects = new Map<string, string>(), assets = new Map<string, Asset>()
  const put = (kind: DocumentObject['kind'], data: unknown) => {
    const encoded = codec.encode({ format: 'binder', version: 1, kind, data })
    objects.set(encoded.id, encoded.text)
    return encoded.id
  }
  const savePage = (page: Page): string => {
    const encoded = encodePage(page, library.assets, codec)
    for (const block of page.blocks) if (block.kind === 'image') assets.set(block.assetId, library.assets[block.assetId])
    objects.set(encoded.id, encoded.text)
    return encoded.id
  }
  const notebooks: Edge[] = ordered(library.notebooks).map(notebook => {
    const sections: Edge[] = ordered(library.sections.filter(section => section.notebookId === notebook.id)).map(section => {
      const { notebookId: _parent, order, ...body } = section
      const pages = ordered(library.pages.filter(page => page.sectionId === section.id)).map(page => ({ id: page.id, order: page.order, ref: savePage(page) }))
      return { id: section.id, order, ref: put('section', { ...body, pages }) }
    })
    const { order, ...body } = notebook
    return { id: notebook.id, order, ref: put('notebook', { ...body, sections }) }
  })
  const history = library.history.map(entry => {
    const { page, ...body } = entry
    return { ...body, pageRef: savePage(page), sectionId: page.sectionId, order: page.order }
  })
  const trash = library.trash.map(entry => {
    const { pages, ...body } = entry
    return put('trash', { ...body, pages: pages.map(page => ({ id: page.id, sectionId: page.sectionId, order: page.order, ref: savePage(page) })) })
  })
  const rootId = put('library', { id: library.id, notebooks, history, trash })
  return { rootId, objects, assets }
}

export async function decodeLibrary(rootId: string, read: (id: string) => Promise<string>, codec: ObjectCodec): Promise<Library> {
  const library: Library = { schema: 1, id: 'library', notebooks: [], sections: [], pages: [], assets: {}, history: [], trash: [] }
  const cache = new Map<string, DocumentObject>()
  async function get<T>(id: string, kind: DocumentObject['kind']): Promise<T> {
    if (typeof id !== 'string' || id.length > 256) throw new Error('无效对象引用')
    let object = cache.get(id)
    if (!object) {
      if (cache.size > 100000) throw new Error('对象数量超出当前版本限制')
      const text = await read(id)
      if (text.length > 16 * 1024 * 1024) throw new Error('文档对象过大')
      object = codec.decode(id, text)
      cache.set(id, object)
    }
    if (object.format !== 'binder' || object.version !== 1 || object.kind !== kind) throw new Error('不支持的文档对象格式')
    return object.data as T
  }
  async function loadPage(ref: string, sectionId: string, order: number): Promise<Page> {
    const body = await get<SavedPage>(ref, 'page')
    if (!body || !Array.isArray(body.blocks)) throw new Error('无效页面对象')
    const blocks = body.blocks.map(block => {
      const { asset, ...rest } = block
      if (block.kind === 'image') {
        if (!asset || asset.id !== block.assetId || !asset.objectId || ['__proto__', 'constructor', 'prototype'].includes(asset.id)) throw new Error('图片引用不完整')
        const previous = library.assets[asset.id]
        if (previous && previous.objectId !== asset.objectId) throw new Error('同一图片出现不同内容引用')
        library.assets[asset.id] = asset
      }
      return rest as Block
    })
    return { ...body, blocks, sectionId, order }
  }
  const root = await get<{ id: string; notebooks: Edge[]; history: { id: string; pageId: string; savedAt: number; label: string; named: boolean; pageRef: string; sectionId: string; order: number }[]; trash: string[] }>(rootId, 'library')
  if (!root || root.id !== 'library' || !Array.isArray(root.notebooks) || !Array.isArray(root.history) || !Array.isArray(root.trash)) throw new Error('无效笔记库入口')
  for (const edge of root.notebooks) {
    const saved = await get<{ id: string; title: string; color: string; createdAt: number; sections: Edge[] }>(edge.ref, 'notebook')
    if (saved.id !== edge.id || !Array.isArray(saved.sections)) throw new Error('笔记本引用不匹配')
    const { sections, ...body } = saved
    library.notebooks.push({ ...body, order: edge.order })
    for (const sectionEdge of sections) {
      const savedSection = await get<{ id: string; title: string; createdAt: number; pages: Edge[] }>(sectionEdge.ref, 'section')
      if (savedSection.id !== sectionEdge.id || !Array.isArray(savedSection.pages)) throw new Error('分区引用不匹配')
      const { pages, ...section } = savedSection
      library.sections.push({ ...section, notebookId: body.id, order: sectionEdge.order })
      for (const pageEdge of pages) {
        const page = await loadPage(pageEdge.ref, section.id, pageEdge.order)
        if (page.id !== pageEdge.id) throw new Error('页面引用不匹配')
        library.pages.push(page)
      }
    }
  }
  for (const saved of root.history) {
    const { pageRef, sectionId, order, ...entry } = saved
    library.history.push({ ...entry, page: await loadPage(pageRef, sectionId, order) })
  }
  for (const ref of root.trash) {
    const saved = await get<Omit<Library['trash'][number], 'pages'> & { pages: (Edge & { sectionId: string })[] }>(ref, 'trash')
    if (!Array.isArray(saved.pages)) throw new Error('无效回收站对象')
    const pages = []
    for (const pageEdge of saved.pages) {
      const page = await loadPage(pageEdge.ref, pageEdge.sectionId, pageEdge.order)
      if (page.id !== pageEdge.id) throw new Error('回收站页面引用不匹配')
      pages.push(page)
    }
    library.trash.push({ ...saved, pages })
  }
  validateLibrary(library)
  return library
}
