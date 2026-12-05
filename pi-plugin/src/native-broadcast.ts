import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, resolve } from 'node:path'
import type { ComparisonBroadcastSubmission, ComparisonRun } from '../../workbench-core/src/comparison-types.js'
import { attachmentCachePolicy, type BroadcastAttachmentCache } from '../../workbench-ui/src/broadcast-attachment-cache.js'
import { MAX_BROADCAST_FILES, prepareBroadcastAttachments, type BroadcastFile, type FileUploadService } from '../../workbench-ui/src/broadcast-composer.js'
import { broadcastCacheId, comparisonAttachmentManifest } from '../../workbench-ui/src/comparison-client-helpers.js'

export const MAX_PI_ATTACHMENT_BYTES = 20 * 1024 * 1024
export interface NativeBroadcastFiles {
  upload: FileUploadService
  cache: BroadcastAttachmentCache
}

function imageType(bytes: Buffer): string {
  if (bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png'
  if (bytes.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg'
  if (['GIF87a', 'GIF89a'].includes(bytes.toString('ascii', 0, 6))) return 'image/gif'
  if (bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
  return 'application/octet-stream'
}

export async function readNativeBroadcastFiles(input: string, cwd: string, signal: AbortSignal): Promise<BroadcastFile[]> {
  const paths = input.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map(path =>
    /^~[/\\]/.test(path) ? resolve(homedir(), path.slice(2)) : resolve(cwd, path))
  const unique = [...new Set(paths)]
  if (unique.length > MAX_BROADCAST_FILES) throw new Error(`最多发送 ${MAX_BROADCAST_FILES} 个附件。`)
  const files: BroadcastFile[] = []
  let total = 0
  for (const path of unique) {
    signal.throwIfAborted()
    const name = basename(path)
    if (/[\u0000-\u001f\u007f]/u.test(name)) throw new Error('附件文件名包含无效字符。')
    const file = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0))
    try {
      const before = await file.stat()
      if (!before.isFile() || !before.size || before.size > MAX_PI_ATTACHMENT_BYTES) {
        throw new Error(`「${name}」须为非空的普通文件，每个附件最多 20 MiB。`)
      }
      total += before.size
      if (total > attachmentCachePolicy.maxBytes) throw new Error('本次广播的附件总大小最多 128 MiB。')
      const bytes = Buffer.alloc(before.size)
      let offset = 0
      while (offset < bytes.length) {
        signal.throwIfAborted()
        const {bytesRead} = await file.read(bytes, offset, bytes.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      const after = await file.stat()
      if (offset !== bytes.length || before.size !== after.size || before.mtimeMs !== after.mtimeMs ||
          before.ctimeMs !== after.ctimeMs) throw new Error(`「${name}」在读取时发生变化，请重新选择。`)
      files.push({id: randomUUID(), file: new File([bytes], name, {type: imageType(bytes), lastModified: Math.trunc(before.mtimeMs)})})
    } finally { await file.close() }
  }
  return files
}

type Request = <T>(method: string, body: object) => Promise<T>
type Submission = ComparisonBroadcastSubmission & {runId: string; clientRequestId: string}

export async function sendNativeAttachmentBroadcast(call: Request, input: Submission, files: readonly BroadcastFile[],
  {upload, cache}: NativeBroadcastFiles, signal: AbortSignal, progress: (done: number, total: number) => void): Promise<ComparisonRun> {
  const payload = {...input, attachments: await comparisonAttachmentManifest(files)}
  const {runId, clientRequestId} = payload
  const reserved = await call<ComparisonRun>('comparison.followup.reserve', payload)
  if (reserved.id !== runId || !reserved.broadcasts?.some(batch => batch.id === clientRequestId)) {
    throw new Error('未能核对广播登记，请先查看广播记录。')
  }
  await cache.save(broadcastCacheId(runId, clientRequestId), files).catch(() => {
    // If the cache is unavailable, retry can ask for the verified original files.
  })
  const recipients = [];
  for (const route of reserved.routes) {
    if (!input.routeIds.includes(route.id)) continue
    const dispatch = route.dispatches.find(item => item.broadcastId === clientRequestId && item.phase === 'not-sent')
    if (dispatch) recipients.push({id: route.id, sessionId: route.sessionId, dispatchId: dispatch.id})
  }
  const deliveries: Promise<unknown>[] = []
  const failures: unknown[] = []
  const targets = new Map(recipients.map(target => [target.id, target]))
  await prepareBroadcastAttachments(upload, recipients, files, signal, progress, (id, receipts, error) => {
    const {sessionId, dispatchId} = targets.get(id)!
    deliveries.push(call('comparison.followup.deliver', {...payload, delivery:{routeId:id, sessionId, dispatchId},
      ...(receipts && {attachmentReceipts:{[id]:receipts}}), ...(error && {uploadErrors:{[id]:error}})})
      .catch(failure => { failures.push(failure) }))
  })
  await Promise.all(deliveries)
  if (failures.length) {
    const cause = failures[0]
    const detail = cause instanceof Error ? ' ' + cause.message : ''
    throw new Error('广播已登记，部分投递未确认。请核对原广播后再补发。' + detail, {cause})
  }
  return call('comparison.get', {runId, view:'workbench'})
}
