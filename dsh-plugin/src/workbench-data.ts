import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { createWorkbenchDataScope, currentWorkbenchDataScope } from '../../workbench-core/src/data-home.js'

export function dshWorkbenchData(home = process.env.DSH_HOME || join(homedir(), '.dsh')) {
  const root = resolve(home, 'plugin-data', 'dsh-multipane')
  return createWorkbenchDataScope({
    stateDirectory: join(root, 'comparisons'),
    snapshotVault: join(root, 'comparison'),
    sessionDeletionDirectory: join(root, 'session-deletions'),
    legacyPanesDirectory: root,
  })
}

/** Direct DSH entry points also retain the historical data location. */
export function activeDshWorkbenchData() {
  return currentWorkbenchDataScope() ?? dshWorkbenchData()
}
