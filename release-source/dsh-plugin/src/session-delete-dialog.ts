import { createSessionDeleteDialog as createSharedSessionDeleteDialog, type SessionDeleteActions } from '../../workbench-ui/src/session-delete-dialog.js'

export type { SessionDeleteActions } from '../../workbench-ui/src/session-delete-dialog.js'

export function createSessionDeleteDialog(document: Document, actions: SessionDeleteActions) {
  return createSharedSessionDeleteDialog(document, actions, { hostName: 'DSH', worktreeCleanupLocation: '项目菜单' })
}
