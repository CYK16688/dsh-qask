import type { NativeSessionDeletionPort } from '../../workbench-core/src/session-deletion-port.js'
import {
  createSessionDeletion as createSharedSessionDeletion,
  createWorkbenchSessionDeletion as createSharedWorkbenchSessionDeletion,
} from '../../workbench-core/src/session-deletion.js'
import type { ComparisonService } from './comparison.js'
import { activeDshWorkbenchData } from './workbench-data.js'

export function createSessionDeletion(native: NativeSessionDeletionPort,
  comparisons: Pick<ComparisonService, 'sessionRemovalImpact' | 'forgetSession'>, directory?: string) {
  return createSharedSessionDeletion(native, comparisons, directory ?? activeDshWorkbenchData().paths.sessionDeletionDirectory, 'DSH')
}

export function createWorkbenchSessionDeletion(native: NativeSessionDeletionPort, comparisons: Pick<ComparisonService,
  'inspectWorkbenchDeletion' | 'deleteWorkbenchConversation' | 'pendingWorkbenchDeletions'>) {
  return createSharedWorkbenchSessionDeletion(native, comparisons,
    activeDshWorkbenchData().paths.legacyPanesDirectory,
    error => error instanceof Error && error.name === 'WorkspaceActiveSessionError')
}
