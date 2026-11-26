/** DSH compatibility entry. Workflows live in the host-independent core. */
import { ComparisonService as SharedComparisonService } from '../../workbench-core/src/comparison.js'
import { dirname } from 'node:path'
import { testCommand } from '../../workbench-core/src/broadcast-results.js'
import type { WorkbenchHostPort } from '../../workbench-core/src/host.js'
import { createComparisonNative, comparisonAdapterSetting } from './comparison-native.js'
export { ComparisonError } from '../../workbench-core/src/comparison.js'

export class ComparisonService extends SharedComparisonService {
  declare readonly native: ReturnType<typeof createComparisonNative>
  readonly workbenchSessionDeletion: ReturnType<typeof createComparisonNative>['workbenchSessionDeletion']

  constructor(readonly ctx: any, options: Omit<ConstructorParameters<typeof SharedComparisonService>[1], 'native'> & {
    native?: ReturnType<typeof createComparisonNative>
    directWorktreeCleanupOnly?: boolean
  }) {
    const service = (name: string) => ctx.get?.(name) ?? ctx[name]
    let instance: SharedComparisonService
    const native = options.native ?? createComparisonNative(ctx, async ({sessionId, runId}) => {
      const run = (await instance.store.read()).runs.find(item => item.id === runId)
      const route = run?.routes.find(item => item.sessionId === sessionId || item.priorAttempts?.some(attempt => attempt.sessionId === sessionId))
      return route && {instruction: route.instruction, testCommand: run!.testCommand}
    }, undefined, async (cwd, command) => {
      const targets = await instance.store.readMergeTestTargets()
      let path = cwd
      while (targets.size) {
        const commands = targets.get(path)
        if (commands?.has(command) || (commands?.has('') && testCommand({name: 'bash', arguments: {command}})?.standalone)) return true
        const parent = dirname(path)
        if (parent === path) break
        path = parent
      }
      return false
    })
    const host: WorkbenchHostPort = {
      enableSnapshotCleanup: true,
      validateWorkbenchGitBeforeCreation: true,
      subscribeSessionEvents: listener => ctx.on?.('session/event', (session: any, event: any) => {
        if (typeof session?.header?.id === 'string') listener(session.header.id, event)
      }),
      listProjects: () => service('workspaceRegistry')?.list?.() ?? [],
      archivedSessionIds: () => service('workspaceRegistry')?.archivedSessionIds,
      sessionTitle: id => {
        const session = service('sessions')?.get?.(id)
        return session && service('sessionTitle')?.get?.(session)?.title
      },
      get workspaceChanges() { return service('workspaceChanges') },
      get requiresTrialSandbox() { return comparisonAdapterSetting(ctx, 'comparisonNativeTrialSandbox') === true },
      directWorktreeCleanupOnly: options.directWorktreeCleanupOnly,
    }
    super(host, {...options, native})
    instance = this
    this.workbenchSessionDeletion = native.workbenchSessionDeletion
  }
}
