import {
  storePath as sharedStorePath,
  forgetPanesSession as forgetSharedPanesSession,
  panesSessionRemovalImpact as sharedPanesSessionRemovalImpact,
} from '../../workbench-core/src/store.js'
import { activeDshWorkbenchData } from './workbench-data.js'

export * from '../../workbench-core/src/store.js'

export function storePath(workspace: string, hubSessionId: string): string {
  const root = activeDshWorkbenchData().paths.legacyPanesDirectory
  if (!root) throw new Error('DSH legacy pane directory is unavailable')
  return sharedStorePath(root, workspace, hubSessionId)
}

export function forgetPanesSession(sessionId: string) {
  return forgetSharedPanesSession(activeDshWorkbenchData().paths.legacyPanesDirectory, sessionId)
}

export function panesSessionRemovalImpact(sessionId: string) {
  return sharedPanesSessionRemovalImpact(activeDshWorkbenchData().paths.legacyPanesDirectory, sessionId)
}
