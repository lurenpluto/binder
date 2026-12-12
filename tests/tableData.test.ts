import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { readTypedTable, typedTableRepresentations } from 'buckyos/transfer'
import { dataset, parseFile, query, spreadsheet, summarize, typedTable, type Filter } from '../src/editor/tableData.ts'

const all: Filter = { column: -1, op: 'contains', input: '' }

test('BuckyOS typed tables keep display values and avoid lossy conversions', () => {
  const cells = [
    ['编号', '进度', '计数', '核对', '日期', '编号', '', '混合', '无效日期'],
    ['001', '75%', '42', 'False', '2024-02-29', '1234567890123456', '', '1%', '2025-02-29'],
    ['002', '29%', '-1.5', 'true', '', '1', '', '2', '2025-01-01'],
  ]
  const { columns, rows } = dataset(cells, true, new Set())
  assert.deepEqual(columns.map(c => c.kind), ['text', 'percent', 'number', 'boolean', 'date', 'text', 'text', 'text', 'text'])
  assert.equal(columns[5].name, '编号 (2)')
  assert.equal(columns[6].name, '第 7 列')
  const html = typedTableRepresentations(typedTable(columns, rows))['text/html']
  const result = readTypedTable(html)!
  assert.equal(result.fields[1].type, 'number')
  assert.deepEqual(result.rows[0].map(cell => cell.value), ['001', 0.75, 42, false, '2024-02-29', '1234567890123456', undefined, '1%', '2025-02-29'])
  assert.deepEqual(result.rows[1][1], { text: '29%', value: 0.29 })
  assert.equal(dataset(cells, true, new Set([2])).columns[2].kind, 'text')
  assert.equal(dataset(cells, false, new Set()).rows.length, 3)
})

test('sort is stable, puts blanks last both ways and never changes the source', () => {
  const data = dataset([['2', 'A'], ['', 'A'], ['10', 'A'], ['2', 'B']], false, new Set())
  assert.deepEqual(query(data, 0, 'asc', all).rows.map(r => r.index), [0, 3, 2, 1])
  assert.deepEqual(query(data, 0, 'desc', all).rows.map(r => r.index), [2, 0, 3, 1])
  assert.deepEqual(query(data, 0, 'desc', { ...all, input: 'a' }).rows.map(r => r.index), [2, 0, 1])
  assert.deepEqual(query(data, 0, 'original', { column: 0, op: 'empty', input: '' }).rows.map(r => r.index), [1])
  assert.deepEqual(data.rows.map(r => r.index), [0, 1, 2, 3])
})

test('filter and summarize independent columns, including negative numbers, percentages and dates', () => {
  const data = dataset([['0.1', '95%', '2026-01-03'], ['0.2', '75%', '2026-01-02'], ['-2', '', '2026-01-01']], false, new Set())
  const { rows } = query(data, 0, 'asc', { column: 1, op: 'gt', input: '70%' })
  assert.deepEqual(summarize(rows, 0, 'number'), { 非空: 2, 空白: 0, 合计: '0.3', 平均: '0.15', 最小: '0.1', 最大: '0.2' })
  assert.deepEqual(summarize(data.rows, 1, 'percent'), { 非空: 2, 空白: 1, 合计: '170%', 平均: '85%', 最小: '75%', 最大: '95%' })
  assert.deepEqual(summarize(data.rows, 0, 'number'), { 非空: 3, 空白: 0, 合计: '-1.7', 平均: '-0.5666667', 最小: '-2', 最大: '0.2' })
  assert.equal(query(data, 2, 'original', { column: 2, op: 'lt', input: '2026-01-02' }).rows.length, 1)
  assert.match(query(data, 2, 'original', { column: 2, op: 'lt', input: '2026-02-30' }).error!, /日期/)
})

test('CSV and TSV read BOM, quoted newlines, doubled quotes, empty cells and reject invalid tables', () => {
  const rows = [['编号', '备注', ''], ['001', 'a,"b"\nc\td', ''], ['2', '3', '4']]
  for (const sep of [',', '\t']) {
    assert.deepEqual(parseFile('\uFEFF' + spreadsheet(rows, sep), sep), rows)
  }
  assert.throws(() => parseFile(' \r\n', ','), /没有/)
  assert.throws(() => parseFile('A\0B', ','), /UTF-8/)
  assert.throws(() => parseFile('a,"b', ','), /引号/)
  assert.throws(() => parseFile('a,"b"c', ','), /结束引号/)
  assert.throws(() => parseFile('a,"' + '\n'.repeat(10001) + '"', ','), /格内换行/)
  assert.throws(() => parseFile('a\n'.repeat(201), ','), /200/)
  assert.throws(() => parseFile('x,'.repeat(32), ','), /32/)
  assert.equal(spreadsheet([['=A1', ' +a', '@x', '-2.5', '001', '-run']], ','), "'=A1,' +a,'@x,-2.5,001,'-run\r\n")
})
