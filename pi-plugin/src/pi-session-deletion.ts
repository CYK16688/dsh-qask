import { NativeSessionDeleteError, type NativeSessionDeletionPort } from '../../workbench-core/src/session-deletion-port.ts'
import type { PiRuntime } from './pi-runtime.js'

export function createPiSessionDeletion(
  runtime: PiRuntime,
  hasPendingApproval: (sessionId: string) => boolean = () => false,
): NativeSessionDeletionPort {
  return {
    async preview(sessionId, options) {
      const preview = runtime.sessionDeletion.preview(sessionId, options)
      if (!preview) throw new NativeSessionDeleteError('not-found', '找不到此 Pi 会话。')
      if (!preview.blockedReason && hasPendingApproval(sessionId)) {
        preview.blockedReason = '会话还有待处理的工作区审批。'
      }
      return preview
    },
    async archive() {
      throw new NativeSessionDeleteError('unsupported', '请在 Pi 会话空闲且断开终端连接后删除。')
    },
    async remove(sessionId, options) {
      if (!options?.expectedRevision) throw new NativeSessionDeleteError('stale', '请先确认删除此会话。')
      runtime.sessionDeletion.remove(sessionId, options, () => hasPendingApproval(sessionId))
    },
    async descendants(sessionId) {
      return runtime.sessionDeletion.descendants(sessionId)
    },
  }
}
