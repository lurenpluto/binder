import { DOMSerializer } from 'prosemirror-model'
import { updateColumnsOnResize } from 'prosemirror-tables'
import { schema } from '../editor/schema.ts'
import { CELL_WIDTH } from '../editor/tables.ts'
import contentStyle from '../editor/content.css?inline'
import editorStyle from 'prosemirror-view/style/prosemirror.css?inline'
import { titleOf, visibleBlock, type Page } from '../domain/model.ts'
import { snapshotTiles } from './layout.ts'
import type { SnapshotImage } from './homestation.ts'

const style = `
*{box-sizing:border-box}
.snapshot-page{position:relative;background:#fff;color:#34323d;font-family:Inter,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-synthesis:none;--panel:#f9f8fb}
.snapshot-title{position:absolute;top:39px;left:56px;margin:0;padding:0 0 16px;font-size:29px;font-weight:500;line-height:1.3;letter-spacing:-.6px;border-bottom:1px solid #e8e5eb;overflow-wrap:anywhere}
.snapshot-block{position:absolute;border:1px solid transparent;background:#fff;padding-top:18px;border-radius:5px}
.snapshot-picture{display:block;width:100%;object-fit:contain;background:#fff}
.ProseMirror a{color:#7660aa}
${contentStyle}
${editorStyle}`

function imageFrom(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => reject(new Error('快照中的图片无法解码，请检查原图或更换浏览器后重试'))
    image.src = url
  })
}
function dataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(reader.result as string)
    reader.onerror = () => reject(new Error('无法读取快照图片'))
    reader.readAsDataURL(blob)
  })
}
export function png(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('浏览器无法生成快照图片')), 'image/png'))
}

export async function pageSnapshot(page: Page, readImage: (id: string) => Promise<Blob>, signal?: AbortSignal): Promise<SnapshotImage[]> {
  const check = () => signal?.throwIfAborted()
  check()
  // Reject gigantic horizontal bounds before allocating DOM/images. Text height
  // is measured below; saved TextBlock.height is deliberately not used.
  const blocks = page.blocks.filter(visibleBlock)
  let width = Math.ceil(Math.max(640, ...blocks.map(block => block.x + block.width + 40)))
  snapshotTiles(width, Math.max(160, ...blocks.map(block => block.y + (block.kind === 'image' ? block.height : 1) + 40)))
  const host = document.createElement('div')
  host.style.cssText = 'position:fixed;left:-100000px;top:0;pointer-events:none;visibility:hidden'
  host.setAttribute('aria-hidden', 'true')
  const shadow = host.attachShadow({ mode: 'closed' })
  const css = document.createElement('style'); css.textContent = style; shadow.append(css)
  const root = document.createElement('div'); root.className = 'snapshot-page'; root.style.width = `${width}px`; shadow.append(root)
  const title = document.createElement('h1'); title.className = 'snapshot-title'; title.style.width = `${Math.min(850, width - 112)}px`; title.textContent = titleOf(page); root.append(title)
  document.body.append(host)
  try {
    await document.fonts.ready
    check()
    const imageCache = new Map<string, string>()
    for (const block of blocks) {
      check()
      const node = document.createElement('div')
      node.className = 'snapshot-block'
      node.style.cssText = `left:${block.x}px;top:${block.y}px;width:${block.width}px`
      if (block.kind === 'text') {
        const text = document.createElement('div'); text.className = 'ProseMirror'
        const doc = schema.nodeFromJSON(block.content)
        text.append(DOMSerializer.fromSchema(schema).serializeFragment(doc.content))
        // The live TableView creates its colgroup outside the schema. Rebuild
        // it here without the editor's horizontal scrolling viewport.
        const tables = text.querySelectorAll('table')
        let index = 0
        doc.descendants(child => {
          if (child.type !== schema.nodes.table) return true
          const table = tables[index++], cols = document.createElement('colgroup')
          table.prepend(cols)
          updateColumnsOnResize(child, cols, table, CELL_WIDTH)
          return false
        })
        // ProseMirror's editing view adds a trailing break for empty paragraphs
        // and a final hard_break. Reproduce that layout without an editor.
        text.querySelectorAll('p,h1,h2,h3').forEach(paragraph => {
          if (!paragraph.lastChild || paragraph.lastChild.nodeName === 'BR') paragraph.append(document.createElement('br'))
        })
        text.querySelectorAll('a').forEach(anchor => { anchor.removeAttribute('href'); anchor.removeAttribute('target') })
        node.append(text)
      } else {
        let source = imageCache.get(block.assetId)
        if (!source) {
          const blob = await readImage(block.assetId); check()
          const bitmap = await imageFrom(await dataUrl(blob)); check()
          // Rasterize image inputs once: freezes GIF/AVIF animation and removes
          // external resources and metadata from the published representation.
          const canvas = document.createElement('canvas')
          const scale = Math.min(1, 4096 / Math.max(bitmap.naturalWidth, bitmap.naturalHeight))
          canvas.width = Math.max(1, Math.round(bitmap.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(bitmap.naturalHeight * scale))
          canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
          source = await dataUrl(await png(canvas)); canvas.width = canvas.height = 0
          imageCache.set(block.assetId, source)
        }
        const image = await imageFrom(source); check()
        image.className = 'snapshot-picture'; image.style.height = `${block.height}px`; image.alt = block.alt
        node.append(image)
      }
      root.append(node)
      if (node.scrollWidth > node.clientWidth) width = Math.max(width, node.offsetLeft + node.scrollWidth + 40)
    }
    root.style.width = `${width}px`
    const height = Math.ceil(Math.max(180, title.offsetTop + title.offsetHeight + 40, ...Array.from(root.querySelectorAll<HTMLElement>('.snapshot-block')).map(node => node.offsetTop + node.offsetHeight + 40)))
    const tiles = snapshotTiles(width, height)
    root.style.height = `${height}px`
    const serialized = new XMLSerializer().serializeToString(root)
    const images: SnapshotImage[] = []
    for (const tile of tiles) {
      check()
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${tile.width * 2}" height="${tile.height * 2}" viewBox="${tile.x} ${tile.y} ${tile.width} ${tile.height}"><foreignObject x="0" y="0" width="${width}" height="${height}"><div xmlns="http://www.w3.org/1999/xhtml"><style>${style}</style>${serialized}</div></foreignObject></svg>`
      // A data URL keeps this self-contained SVG origin-clean for canvas. Blob
      // SVG URLs with foreignObject can taint the canvas in Chromium.
      const image = await imageFrom(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`); check()
      const canvas = document.createElement('canvas'); canvas.width = tile.width * 2; canvas.height = tile.height * 2
      const context = canvas.getContext('2d')
      if (!context) throw new Error('浏览器不支持生成页面快照')
      context.fillStyle = '#fff'; context.fillRect(0, 0, canvas.width, canvas.height); context.drawImage(image, 0, 0)
      const blob = await png(canvas); check()
      images.push({ blob, width: canvas.width, height: canvas.height })
      canvas.width = canvas.height = 0
    }
    return images
  } finally { host.remove() }
}
