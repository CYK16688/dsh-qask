import { createHash } from 'node:crypto'
import type { ComparisonRun } from './comparison-types.js'
import { within } from './comparison-validation.js'

export type DirectCleanupSelection = {routeId: string; worktreeId?: string; fingerprint: string}
export type DismissCleanupSelection = {routeId: string; worktreeId?: string; fingerprint: string; branchFingerprint?: string; branchOnly?: true}
export type IntegrationAlternativeScope = {routeId: string; before: string; after?: string}
export type AdoptionAlternativeScope = {routeId: string; sourceSessionId: string; decisionId?: string; recheck?: true;
  integration?: {before: string; after: string; continuedSessionId?: string}}
export type CleanupAlternativeScope = IntegrationAlternativeScope | AdoptionAlternativeScope

export const directCleanupKey = ({routeId, worktreeId}: Pick<DirectCleanupSelection, 'routeId' | 'worktreeId'>) => JSON.stringify([routeId, worktreeId])
export const windowCleanupId = (runId: string, routeId: string) => `run:${runId}:window:${routeId}`
export const retainedCleanupId = (runId: string, worktreeId: string) => `run:${runId}:old:${worktreeId}`
export const gitCleanupPrefix = 'git-worktree:'
export const gitCleanupId = (path: string) => gitCleanupPrefix + createHash('sha256').update(path).digest('hex')
export function scopedCheckoutFingerprint(runId: string, routeId: string, fingerprint: string, alternative?: CleanupAlternativeScope): string {
  if (!alternative) return fingerprint
  const [operation, binding] = 'sourceSessionId' in alternative
    ? alternative.recheck
      ? ['adoption-rechecked-worktree', [alternative.sourceSessionId, alternative.decisionId, alternative.integration]]
      : ['adoption-alternative-worktree', alternative.sourceSessionId]
    : ['integration-alternative-worktree', alternative.before]
  return createHash('sha256').update(JSON.stringify([
    operation, runId, routeId, alternative.routeId, binding, fingerprint,
  ])).digest('hex')
}
export function recheckedBranchOnlyFingerprint(runId: string, routeId: string, fingerprint: string, scope?: AdoptionAlternativeScope): string {
  if (!scope) return createHash('sha256').update(JSON.stringify(['dismiss-rechecked-branch-only', runId, routeId, fingerprint])).digest('hex')
  return createHash('sha256').update(JSON.stringify([
    'adoption-rechecked-branch-only', scopedCheckoutFingerprint(runId, routeId, fingerprint, scope),
  ])).digest('hex')
}
export function projectCleanupScope(directory: string, root: string | undefined) {
  return (source: string, repository?: string) => within(directory, source) || Boolean(root && repository === root)
}
export function inProjectCleanup(run: ComparisonRun, containsProject: ReturnType<typeof projectCleanupScope>) {
  return !run.workbenchDeletion && run.nativeWorkbench && containsProject(run.sourceCwd, run.mergeTarget?.cwd ??
    run.routes.find(route => route.allocatedWorktree?.linked?.repoRoot)?.allocatedWorktree?.linked?.repoRoot)
}
