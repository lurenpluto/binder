import { test } from 'node:test'
import { strict as assert } from 'node:assert'
import { createLibrary, hasContent, plainText, validateLibrary, type RichNode } from '../src/domain/model.ts'
import { applyCommand, textBlock } from '../src/domain/commands.ts'
import { createTable, delimitedLines, parseDelimited, parseTsv, tableValues } from '../src/editor/tables.ts'
import { schema } from '../src/editor/schema.ts'
import { exportBackup, importBackup } from '../src/storage/backup.ts'

test('table text preserves empty fields, multi-line cells, quotes and leading zeroes', () => {
  const rows = parseTsv('角色\t等级\t备注\r\n"阿""明"\t001\t"1\r\n2"\r\n\t\t"左\t右"\r\n')
  assert.deepEqual(rows, [['角色', '等级', '备注'], ['阿"明', '001', '1\n2'], ['', '', '左\t右']])
  assert.equal(plainText(createTable(3, 3, rows).toJSON()), '角色\t等级\t备注\n阿"明\t001\t1\n2\n\t\t左\t右')
  assert.throws(() => parseTsv('1\t"2'), /引号/)
  assert.throws(() => parseTsv('1\t'.repeat(32)), /32 列/)
  assert.throws(() => createTable(201, 1), /200 行/)
})

test('text conversions preserve empty slots, delimiters, embedded line breaks and quotes', () => {
  const values = [['角色', '备注', '进度'], [' 001 ', '材料\t"甲",乙，丙;丁；戊|己\n续行', ''], ['', '', '']]
  const rows = tableValues(createTable(3, 3, values, true))
  for (const separator of ['\t', ',', '，', '|', ';', '；', ' ']) {
    assert.deepEqual(parseDelimited(delimitedLines(rows, separator).join('\n'), separator), values)
  }
  assert.deepEqual(parseDelimited('a\n', ','), [['a'], ['']])
  assert.throws(() => parseDelimited('a，'.repeat(32), '，'), /32 列/)
})

test('older cells open with default styles and retain the original stored representation', () => {
  const table = createTable(1, 1).toJSON()
  const attrs = { colspan: 1, rowspan: 1, colwidth: null }
  table.content[0].content[0].attrs = attrs
  const library = createLibrary()
  library.pages[0].blocks = [{ ...textBlock(), content: { type: 'doc', content: [table] } }]
  validateLibrary(library)
  const parsed = schema.nodeFromJSON(table)
  assert.ok(parsed.eq(createTable(1, 1)))
  assert.deepEqual(Object.keys(attrs), ['colspan', 'rowspan', 'colwidth'])
})

test('backup preserves blank tables, merged cells, column widths and page history', async () => {
  let library = createLibrary()
  const pageId = library.pages[0].id
  const table = createTable(2, 2).toJSON()
  assert.ok(hasContent(table))
  const block = textBlock(100, 172)
  block.content = { type: 'doc', content: [table] }
  library = applyCommand(library, { kind: 'block.set', pageId, block })
  library = applyCommand(library, { kind: 'history.save', pageId, label: '空表' })
  const merged = structuredClone(block)
  const [first, second] = merged.content.content![0].content!
  first.content![0].attrs = {
    colspan: 1, rowspan: 2, colwidth: [168], background: '#ffe4c7', align: 'center', verticalAlign: 'middle',
  }
  first.content![0].content![0].content = [{ type: 'text', text: '进度', marks: [{ type: 'strong' }] }]
  second.content!.shift()
  library = applyCommand(library, { kind: 'block.set', pageId, block: merged })
  const backup = await exportBackup(library, async () => undefined)
  const restored = await importBackup(backup)
  assert.deepEqual(restored.library, library)
  assert.ok(restored.library.history.some(entry => entry.label === '空表'))
})

test('malformed, nested and oversized tables are rejected before opening a page', () => {
  function invalid(edit: (rows: RichNode[]) => void) {
    const library = createLibrary()
    const table = createTable(2, 2).toJSON()
    edit(table.content)
    library.pages[0].blocks = [{ ...textBlock(70, 240), content: { type: 'doc', content: [table] } }]
    assert.throws(() => validateLibrary(library), /表格|单元格/)
  }
  invalid(rows => rows[1].content!.pop())
  invalid(rows => { rows[1].content![0].attrs!.rowspan = 2 })
  invalid(rows => { rows[0].content![0].attrs!.colspan = 1000000000 })
  invalid(rows => { rows[0].content![0].attrs!.colwidth = [-123] })
  invalid(rows => { rows[0].content![0].attrs!.background = '#ffdd99;display:none' })
  invalid(rows => { rows[0].content![0].attrs!.align = 'diagonal' })
  invalid(rows => { rows[0].content![0].attrs!.verticalAlign = [] })
  invalid(rows => { rows[0].content![0].content = [createTable(1, 1).toJSON()] })
  invalid(rows => { rows[0].content![0].attrs!.rowspan = 2 })
})
