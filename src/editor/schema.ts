import { Schema, type NodeSpec, type MarkSpec } from 'prosemirror-model'
import { tableNodes, type CellAttributes } from 'prosemirror-tables'
import { validCellStyle, type CellStyle } from '../domain/table.ts'

// Read only the supported properties, never a clipboard style string.
function normalizeColor(value: string) {
  if (/^#[\da-f]{3}$/.test(value)) return '#' + value.slice(1).split('').map(c => c + c).join('')
  const rgb = /^rgb\(\s*(\d{1,3}),\s*(\d{1,3}),\s*(\d{1,3})\s*\)$/.exec(value)
  if (!rgb || rgb.slice(1).some(n => Number(n) > 255)) return value
  return '#' + rgb.slice(1).map(n => Number(n).toString(16).padStart(2, '0')).join('')
}
function cellStyle(key: CellStyle, css: string, attribute: string): CellAttributes {
  return {
    default: null,
    getFromDOM(element) {
      const raw = (element.style.getPropertyValue(css) || element.getAttribute(attribute) || '').trim().toLowerCase()
      const value = key === 'background' ? normalizeColor(raw) : raw
      return validCellStyle(key, value) ? value : null
    },
    setDOMAttr(value, attrs) {
      if (validCellStyle(key, value)) attrs.style = (attrs.style || '') + css + ':' + value + ';'
    },
  }
}
const nodes: Record<string, NodeSpec> = {
  doc: { content: 'block+' },
  paragraph: { content: 'inline*', group: 'block', parseDOM: [{ tag: 'p' }], toDOM: () => ['p', 0] },
  text: { group: 'inline' },
  heading: { attrs: { level: { default: 1 } }, content: 'inline*', group: 'block', defining: true, parseDOM: [1, 2, 3].map(level => ({ tag: `h${level}`, attrs: { level } })), toDOM: node => [`h${node.attrs.level}`, 0] },
  blockquote: { content: 'block+', group: 'block', defining: true, parseDOM: [{ tag: 'blockquote' }], toDOM: () => ['blockquote', 0] },
  code_block: { content: 'text*', marks: '', group: 'block', code: true, defining: true, parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }], toDOM: () => ['pre', ['code', 0]] },
  hard_break: { inline: true, group: 'inline', selectable: false, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'] },
  horizontal_rule: { group: 'block', parseDOM: [{ tag: 'hr' }], toDOM: () => ['hr'] },
  bullet_list: { content: 'list_item+', group: 'block', parseDOM: [{ tag: 'ul' }], toDOM: () => ['ul', 0] },
  ordered_list: { content: 'list_item+', group: 'block', attrs: { order: { default: 1 } }, parseDOM: [{ tag: 'ol', getAttrs: dom => ({ order: Number(dom.getAttribute('start')) || 1 }) }], toDOM: node => ['ol', { start: node.attrs.order }, 0] },
  list_item: { content: 'paragraph block*', defining: true, parseDOM: [{ tag: 'li' }], toDOM: () => ['li', 0] },
  ...tableNodes({ tableGroup: 'block', cellContent: 'paragraph+', cellAttributes: {
    background: cellStyle('background', 'background-color', 'bgcolor'),
    align: cellStyle('align', 'text-align', 'align'),
    verticalAlign: cellStyle('verticalAlign', 'vertical-align', 'valign'),
  } }),
}
const marks: Record<string, MarkSpec> = {
  strong: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }, { style: 'font-weight=bold' }], toDOM: () => ['strong', 0] },
  em: { parseDOM: [{ tag: 'i' }, { tag: 'em' }], toDOM: () => ['em', 0] },
  underline: { parseDOM: [{ tag: 'u' }], toDOM: () => ['u', 0] },
  code: { parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] },
  link: {
    attrs: { href: {} }, inclusive: false,
    parseDOM: [{ tag: 'a[href]', getAttrs: dom => /^(https?:|mailto:)/i.test(dom.getAttribute('href') ?? '') ? { href: dom.getAttribute('href') } : false }],
    toDOM: mark => ['a', { href: /^(https?:|mailto:)/i.test(mark.attrs.href) ? mark.attrs.href : '', rel: 'noopener noreferrer', target: '_blank' }, 0],
  },
}
export const schema = new Schema({ nodes, marks })
