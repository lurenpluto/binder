import type { DocumentObject, ObjectCodec } from './graph.ts'

export interface NamedObjectApi {
  buildNamedObjectByJson(type: string, value: unknown): [{ toString(): string }, string]
}

// The host supplies SDK ndn. Do not replace the platform's canonical encoder
// with JSON.stringify or an application-specific hash.
export function nativeCodec(ndn: NamedObjectApi): ObjectCodec {
  return {
    encode(value) {
      const [id, text] = ndn.buildNamedObjectByJson('jobj', value)
      return { id: id.toString(), text }
    },
    decode(id, text) {
      const value: unknown = JSON.parse(text)
      const [actual] = ndn.buildNamedObjectByJson('jobj', value)
      if (actual.toString() !== id) throw new Error('文档内容与对象 ID 不匹配')
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('无效的文档对象')
      return value as DocumentObject
    },
  }
}
