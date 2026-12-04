/** DSH compatibility entry. Workflows live in the host-independent core. */
import { ComparisonService as SharedComparisonService } from '../../workbench-core/src/comparison.js'
import { pendingCheckoutTest } from '../../workbench-core/src/merge-test-checkout.js'
import type { WorkbenchHostPort } from '../../workbench-core/src/host.js'
import { createComparisonNative, comparisonAdapterSetting } from './comparison-native.js'
import { optionalDshService } from './optional-host-service.js'
import { ComparisonStore } from './comparison-store.js'
export { ComparisonError } from '../../workbench-core/src/comparison.js'

export class ComparisonService extends SharedComparisonService {
  declare readonly native: ReturnType<typeof createComparisonNative>
  readonly workbenchSessionDeletion: ReturnType<typeof createComparisonNative>['workbenchSessionDeletion']

  constructor(readonly ctx: any, options: Omit<ConstructorParameters<typeof SharedComparisonService>[1], 'native' | 'store'> & {
    native?: ReturnType<typeof createComparisonNative>
    store?: SharedComparisonService['store']
    directWorktreeCleanupOnly?: boolean
    adoption?: WorkbenchHostPort['adoption']
  }) {
    const service = (name: string) => optionalDshService(ctx, name)
    const store = options.store ?? new ComparisonStore(undefined, { coordinateProcesses: true })
    let instance: SharedComparisonService
    const native = options.native ?? createComparisonNative(ctx, async ({sessionId, runId}) => {
      const run = (await instance.store.read()).runs.find(item => item.id === runId)
      const route = run?.routes.find(item => item.sessionId === sessionId || item.priorAttempts?.some(attempt => attempt.sessionId === sessionId))
      return route && {instruction: route.instruction, testCommand: run!.testCommand}
    }, undefined, async (cwd, command) => pendingCheckoutTest(await instance.store.readMergeTestTargets(), cwd, command))
    const host: WorkbenchHostPort = {
      enableSnapshotCleanup: true,
      validateWorkbenchGitBeforeCreation: true,
      subscribeSessionEvents: listener => ctx.on?.('session/event', (session: any, event: any) => {
        if (typeof session?.header?.id === 'string') store.data.run(() => listener(session.header.id, event))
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
      adoption: options.adoption,
    }
    super(host, {...options, store, native})
    instance = this
    this.workbenchSessionDeletion = native.workbenchSessionDeletion
  }
}
