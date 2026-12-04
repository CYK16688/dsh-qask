import { ComparisonError } from './comparison-helpers.js'
import { NativeSessionDeleteError } from './session-deletion-port.js'

export const WORKBENCH_API_PREFIX = '/multipane/api'

type Payload = Record<string, unknown>
type Handler = (payload: Payload) => Promise<unknown>
interface Request extends AsyncIterable<string | Uint8Array> {
  method?: string
  url?: string
  headers: Record<string, string | string[] | undefined>
}
interface Response {
  headersSent?: boolean
  writeHead(status: number, headers: Record<string, string>): unknown
  end(body: string): unknown
  destroy?(): unknown
}
/** The host can authenticate before JSON parsing or supply a route already gated by its server. */
export function createWorkbenchHttpHandler(handlers: ReadonlyMap<string, Handler>, options: {
  authorize?(request: Request): boolean
  allowWhitespaceBody?: boolean
  mapError?(error: unknown): ComparisonError | undefined
} = {}) {
  return async (request: Request, response: Response): Promise<void> => {
    function reply(status: number, body: unknown): void {
      if (response.headersSent) { response.destroy?.(); return }
      response.writeHead(status, {'content-type': 'application/json; charset=utf-8'})
      response.end(JSON.stringify(body))
    }
    if (options.authorize && !options.authorize(request)) {
      reply(403, {ok: false, error: {code: 'forbidden', message: 'forbidden'}})
      return
    }
    try {
      if (request.method !== 'POST') throw new ComparisonError('method-error', 'POST only', 405)
      // Browsers may send a form or text as a cross-site simple request.
      const declared = request.headers?.['content-type']
      const contentType = Array.isArray(declared) ? declared[0] : declared
      if (contentType?.trim() && !/^application\/json\b/i.test(contentType.trim())) {
        throw new ComparisonError('bad-request', 'content-type must be application/json', 415)
      }
      const prefix = WORKBENCH_API_PREFIX + '/'
      const path = new URL(request.url ?? '/', 'http://workbench.internal').pathname
      const handler = path.startsWith(prefix) ? handlers.get(path.slice(prefix.length)) : undefined
      if (!handler) throw new ComparisonError('not-found', 'unknown method', 404)
      const payload = await readPayload(request, options.allowWhitespaceBody === true)
      reply(200, {ok: true, value: await handler(payload)})
    } catch (error) {
      const known = error instanceof ComparisonError || error instanceof NativeSessionDeleteError ? error : options.mapError?.(error)
      if (known) {
        const status = known instanceof ComparisonError ? known.status
          : known.code === 'not-found' ? 404 : known.code === 'unsupported' ? 503 : 409
        reply(status, {ok: false, error: {code: known.code, message: known.message}})
        return
      }
      // Unhandled errors may include local paths. Keep their detail in host logs.
      console.warn('[workbench] internal error:', error instanceof Error ? error.message : String(error))
      reply(500, {ok: false, error: {code: 'internal', message: '服务器内部错误，请重试。'}})
    }
  }
}

async function readPayload(request: Request, allowWhitespaceBody: boolean): Promise<Payload> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const bytes = Buffer.from(chunk)
    size += bytes.length
    if (size > 1 << 20) throw new ComparisonError('too-large', 'request body too large', 413)
    chunks.push(bytes)
  }
  const body = Buffer.concat(chunks).toString('utf8')
  let payload: unknown
  try { payload = JSON.parse((allowWhitespaceBody ? body.trim() : body) || '{}') }
  catch { throw new ComparisonError('bad-request', 'request body is not valid JSON') }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ComparisonError('bad-request', 'request body must be a JSON object')
  }
  return payload as Payload
}
