import { same, validateLibrary, type Library } from './model.ts'

export interface Conflict { path: string; reason: string }
export type MergeResult = { ok: true; library: Library } | { ok: false; conflicts: Conflict[] }
type RecordValue = Record<string, unknown>
const object = (value: unknown): value is RecordValue => !!value && typeof value === 'object' && !Array.isArray(value)
const collection = (value: unknown): value is { id: string }[] => Array.isArray(value) && value.every(item => object(item) && typeof item.id === 'string')

export function mergeLibraries(base: Library, local: Library, remote: Library): MergeResult {
  const conflicts: Conflict[] = []
  function merge(b: unknown, l: unknown, r: unknown, path: string): unknown {
    if (same(l, r)) return structuredClone(l)
    if (same(l, b)) return structuredClone(r)
    if (same(r, b)) return structuredClone(l)
    if (path.endsWith('.modifiedAt') && typeof l === 'number' && typeof r === 'number') return Math.max(l, r)
    if (l === undefined || r === undefined) {
      conflicts.push({ path, reason: '删除与修改同时发生' }); return structuredClone(l)
    }
    if (collection(l) && collection(r) && (b === undefined || collection(b))) {
      const before = new Map((b as { id: string }[] | undefined ?? []).map(item => [item.id, item]))
      const left = new Map(l.map(item => [item.id, item])), right = new Map(r.map(item => [item.id, item]))
      return [...new Set([...before.keys(), ...left.keys(), ...right.keys()])].map(id => merge(before.get(id), left.get(id), right.get(id), `${path}[${id}]`)).filter(item => item !== undefined)
    }
    if (object(l) && object(r) && (b === undefined || object(b))) {
      const before = (b ?? {}) as RecordValue
      const result: RecordValue = {}
      for (const key of new Set([...Object.keys(before), ...Object.keys(l), ...Object.keys(r)])) {
        const value = merge(before[key], l[key], r[key], path ? `${path}.${key}` : key)
        if (value !== undefined) result[key] = value
      }
      return result
    }
    conflicts.push({ path, reason: '同一内容被两台设备修改' })
    return structuredClone(l)
  }
  const library = merge(base, local, remote, '') as Library
  if (conflicts.length) return { ok: false, conflicts }
  try { validateLibrary(library) }
  catch (error) { return { ok: false, conflicts: [{ path: 'library', reason: error instanceof Error ? error.message : '目录关系冲突' }] } }
  return { ok: true, library }
}
