import { ComparisonError } from '../../workbench-core/src/comparison-helpers.js'

/** Translate the Pi runtime's known failures without revealing paths or provider details. */
export function mapPiHostError(error: unknown): ComparisonError | undefined {
  if (!error || typeof error !== 'object' || !('code' in error)) return
  switch (error.code) {
    case 'session/model-unavailable':
      return new ComparisonError('model-unavailable', '请选择可用的模型。', 400)
    case 'SESSION_QUERY_SESSION_NOT_FOUND':
      return new ComparisonError('not-found', '找不到此 Pi 会话。', 404)
  }
}
