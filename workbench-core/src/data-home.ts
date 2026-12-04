import { AsyncLocalStorage } from 'node:async_hooks'
import { realpathSync } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** Files owned by one host instance. A vault belongs to one state directory. */
export interface WorkbenchDataPaths {
  stateDirectory: string
  snapshotVault: string
  sessionDeletionDirectory: string
  legacyPanesDirectory?: string
}

export interface WorkbenchDataScope {
  readonly paths: Readonly<WorkbenchDataPaths>
  run<T>(action: () => T): T
}

const activeData = new AsyncLocalStorage<WorkbenchDataScope>()

function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path)
  } catch (error) {
    const parent = dirname(path)
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || parent === path) throw error
    // A new state directory may not exist yet. Its lock must still be addressed
    // through the same physical path by every instance of the host.
    return join(canonicalPath(parent), relative(parent, path))
  }
}

function storagePath(path: string): string {
  if (!isAbsolute(path)) throw new TypeError('Workbench data paths must be absolute')
  return canonicalPath(resolve(path))
}

function contains(parent: string, child: string): boolean {
  const path = relative(parent, child)
  return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
}

export function createWorkbenchDataScope({
  stateDirectory, snapshotVault, sessionDeletionDirectory, legacyPanesDirectory,
}: WorkbenchDataPaths): WorkbenchDataScope {
  const paths = Object.freeze({
    stateDirectory: storagePath(stateDirectory),
    snapshotVault: storagePath(snapshotVault),
    sessionDeletionDirectory: storagePath(sessionDeletionDirectory),
    ...(legacyPanesDirectory === undefined ? {} : { legacyPanesDirectory: storagePath(legacyPanesDirectory) }),
  })
  const stores = [paths.stateDirectory, paths.snapshotVault, paths.sessionDeletionDirectory]
  for (const [index, parent] of stores.entries()) {
    if (stores.some((child, childIndex) => index !== childIndex && contains(parent, child))) {
      throw new TypeError('Workbench state, snapshots and deletion jobs require separate directories')
    }
  }
  const scope: WorkbenchDataScope = { paths, run: action => activeData.run(scope, action) }
  return scope
}

export function currentWorkbenchDataScope(): WorkbenchDataScope | undefined {
  return activeData.getStore()
}

export function workbenchDataPaths(): Readonly<WorkbenchDataPaths> {
  const scope = currentWorkbenchDataScope()
  if (!scope) throw new Error('Workbench data paths were not configured by the host')
  return scope.paths
}
