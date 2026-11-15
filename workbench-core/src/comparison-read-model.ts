/** Read-model projections for the workbench sidebar/history. Kept separate from
 * comparison.ts (stateful orchestration) so the list/group projection can evolve on its own.
 * All persistence and native reads are injected via the narrow context below. */
import { realpath } from 'node:fs/promises'
import type { ComparisonDatabase } from './comparison-store.js'
import type { ComparisonRun, WorkbenchGroup } from './comparison-types.js'
import { ownsSession, workbenchMembers, workbenchGroup, workbenchTitleLine, workbenchWorkspaceId,
  activeSourceWorkbench, waitingForWorkbenchPreparation } from './comparison-helpers.js'
import type { ComparisonNative } from './host.js'

export interface ReadModelContext {
  store: { read(): Promise<ComparisonDatabase> }
  native: Pick<ComparisonNative, 'readOwnEvents' | 'allowComparisonSource'>
  /** Archived session ids, from the host registry. */
  archivedSessionIds(): ReadonlySet<string>
  /** Title resolver for a source session (may return undefined). */
  sessionTitle(sessionId: string): string | undefined
  /** Registered workspace id per absolute project path. */
  workspaceProjects(): Promise<Map<string, string>>
  /** Whether the workbench has a native conversation (may consult the store/native). */
  workbenchConversation(run: ComparisonRun): Promise<boolean>
  /** Pre-resolved project directory for filtering (undefined = all projects). */
  directory?: string
  /** Gate that waits for pending conversation writes to settle. */
  conversationSettled(): Promise<void>
}

export interface ComparisonListEntry {
  id: string; entry: ComparisonRun['entry']; nativeWorkbench?: boolean; layout?: ComparisonRun['layout'];
  sourceSessionId: string; sourceCwd: string; dismissedAt?: string; question?: string; createdAt: string;
  phase: ComparisonRun['phase']; selectedRouteId?: string
}

export async function listWorkbenches(ctx: ReadModelContext, sourceSessionId: string, entry?: 'standalone', includeDrafts = false): Promise<{
  runs: ComparisonListEntry[]; continuationSessionId?: string; continuationRunId?: string
}> {
  if (!includeDrafts) await ctx.conversationSettled()
  const db = await ctx.store.read()
  const parent = db.runs.find(r => r.routes.some(c => ownsSession(c, sourceSessionId)))
  const taskId = parent?.taskId ?? sourceSessionId
  const related = db.runs.filter(r => entry === 'standalone' ? r.entry === 'standalone' : r.entry !== 'standalone' && (r.taskId === taskId || r.sourceSessionId === sourceSessionId))
  const published = includeDrafts ? related : (await Promise.all(related.map(async run =>
    await ctx.workbenchConversation(run) ? run : undefined))).filter((run): run is ComparisonRun => run !== undefined)
  return {
    runs: published.reverse().map(r => ({id: r.id, entry: r.entry, nativeWorkbench: r.nativeWorkbench,
      layout: r.layout, sourceSessionId: r.sourceSessionId, sourceCwd: r.sourceCwd, dismissedAt: r.dismissedAt,
      question: r.question, createdAt: r.createdAt, phase: r.phase, selectedRouteId: r.selection?.routeId})),
    continuationSessionId: db.continuations[taskId]?.sessionId, continuationRunId: db.continuations[taskId]?.runId,
  }
}

export async function listWorkbenchGroups(ctx: ReadModelContext, cwd?: string, sessionId?: string, includePending = false): Promise<WorkbenchGroup[]> {
  await ctx.conversationSettled()
  const directory = ctx.directory
  const canonicalDirectory = directory ? await realpath(directory).catch(() => directory) : undefined
  const memberId = sessionId === undefined ? undefined : (typeof sessionId === 'string' && sessionId.length <= 240 ? sessionId : undefined)
  const archived = ctx.archivedSessionIds()
  const sourceTitles = new Map<string, string | undefined>()
  const projects = await ctx.workspaceProjects()
  const workspaceIds = new Map<string, string | undefined>()
  const groups: WorkbenchGroup[] = []
  for (const run of (await ctx.store.read()).runs) {
    if (directory && run.sourceCwd !== directory && run.sourceCwd !== canonicalDirectory) continue
    const members = workbenchMembers(run, archived)
    if (memberId && !members.some(member => member.sessionId === memberId)) continue
    const hasConversation = await ctx.workbenchConversation(run)
    const pendingPreparation = includePending && !hasConversation && Boolean(memberId) && activeSourceWorkbench(run, memberId!) &&
      waitingForWorkbenchPreparation(run)
    if (!hasConversation && !pendingPreparation) continue
    if (run.entry !== 'standalone' && !run.workbenchName && !sourceTitles.has(run.sourceSessionId)) {
      const title = ctx.sessionTitle(run.sourceSessionId)
      sourceTitles.set(run.sourceSessionId, workbenchTitleLine(title) || undefined)
    }
    if (!workspaceIds.has(run.sourceCwd)) {
      workspaceIds.set(run.sourceCwd, await workbenchWorkspaceId(run.sourceCwd, projects))
    }
    groups.push(workbenchGroup(run, members, {sourceTitle: sourceTitles.get(run.sourceSessionId), workspaceId: workspaceIds.get(run.sourceCwd),
      ...(pendingPreparation ? {pendingPreparation: true} : {})}))
  }
  return groups.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt))
}