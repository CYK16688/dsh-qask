/** DSH compatibility entry. Workflows live in the host-independent core. */
import { ComparisonService as SharedComparisonService } from '../../workbench-core/src/comparison.js'
import type { WorkbenchHostPort } from '../../workbench-core/src/host.js'
import { createComparisonNative, comparisonAdapterSetting } from './comparison-native.js'
export { ComparisonError } from '../../workbench-core/src/comparison.js'

export class ComparisonService extends SharedComparisonService {
  constructor(readonly ctx: any, options: Omit<ConstructorParameters<typeof SharedComparisonService>[1], 'native'> & {
    native?: ReturnType<typeof createComparisonNative>
  }) {
    const service = (name: string) => ctx.get?.(name) ?? ctx[name]
    let instance: SharedComparisonService
    const native = options.native ?? createComparisonNative(ctx, async ({sessionId, runId}) => {
      const run = (await instance.store.read()).runs.find(item => item.id === runId)
      const route = run?.routes.find(item => item.sessionId === sessionId || item.priorAttempts?.some(attempt => attempt.sessionId === sessionId))
      return route && {instruction: route.instruction, testCommand: run!.testCommand}
    })
    const host: WorkbenchHostPort = {
      subscribeSessionEvents: listener => ctx.on?.('session/event', (session: any, event: any) => {
        if (typeof session?.header?.id === 'string') listener(session.header.id, event)
      }),
      listProjects: () => service('workspaceRegistry')?.list?.() ?? [],
      archivedSessionIds: () => service('workspaceRegistry')?.archivedSessionIds ?? [],
      sessionTitle: id => {
        const session = service('sessions')?.get?.(id)
        return session && service('sessionTitle')?.get?.(session)?.title
      },
      setWorkingDirectory: async (id, cwd) => {
        const directories = service('workingDirectory')
        if (typeof directories?.set !== 'function') throw new Error('当前 DSH 无法更换窗口的工作目录。')
        return directories.set(await native.getAgent(id), cwd)
      },
      get workspaceChanges() { return service('workspaceChanges') },
      get requiresTrialSandbox() { return comparisonAdapterSetting(ctx, 'comparisonNativeTrialSandbox') === true },
      get delegationLabel() { return comparisonAdapterSetting(ctx, 'comparisonDelegationLabel') ?? 'DSH 官方子智能体或智能体团队' },
    }
    super(host, {...options, native})
    instance = this
  }
}
