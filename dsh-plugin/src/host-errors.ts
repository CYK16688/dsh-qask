import { ComparisonError } from '../../workbench-core/src/comparison-helpers.js'

export function unavailableModel(): ComparisonError {
  return new ComparisonError('model-unavailable', '请选择可用的模型。', 400)
}

export function dshModelConfigError(error: unknown): ComparisonError | undefined {
  if (!(error instanceof Error) || error.name !== 'LlmError') return
  switch ((error as {code?: unknown}).code) {
    case 'UNSUPPORTED_REASONING_EFFORT':
      return new ComparisonError('model-unavailable', '当前模型不支持此推理强度，请重新选择推理强度或模型。')
    case 'NO_ADAPTER':
    case 'UNKNOWN_MODEL': return unavailableModel()
  }
}

export function missingSession(): ComparisonError {
  return new ComparisonError('not-found', '找不到此 DSH 会话。', 404)
}

/** DSH diagnostics and RemoteError details can contain paths or provider data. */
export function mapDshHostError(error: unknown): ComparisonError | undefined {
  if (!error || typeof error !== 'object') return
  const host = error as { name?: unknown; code?: unknown; isDSHRemoteError?: unknown }
  if (host.name === 'SessionQueryError' && host.code === 'SESSION_QUERY_SESSION_NOT_FOUND') return missingSession()
  if (host.isDSHRemoteError !== true) return
  switch (host.code) {
    case 'session/model-unavailable': return unavailableModel()
    case 'session/not-found':
    case 'subagent/not-found': return missingSession()
    case 'session/agent-busy':
    case 'session/writer-held': return new ComparisonError('session-busy', '此会话正在使用中，请稍后重试。', 409)
  }
}
