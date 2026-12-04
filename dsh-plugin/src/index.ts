import { createComparisonHandlers, createSessionManagementHandlers, requireSessionId } from '../../workbench-core/src/api.js'
import { createWorkbenchHttpHandler, WORKBENCH_API_PREFIX } from '../../workbench-core/src/api-transport.js'
import { setPlatformName } from '../../workbench-core/src/platform.js'
import { ComparisonService } from './comparison.js'
import { registerComparisonTools } from './comparison-tools.js'
import { createSessionDeletion, createWorkbenchSessionDeletion } from './session-deletion.js'
import { installNativeWorktreeHooks } from './native-worktree-hooks.js'
import { sessionControllerOf, validateComparisonModel } from './model-catalog.js'
import type { MultipaneHostContext } from './host-context.js'
import { mapDshHostError } from './host-errors.js'
import { dshWorkbenchData } from './workbench-data.js'
import { dshWorkbenchAdoption } from './workbench-adoption.js'

export type { AgentFace, MultipaneHostContext, SessionFace } from './host-context.js'
export const name = 'dsh-multipane'
export const inject = ['webServer', 'sessions', 'connection', 'agents', 'sessionController', 'workingDirectory', 'sessionPersistence', 'loader']

const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error)

export function apply(ctx: MultipaneHostContext): void {
  dshWorkbenchData().run(() => mountWorkbench(ctx))
}

function mountWorkbench(ctx: MultipaneHostContext): void {
  // The shared core renders platform names in its user-facing text; tell it which
  // host this is. DSH stays "DSH"; other adapters pass their own name.
  setPlatformName('DSH')
  const comparisons = new ComparisonService(ctx, {
    directWorktreeCleanupOnly: true,
    adoption: dshWorkbenchAdoption,
    keepOtherWindowsOnAdoption: true,
    validateModel: model => validateComparisonModel(ctx, model),
    models: async () => {
      const catalog = await sessionControllerOf(ctx).modelCatalog?.()
      return (catalog?.groups ?? []).flatMap(group => group.models.map(model => ({
        provider: group.id, model: model.id, name: model.name,
      })))
    },
  })
  const sessionDeletion = createSessionDeletion(comparisons.native.nativeSessionDeletion, comparisons)
  const workbenchDeletion = createWorkbenchSessionDeletion(comparisons.workbenchSessionDeletion, comparisons)
  const {data} = comparisons.store
  ctx.effect(() => {
    const dispose = data.run(() => comparisons.activate())
    return () => data.run(dispose)
  }, 'multipane: comparison lifecycle')
  const prepareNativeWorktree = installNativeWorktreeHooks(ctx, comparisons)
  ctx.on?.('workspace/session-unarchiving', ({ sessionId }) => data.run(() =>
    comparisons.noteIndividuallyRestoredMember(sessionId).catch(error => {
      console.warn('[请外援] 暂时无法保存子会话的侧栏显示状态：', errorMessage(error))
    })))
  ctx.effect(() => data.run(() => {
    const logError = (error: unknown) => console.warn('[请外援] 会话永久删除尚未完成：', errorMessage(error))
    void sessionDeletion.resume(logError).catch(logError)
      .then(() => workbenchDeletion.resume(logError)).catch(logError)
  }), 'multipane: resume confirmed session deletions')
  if (ctx.inject) ctx.inject(['tools'], scope => registerComparisonTools(scope, comparisons))
  else if (ctx.get?.('tools')) registerComparisonTools(ctx, comparisons)
  const handlers = createSessionManagementHandlers(comparisons, sessionDeletion, workbenchDeletion)
  handlers.set('native.worktree.prepare', async (p) => {
    const sessionId = requireSessionId(p, 'sessionId')
    const cwd = await comparisons.native.readSessionDirectory(sessionId)
    return {restored: await prepareNativeWorktree(sessionId, cwd)}
  })
  for (const [method, handler] of createComparisonHandlers(comparisons, {
    requireWorkbenchWorktrees: true, directWorktreeCleanupOnly: true, isolateNextRound: dshWorkbenchAdoption.isolateNextRound,
  })) {
    handlers.set(method, p => {
      if (Array.isArray(p.admittingSessionIds) && p.admittingSessionIds.length) {
        const hints = p.admittingSessionIds.slice(0, 64)
        const ids = hints.flatMap(sessionId => {
          try { return [requireSessionId({sessionId}, 'sessionId')] } catch { return [] }
        })
        return comparisons.native.withNativePromptHints(ids, () => handler(p))
      }
      return handler(p)
    })
  }
  const handler = createWorkbenchHttpHandler(handlers, {
    allowWhitespaceBody: true,
    authorize: request => ctx.connection.requestRejection(request) === undefined,
    mapError: mapDshHostError,
  })
  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix', path: WORKBENCH_API_PREFIX, handler: (request, response) => data.run(() => handler(request, response)),
  }), 'dsh-multipane: api')
}
