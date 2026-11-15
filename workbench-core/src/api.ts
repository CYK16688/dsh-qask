import { ComparisonService, ComparisonError } from './comparison.js'

function requireString(payload: Record<string, unknown>, key: string): string {
  const value = payload[key]
  if (typeof value !== 'string' || value.trim() === '') {
    throw new ComparisonError('bad-request', 'missing or invalid "' + key + '"')
  }
  return value
}

function requireSessionId(payload: Record<string, unknown>, key: string): string {
  const value = requireString(payload, key)
  if (value === '.' || value === '..' || /[\\/:*?"<>|\u0000-\u001f]/.test(value)) {
    throw new ComparisonError('bad-request', 'invalid "' + key + '"')
  }
  return value
}

function optionalString(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key]
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') {
    throw new ComparisonError('bad-request', '"' + key + '" must be a string')
  }
  return value
}


export function createComparisonHandlers(comparisons: ComparisonService) {
  const handlers = new Map<string, (payload: Record<string, unknown>) => Promise<unknown>>()
  handlers.set('comparison.prepare', p => comparisons.prepare(requireString(p, 'sourceSessionId'), p.nativeWorkbench === true))
  handlers.set('comparison.projects', () => comparisons.projects())
  handlers.set('comparison.standalone.prepare', p => comparisons.prepareStandalone(optionalString(p, 'cwd'),
    optionalString(p, 'contextSessionId'), p.layoutManaged === true, p.nativeWorkbench === true))
  handlers.set('comparison.standalone.open', p => comparisons.openStandalone(p as unknown as import('./comparison-types.js').ComparisonStandaloneStart))
  handlers.set('comparison.layout.model.select', p => comparisons.selectLayoutModel(requireString(p, 'sessionId'), p.selection))
  handlers.set('comparison.task.model.get', p => comparisons.readTaskModel(requireString(p, 'sessionId')))
  handlers.set('comparison.task.model.select', p => comparisons.selectTaskModel(requireString(p, 'sessionId'), p.selection))
  handlers.set('comparison.settings.get', () => comparisons.settings())
  handlers.set('comparison.settings.save', p => comparisons.saveSettings(p.settings, p.layoutModelChanges))
  handlers.set('comparison.start', p => comparisons.start(p as unknown as import('./comparison-types.js').ComparisonStart))
  handlers.set('comparison.get', p => comparisons.get(requireString(p, 'runId'), true))
  handlers.set('comparison.git.status', p => comparisons.gitStatus(requireString(p, 'runId')))
  handlers.set('comparison.git.inspect', p => comparisons.inspectGit(requireString(p, 'cwd')))
  handlers.set('comparison.git.initial.preview', p => comparisons.previewInitialGit(requireString(p, 'cwd')))
  handlers.set('comparison.git.initial.commit', p => comparisons.commitInitialGit(requireString(p, 'cwd'), requireString(p, 'fingerprint'), p.paths))
  handlers.set('comparison.git.launch', p => comparisons.resumeGitLaunch(requireString(p, 'runId'), p.chatOnly === true))
  handlers.set('comparison.git.merge.preview', p => comparisons.previewMerge(requireString(p, 'runId'), optionalString(p, 'targetBranch')))
  handlers.set('comparison.git.merge.apply', p => comparisons.applyMerge(requireString(p, 'runId'), requireString(p, 'fingerprint'), optionalString(p, 'targetBranch')))
  handlers.set('comparison.worktree.list', p => comparisons.worktreeOptions(requireString(p, 'runId')))
  handlers.set('comparison.worktree.set', p => comparisons.setWorktree(requireString(p, 'runId'), requireString(p, 'routeId'), p.workspace))
  handlers.set('comparison.list', p => comparisons.list(p.entry === 'standalone' ? '' : requireString(p, 'sourceSessionId'), p.entry === 'standalone' ? 'standalone' : undefined))
  handlers.set('comparison.workbenches', p => comparisons.workbenches(optionalString(p, 'cwd'), optionalString(p, 'sessionId'), p.includePending === true))
  handlers.set('comparison.workbench.rename', p => comparisons.renameWorkbench(requireString(p, 'runId'), p.title))
  handlers.set('comparison.workbench.window.add', p => comparisons.addWorkbenchWindow(requireString(p, 'runId'), requireString(p, 'clientRequestId')))
  handlers.set('comparison.workbench.window.detach', p => comparisons.setWorkbenchWindowAttached(requireString(p, 'runId'), requireString(p, 'routeId'), false))
  handlers.set('comparison.workbench.window.attach', p => comparisons.setWorkbenchWindowAttached(requireString(p, 'runId'), requireString(p, 'routeId'), true))
  handlers.set('comparison.workbench.resize', p => comparisons.resizeWorkbench(requireString(p, 'runId'), p.layout, p.windowIds, p.removeIds))
  handlers.set('comparison.notifications', p => comparisons.notifications(requireString(p, 'sourceSessionId'), optionalString(p, 'since')))
  handlers.set('comparison.dispatch', p => comparisons.dispatch(requireString(p, 'runId'), requireString(p, 'routeId'), p.receipts as string[]))
  handlers.set('comparison.retry', p => comparisons.retry(requireString(p, 'runId'), optionalString(p, 'routeId'), p.fromBaseline === true))
  handlers.set('comparison.followup', p => comparisons.followup(requireString(p, 'runId'), p as any))
  handlers.set('comparison.followup.check', p => comparisons.checkFollowup(requireString(p, 'runId'), p.routeIds))
  handlers.set('comparison.followup.reserve', p => comparisons.reserveFollowup(requireString(p, 'runId'), p as any))
  handlers.set('comparison.followup.retry', p => comparisons.retryBroadcastTarget(requireString(p, 'runId'), requireString(p, 'broadcastId'),
    requireString(p, 'routeId'), requireString(p, 'dispatchId'), p.attachmentReceipts, optionalString(p, 'uploadError')))
  handlers.set('comparison.selection.cleanup.preview', p => comparisons.previewSelectionCleanup(requireString(p, 'runId'), requireString(p, 'routeId')))
  handlers.set('comparison.select', p => comparisons.select(requireString(p, 'runId'), requireString(p, 'routeId'), optionalString(p, 'resultId'),
    p.continueCurrent === true, optionalString(p, 'cleanupFingerprint')))
  handlers.set('comparison.task.adoption.preview', p => comparisons.previewTaskAdoption(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId')))
  handlers.set('comparison.task.adoption.confirm', p => comparisons.confirmTaskAdoption(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId'), requireString(p, 'fingerprint'), optionalString(p, 'cleanupFingerprint')))
  handlers.set('comparison.task.adoption.cleanup.preview', p => comparisons.previewTaskAdoptionCleanup(requireString(p, 'runId')))
  handlers.set('comparison.task.adoption.cleanup.confirm', p => comparisons.confirmTaskAdoptionCleanup(requireString(p, 'runId'), requireString(p, 'fingerprint')))
  handlers.set('comparison.implement', p => comparisons.implement(requireString(p, 'runId'), requireString(p, 'routeId')))
  handlers.set('comparison.implementation.prepare', p => comparisons.prepareImplementation(requireString(p, 'runId'),
    requireString(p, 'routeId'), requireString(p, 'sessionId'), requireString(p, 'decisionId'), p.initialCommit))
  handlers.set('comparison.implementation.start', p => comparisons.startImplementation(requireString(p, 'runId'),
    requireString(p, 'routeId'), requireString(p, 'sessionId'), requireString(p, 'decisionId'), p.initialCommit))
  handlers.set('comparison.mode', p => comparisons.setTaskMode(requireString(p, 'runId'), requireString(p, 'routeId'), p.mode, p.remember === true))
  handlers.set('comparison.cancel', p => comparisons.cancel(requireString(p, 'runId'), optionalString(p, 'routeId'), optionalString(p, 'dispatchId')))
  handlers.set('comparison.dismiss', p => comparisons.dismiss(requireString(p, 'runId')))
  handlers.set('comparison.unselect', p => comparisons.unselect(requireString(p, 'runId')))
  handlers.set('comparison.restore', p => comparisons.restore(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId'), p.createWorktree === true))
  handlers.set('comparison.application.preview', p => comparisons.previewApplication(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId'), p.toMainline === true))
  handlers.set('comparison.application.apply', p => comparisons.applyApplication(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'resultId'), requireString(p, 'fingerprint'), p.toMainline === true))
  handlers.set('comparison.application.recheck', p => comparisons.recheckApplication(requireString(p, 'runId')))
  handlers.set('comparison.cleanup.preview', p => comparisons.previewCleanup(requireString(p, 'runId')))
  handlers.set('comparison.cleanup.apply', p => comparisons.cleanup(requireString(p, 'runId'), requireString(p, 'fingerprint')))
  handlers.set('comparison.cleanup.restore', p => comparisons.restoreCleaned(requireString(p, 'runId'), requireString(p, 'routeId'), optionalString(p, 'fingerprint')))
  handlers.set('comparison.cleanup.purge', p => comparisons.purgeCleaned(requireString(p, 'runId'), requireString(p, 'routeId'), requireString(p, 'fingerprint')))
  return handlers
}

/** JSON transport only. Authentication remains the host adapter's responsibility. */
export function createComparisonHttpHandler(comparisons: ComparisonService) {
  const handlers = createComparisonHandlers(comparisons)
  return async (req: AsyncIterable<string | Uint8Array> & {method?: string; url?: string},
    res: {writeHead(status: number, headers: Record<string, string>): unknown; end(body: string): unknown}) => {
    const reply = (status: number, value: unknown) => {
      res.writeHead(status, {'content-type': 'application/json; charset=utf-8'})
      res.end(JSON.stringify(value))
    }
    try {
      if (req.method !== 'POST') throw new ComparisonError('method-error', 'POST only', 405)
      const prefix = '/multipane/api/'
      const path = new URL(req.url ?? '/', 'http://workbench.internal').pathname
      const handler = path.startsWith(prefix) ? handlers.get(path.slice(prefix.length)) : undefined
      if (!handler) throw new ComparisonError('not-found', 'unknown method', 404)
      const chunks: Buffer[] = []
      let size = 0
      for await (const chunk of req) {
        const bytes = Buffer.from(chunk)
        size += bytes.length
        if (size > 1 << 20) throw new ComparisonError('too-large', 'request body too large', 413)
        chunks.push(bytes)
      }
      let payload: unknown
      try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') }
      catch { throw new ComparisonError('bad-request', 'request body is not valid JSON') }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new ComparisonError('bad-request', 'request body must be a JSON object')
      reply(200, {ok: true, value: await handler(payload as Record<string, unknown>)})
    } catch (error) {
      reply(error instanceof ComparisonError ? error.status : 500, {ok: false, error: {
        code: error instanceof ComparisonError ? error.code : 'internal',
        message: error instanceof Error ? error.message : String(error),
      }})
    }
  }
}
