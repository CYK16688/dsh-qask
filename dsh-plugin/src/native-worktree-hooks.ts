import { AsyncLocalStorage } from 'node:async_hooks'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import type { ComparisonService } from './comparison.js'
import { wrapNativeWorktreeMethod } from './comparison-native.js'
import type { AgentFace, SessionFace, MultipaneHostContext } from './host-context.js'

function committedCwd(ctx: MultipaneHostContext, session: SessionFace | undefined, agent?: AgentFace): string | undefined {
  if (session === undefined) return undefined
  try {
    const directories = agent?.ctx?.get?.('workingDirectory') ?? ctx.get?.('workingDirectory')
    const current: unknown = directories?.get?.(session)
    return typeof current === 'string' && isAbsolute(current) ? current : undefined
  } catch {
    return undefined
  }
}

export function installNativeWorktreeHooks(ctx: MultipaneHostContext, comparisons: ComparisonService) {
  const controller = () => ctx.sessionController ?? ctx.get?.('sessionController')
  comparisons.native.setNativePromptAdmissionCheck(() => false)
  ctx.effect(() => {
    const dispose = wrapNativeWorktreeMethod(controller(), 'prompt', ([request], next) => {
      const sessionId = (request as {sessionId?: unknown} | undefined)?.sessionId
      return typeof sessionId === 'string' ? comparisons.native.withNativePrompt(sessionId, next) : next()
    })
    if (!dispose) return
    comparisons.native.setNativePromptAdmissionCheck(() => dispose.isInstalledOn(controller()))
    return () => {
      comparisons.native.setNativePromptAdmissionCheck(() => false)
      dispose()
    }
  }, 'multipane: native prompt admission')
  async function prepareNativeWorktree(sessionId: string | undefined, cwd: string | undefined, signal?: AbortSignal) {
    signal?.throwIfAborted()
    if (!cwd || (sessionId && ctx.get?.('workspaceRegistry')?.archivedSessionIds?.includes(sessionId))) return false
    const directoryExists = () => stat(cwd).then(info => info.isDirectory(), () => false)
    if (await directoryExists()) return false
    return comparisons.store.data.run(() => comparisons.withWorktreeContinuation(cwd, async () => {
      signal?.throwIfAborted()
      return directoryExists()
    }, true))
  }
  const fileCandidateSession = new AsyncLocalStorage<string>()
  ctx.inject?.(['sessionFileReferences'], scope => {
    scope.effect(() => wrapNativeWorktreeMethod(scope.get('sessionFileReferences'), 'list', ([candidate], next) => {
      const agent = candidate as AgentFace | undefined
      const sessionId = agent?.session?.header.id
      return sessionId ? fileCandidateSession.run(sessionId, next) : next()
    }), 'multipane: resume worktree for native file candidates')
  })
  ctx.on?.('working-directory/access', async ({ agent, path, signal }, next) => {
    if (path !== null) return next()
    const cwd = committedCwd(ctx, agent.session, agent)
    if (!cwd) return next()
    // The native skill catalog prewarms while opening history. Only a running
    // turn, an actual file candidate query or an explicit composer request can
    // recreate a checkout.
    const id = agent.session.header.id
    const archived = id && ctx.get?.('workspaceRegistry')?.archivedSessionIds?.includes(id)
    const shouldRestore = !archived && (agent.status === 'running' || Boolean(id && fileCandidateSession.getStore() === id))
    signal.throwIfAborted()
    return comparisons.store.data.run(() => comparisons.withWorktreeContinuation(cwd, () => {
      signal.throwIfAborted()
      return next()
    }, shouldRestore))
  })
  return prepareNativeWorktree
}
