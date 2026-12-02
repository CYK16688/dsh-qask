import { StringDecoder } from 'node:string_decoder'
import type { ComparisonRoute, ComparisonRun } from './comparison-types.js'
import { liveCheckoutOptions } from './git-checkout.js'
import { runGitText, streamGitOutput } from './safe-git.js'
import { gitWorktreeRoot } from './worktree.js'

interface ChangedFile { path: string; staged: boolean; unstaged: boolean; untracked: boolean; conflict: boolean }
const GIT_STATUS_TIMEOUT_MS = 4_000
interface AvailableGitStatus {
  unavailable?: false
  branch?: string
  commit?: string
  ahead?: number
  behind?: number
  changed: number
  conflicts: number
  files: ChangedFile[]
  includedInTarget?: boolean
  shared?: boolean
}
export type ComparisonGitStatus = AvailableGitStatus | {unavailable: true}

export interface ScopedComparisonGitStatus {
  source: Pick<ComparisonRoute, 'id' | 'sessionId' | 'attempt' | 'cwd' | 'repoRoot' | 'branch'>
  target?: ComparisonRun['mergeTarget']
  sessionIds: string[]
  sessions: Record<string, ComparisonGitStatus>
}

export async function readGitStatus(cwd: string): Promise<ComparisonGitStatus> {
  const status: AvailableGitStatus = { changed: 0, conflicts: 0, files: [] }
  const decoder = new StringDecoder('utf8')
  let pending = ''
  let seenHead = false
  let renameSource = false
  const add = (record: string) => {
    if (renameSource) { renameSource = false; return }
    if (record.startsWith('# branch.head ')) {
      seenHead = true
      const branch = record.slice('# branch.head '.length)
      if (branch !== '(detached)') status.branch = branch
    } else if (record.startsWith('# branch.oid ')) {
      const oid = record.slice('# branch.oid '.length)
      if (/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(oid)) status.commit = oid
    } else if (record.startsWith('# branch.ab ')) {
      const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record)
      if (counts) { status.ahead = Number(counts[1]); status.behind = Number(counts[2]) }
    } else if (/^[12u?] /.test(record)) {
      const kind = record[0]
      const conflict = kind === 'u'
      status.changed++
      if (conflict) status.conflicts++
      if (status.files.length < 60) {
        const pathOffset = kind === '?' ? 1 : kind === '1' ? 8 : kind === '2' ? 9 : 10
        const path = record.split(' ').slice(pathOffset).join(' ')
        status.files.push({path, conflict, untracked: kind === '?',
          staged: !conflict && kind !== '?' && record[2] !== '.', unstaged: !conflict && kind !== '?' && record[3] !== '.'})
      }
      renameSource = kind === '2' // The next NUL record is the previous name of the same file.
    }
  }
  try {
    await streamGitOutput(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], chunk => {
      const records = (pending + decoder.write(chunk)).split('\0')
      pending = records.pop()!
      if (pending.length > 64 * 1024) throw new Error('Unterminated Git status record')
      for (const record of records) add(record)
    }, {...liveCheckoutOptions, timeout: GIT_STATUS_TIMEOUT_MS})
    if (!seenHead || pending || decoder.end() || renameSource) return {unavailable: true}
  } catch { return {unavailable: true} }
  return status
}

export async function comparisonGitStatus(run: ComparisonRun, sharedCheckouts?: ReadonlySet<string>,
  source?: ComparisonRoute, activeOnly = false, includeTarget = true):
  Promise<Record<string, ComparisonGitStatus> | ScopedComparisonGitStatus> {
  const target = run.mergeTarget
  const sourceDirectory = source?.repoRoot ?? source?.cwd
  const targets = run.routes.flatMap(route => {
    if (route.cleanedAt || route.releasedWorktree || !route.cwd || (activeOnly && route.detachedAt)) return []
    const directory = route.repoRoot ?? route.cwd
    return !source || directory === sourceDirectory || directory === target?.cwd ? [{sessionId: route.sessionId, directory}] : []
  })
  const mainline = run.mainline
  if (mainline?.cwd && mainline.phase !== 'unavailable' && (!source || mainline.cwd === sourceDirectory ||
      mainline.cwd === target?.cwd || (run.entry === 'task' && mainline.cwd === run.sourceCwd))) {
    targets.push({sessionId: mainline.sessionId, directory: mainline.cwd})
  }
  const roots = new Map([...new Set(targets.map(target => target.directory))].map(directory =>
    [directory, gitWorktreeRoot(directory, {timeout: GIT_STATUS_TIMEOUT_MS}).catch(() => undefined)]))
  const byDirectory = new Map<string, string[]>()
  const resolvedDirectories = new Map<string, string>()
  const missing: Record<string, ComparisonGitStatus> = {}
  // For the window chooser, identify aliases that share its checkout without scanning the target's files.
  const scopedSessions = new Set<string>()
  const windowOnly = sourceDirectory !== undefined && !includeTarget
  const windowRoot = windowOnly ? await roots.get(sourceDirectory) : undefined
  for (const { sessionId, directory } of targets) {
    const root = await roots.get(directory)
    if (windowOnly && directory !== sourceDirectory && (!windowRoot || root !== windowRoot)) continue
    if (source) scopedSessions.add(sessionId)
    if (!root) {
      // Read failures in a known Git workbench are distinct from a non-Git directory.
      if (target || source) missing[sessionId] = {unavailable: true}
      continue
    }
    resolvedDirectories.set(directory, root)
    const sessions = byDirectory.get(root)
    if (sessions) sessions.push(sessionId)
    else byDirectory.set(root, [sessionId])
  }
  const entries = await Promise.all([...byDirectory].map(async ([directory, sessionIds]) =>
    ({directory, sessionIds, status: await readGitStatus(directory)})))
  // Use the branch actually checked out, including changes made outside the plugin.
  const branches = [...new Set(entries.flatMap(({status}) => !status.unavailable && status.branch ? ['refs/heads/' + status.branch] : []))]
  const included = target?.branch && branches.length
    ? await runGitText(target.cwd, ['for-each-ref', '--merged=refs/heads/' + target.branch,
      '--format=%(refname) %(objectname)', '--', ...branches], {timeout: GIT_STATUS_TIMEOUT_MS})
      .then(output => new Map(output.split('\n').map(line => {
        const [ref, oid] = line.split(' ')
        return [ref, oid] as const
      }))).catch(() => undefined)
    : undefined
  const sessions = {...missing, ...Object.fromEntries(entries.flatMap<readonly [string, ComparisonGitStatus]>(({directory, sessionIds, status: value}) => {
    if (value.unavailable) return sessionIds.map(id => [id, value] as const)
    if (included && value.branch && value.commit) {
      value.includedInTarget = included.get('refs/heads/' + value.branch) === value.commit
    }
    const detachedShare = activeOnly && run.routes.some(route => {
      const path = route.repoRoot ?? route.cwd
      return route.detachedAt && !route.cleanedAt && !route.releasedWorktree && path &&
        (path === directory || resolvedDirectories.get(path) === directory) && !sessionIds.includes(route.sessionId)
    })
    return sessionIds.map(id => [id, { ...value, shared: sessionIds.length > 1 || detachedShare || sharedCheckouts?.has(directory) === true }] as const)
  }))}
  if (!source) return sessions
  const {id, sessionId, attempt, cwd, repoRoot, branch} = source
  return {source: {id, sessionId, attempt, cwd, repoRoot, branch}, target,
    sessionIds: [...scopedSessions], sessions}
}
