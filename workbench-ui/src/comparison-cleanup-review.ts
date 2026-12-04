import { browserStorage } from './browser-storage.js'
import type { ComparisonCleanupItem, ComparisonDismissCleanupItem, ComparisonDismissCleanupResult,
  ProjectCleanupItem } from '../../workbench-core/src/comparison-types.js'

export type WindowCleanupReview = {
  items?: ComparisonDismissCleanupItem[]
  selections: ReadonlySet<string>
  branchSelections?: ReadonlySet<string>
  results?: ComparisonDismissCleanupResult[]
  error?: string
}

type AdoptionCleanupOperation = { routeId: string; deleteBranch: boolean; directoryDone?: boolean }
export type AdoptionCleanupPlan = {
  routeId: string
  decisionId: string
  operations: AdoptionCleanupOperation[]
  afterMerge?: boolean
  mergeFingerprint?: string
  integrationId?: string
}

export function loadAdoptionCleanup(runId: string): AdoptionCleanupPlan | undefined {
  try {
    const raw = browserStorage()?.getItem('qask:adoption-cleanup:' + runId)
    const plan = raw && JSON.parse(raw) as AdoptionCleanupPlan
    if (plan && typeof plan.routeId === 'string' && typeof plan.decisionId === 'string' &&
        Array.isArray(plan.operations) && plan.operations.length && plan.operations.every(item =>
          typeof item?.routeId === 'string' && typeof item.deleteBranch === 'boolean')) return plan
  } catch { /* A damaged local draft cannot authorize cleanup. */ }
}

export function remainingAdoptionCleanup(plan: AdoptionCleanupPlan, outcomes: readonly {
  routeId: string; directoryRemoved?: boolean; branchDeleted?: boolean
}[]): AdoptionCleanupPlan {
  const operations = plan.operations.flatMap(operation => {
    const outcome = outcomes.find(item => item.routeId === operation.routeId)
    if (!outcome?.directoryRemoved) return [operation]
    if (!operation.deleteBranch || outcome.branchDeleted) return []
    return [operation.directoryDone ? operation : { ...operation, directoryDone: true }]
  })
  return operations.length === plan.operations.length && operations.every((item, index) => item === plan.operations[index])
    ? plan : { ...plan, operations }
}
export type EndComparisonReview = WindowCleanupReview & { runId: string; ending?: boolean }
export function endCleanupItemKey(item: { routeId: string; worktreeId?: string }): string {
  return item.worktreeId ?? item.routeId
}
export function canSelectEndCleanup(item: ComparisonDismissCleanupItem): boolean {
  return Boolean(!item.directoryRemoved && item.canRemove && item.fingerprint)
}
export function canSelectWindowBranch(item: ComparisonDismissCleanupItem): boolean {
  return Boolean(item.branchDeleted !== true && item.canDeleteBranch && item.fingerprint && item.branchFingerprint)
}
export function selectedWindowCleanupItems(review: WindowCleanupReview): ComparisonDismissCleanupItem[] {
  return (review.items ?? []).filter(item => canSelectEndCleanup(item) && review.selections.has(endCleanupItemKey(item)))
}
export function chooseWindowCleanupItems(review: WindowCleanupReview, keys: string[], checked: boolean,
  operation: 'directory' | 'branch' = 'directory'): WindowCleanupReview {
  const selections = new Set(review.selections)
  const branchSelections = new Set(review.branchSelections)
  for (const item of review.items ?? []) {
    const key = endCleanupItemKey(item)
    if (!keys.includes(key)) continue
    if (operation === 'directory') {
      if (checked && canSelectEndCleanup(item)) selections.add(key)
      else if (!checked && !item.directoryRemoved) {
        selections.delete(key)
        branchSelections.delete(key)
      }
    } else if (checked && canSelectWindowBranch(item) && (item.directoryRemoved || selections.has(key))) branchSelections.add(key)
    else branchSelections.delete(key)
  }
  return { ...review, selections, ...(review.branchSelections && { branchSelections }) }
}
export function approvedWindowCleanupItems(review: WindowCleanupReview) {
  return (review.items ?? []).flatMap(item => {
    const key = endCleanupItemKey(item)
    const directory = canSelectEndCleanup(item) && review.selections.has(key)
    const branch = canSelectWindowBranch(item) && (review.branchSelections?.has(key) ?? directory)
    if (!directory && !(item.directoryRemoved && branch)) return []
    return [{ routeId: item.routeId, ...(item.worktreeId && {worktreeId: item.worktreeId}), fingerprint: item.fingerprint!,
      ...(branch && { branchFingerprint: item.branchFingerprint }),
      ...(item.directoryRemoved && { branchOnly: true as const }) }]
  })
}
export function hasWindowCleanupSelection(review?: WindowCleanupReview): boolean {
  return Boolean(review && approvedWindowCleanupItems(review).length)
}
export function cleanupItemId(item: ComparisonCleanupItem): string {
  return isProjectCleanupEntry(item) ? item.id : item.worktreeId ?? item.routeId
}
export function isProjectCleanupEntry(item: ComparisonCleanupItem): item is ProjectCleanupItem {
  return 'id' in item && typeof item.id === 'string' && 'state' in item &&
    (item.state === 'detached' || item.state === 'retained' || item.state === 'recycled' || item.state === 'git')
}
