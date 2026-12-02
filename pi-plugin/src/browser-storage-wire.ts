import { attachmentCachePolicy } from '../../workbench-ui/src/broadcast-attachment-cache.js'
import { MAX_BROADCAST_FILES, type BroadcastFile } from '../../workbench-ui/src/broadcast-composer.js'

export const attachmentWireContentType = 'application/octet-stream'
const maxHeaderBytes = 64 * 1024
export const MAX_ATTACHMENT_WIRE_BYTES = 4 + maxHeaderBytes + attachmentCachePolicy.maxBytes

interface WireFile {
  id: string
  name: string
  type: string
  size: number
  lastModified?: number
}

export function attachmentHeaderLength(prefix: Uint8Array): number {
  if (prefix.byteLength < 4) throw new Error('附件缓存缺少文件头')
  const length = new DataView(prefix.buffer, prefix.byteOffset, 4).getUint32(0)
  if (!length || length > maxHeaderBytes) throw new Error('附件缓存文件头无效')
  return length
}

export function parseAttachmentHeader(header: Uint8Array, wireSize: number): WireFile[] {
  if (wireSize > MAX_ATTACHMENT_WIRE_BYTES || header.byteLength > maxHeaderBytes) throw new Error('附件缓存过大')
  const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(header))
  if (!Array.isArray(parsed) || !parsed.length || parsed.length > MAX_BROADCAST_FILES) {
    throw new Error('附件缓存文件数无效')
  }
  let bytes = 0
  const rows: WireFile[] = []
  const ids = new Set<string>()
  for (const row of parsed) {
    if (!row || typeof row.id !== 'string' || !row.id || row.id.length > 240 || ids.has(row.id) ||
        typeof row.name !== 'string' || row.name.length > 512 || /[\u0000-\u001f\u007f]/u.test(row.name) ||
        typeof row.type !== 'string' || row.type.length > 240 || /[^\u0020-\u007e]/u.test(row.type) ||
        !Number.isSafeInteger(row.size) || row.size < 0 || row.size > attachmentCachePolicy.maxBytes ||
        (row.lastModified !== undefined && !Number.isSafeInteger(row.lastModified))) {
      throw new Error('附件缓存记录无效')
    }
    ids.add(row.id)
    bytes += row.size
    rows.push({ id: row.id, name: row.name, type: row.type, size: row.size, lastModified: row.lastModified })
  }
  if (bytes > attachmentCachePolicy.maxBytes || wireSize !== 4 + header.byteLength + bytes) {
    throw new Error('附件缓存字节数与文件清单不符')
  }
  return rows
}

export function packAttachmentWire(files: readonly BroadcastFile[]): Blob {
  const header = new TextEncoder().encode(JSON.stringify(files.map(({ id, file }) =>
    ({ id, name: file.name, type: file.type, size: file.size,
      lastModified: 'lastModified' in file ? file.lastModified : undefined }))))
  const wireSize = 4 + header.byteLength + files.reduce((size, { file }) => size + file.size, 0)
  parseAttachmentHeader(header, wireSize)
  const prefix = new ArrayBuffer(4)
  new DataView(prefix).setUint32(0, header.byteLength)
  return new Blob([prefix, header, ...files.map(({ file }) => file)], { type: attachmentWireContentType })
}

export async function unpackAttachmentWire(blob: Blob): Promise<BroadcastFile[]> {
  const headerLength = attachmentHeaderLength(new Uint8Array(await blob.slice(0, 4).arrayBuffer()))
  let offset = 4 + headerLength
  if (blob.size < offset) throw new Error('附件缓存文件头不完整')
  const header = new Uint8Array(await blob.slice(4, offset).arrayBuffer())
  return parseAttachmentHeader(header, blob.size).map(({ id, name, type, size, lastModified }) => {
    const file = new File([blob.slice(offset, offset + size)], name, { type, lastModified })
    offset += size
    return { id, file }
  })
}
