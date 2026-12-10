import { assetIds, uid, validateLibrary, type Library, type Page } from './model.ts'

export interface CopiedLibrary { library: Library; assetCopies: { from: string; to: string }[]; notebookIds: string[] }

// Used for both importing a backup and keeping the two sides of a conflict.
// The source receives fresh identities, including history/trash references, so
// it cannot overwrite an existing page or accidentally reuse an attachment key.
export function appendLibrary(target: Library, source: Library, label: string): CopiedLibrary {
  validateLibrary(target); validateLibrary(source)
  const library = structuredClone(target), copy = structuredClone(source)
  const ids = new Map<string, string>()
  const remap = (id: string): string => {
    let replacement = ids.get(id)
    if (!replacement) { replacement = uid(); ids.set(id, replacement) }
    return replacement
  }
  const assetCopies = [...assetIds(source)].map(from => ({ from, to: remap(`asset:${from}`) }))
  const assets = new Map(assetCopies.map(item => [item.from, item.to]))
  for (const { from, to } of assetCopies) {
    const { objectId: _remote, ...asset } = source.assets[from]
    library.assets[to] = { ...asset, id: to }
  }
  const page = (value: Page): Page => ({ ...value, id: remap(`page:${value.id}`), sectionId: remap(`section:${value.sectionId}`), blocks: value.blocks.map(block => {
    const id = remap(`block:${value.id}:${block.id}`)
    return block.kind === 'image' ? { ...block, id, assetId: assets.get(block.assetId)! } : { ...block, id }
  }) })
  const notebook = (value: Library['notebooks'][number]) => ({ ...value, id: remap(`notebook:${value.id}`), title: `${value.title} · ${label}`.slice(0, 10000) })
  const section = (value: Library['sections'][number]) => ({ ...value, id: remap(`section:${value.id}`), notebookId: remap(`notebook:${value.notebookId}`) })
  const firstOrder = Math.max(-1, ...library.notebooks.map(item => item.order)) + 1
  const notebooks = copy.notebooks.map((item, index) => ({ ...notebook(item), order: firstOrder + index }))
  library.notebooks.push(...notebooks)
  library.sections.push(...copy.sections.map(section))
  library.pages.push(...copy.pages.map(page))
  library.history.push(...copy.history.map(entry => ({ ...entry, id: uid(), pageId: remap(`page:${entry.pageId}`), page: page(entry.page) })))
  library.trash.push(...copy.trash.map(entry => ({ ...entry, id: uid(), title: `${entry.title} · ${label}`.slice(0, 10000), notebooks: entry.notebooks.map(notebook), sections: entry.sections.map(section), pages: entry.pages.map(page) })))
  validateLibrary(library)
  return { library, assetCopies, notebookIds: notebooks.map(item => item.id) }
}
