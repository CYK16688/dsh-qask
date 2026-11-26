import type { NativeSessionDeletionPort } from '../../workbench-core/src/session-deletion-port.js'
import {
  createSessionDeletion as createSharedSessionDeletion,
  createWorkbenchSessionDeletion as createSharedWorkbenchSessionDeletion,
} from '../../workbench-core/src/session-deletion.js'
import type { ComparisonService } from './comparison.js'

export function createSessionDeletion(native: NativeSessionDeletionPort,
  comparisons: Pick<ComparisonService, 'sessionRemovalImpact' | 'forgetSession'>, directory?: string) {
  return createSharedSessionDeletion(native, comparisons, directory, 'DSH')
}

export function createWorkbenchSessionDeletion(native: NativeSessionDeletionPort, comparisons: Pick<ComparisonService,
  'inspectWorkbenchDeletion' | 'deleteWorkbenchConversation' | 'pendingWorkbenchDeletions'>) {
  return createSharedWorkbenchSessionDeletion(native, comparisons,
    error => error instanceof Error && error.name === 'WorkspaceActiveSessionError')
}
