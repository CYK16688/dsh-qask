import { AsyncLocalStorage } from 'node:async_hooks'
import { homedir } from 'node:os'
import { join } from 'node:path'

const home = new AsyncLocalStorage<string>()

/**
 * A host scopes all callbacks with withWorkbenchDataHome. The legacy fallback is
 * intentionally retained for existing DSH consumers: changing it would silently
 * open an empty database instead of the user's existing workbench history.
 */
export function workbenchDataHome(): string {
  return home.getStore() || process.env.DSH_HOME || join(homedir(), '.dsh')
}

export function withWorkbenchDataHome<T>(directory: string, action: () => T): T {
  return home.run(directory, action)
}
