import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import type { ComparisonRun } from './comparison-types.js'
import { runGitText } from './safe-git.js'
import { gitWorktreeRoot } from './worktree.js'

const exec = promisify(execFile)

interface ChangedFile { path: string; staged: boolean; unstaged: boolean; untracked: boolean; conflict: boolean }
export interface ComparisonGitStatus {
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

export async function readGitStatus(cwd: string): Promise<ComparisonGitStatus | undefined> {
  const { stdout } = await exec('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', 'status',
    '--porcelain=v2', '--branch', '-z', '--untracked-files=all'], { cwd, timeout: 4000, maxBuffer: 2 * 1024 * 1024 })
    .catch(() => ({ stdout: '' }))
  if (!stdout) return undefined

  const status: ComparisonGitStatus = { changed: 0, conflicts: 0, files: [] }
  const records = stdout.split('\0')
  for (let index = 0; index < records.length; index++) {
    const record = records[index]
    if (record.startsWith('# branch.head ')) {
      const branch = record.slice('# branch.head '.length)
      if (branch !== '(detached)') status.branch = branch
    } else if (record.startsWith('# branch.oid ')) {
      const oid = record.slice('# branch.oid '.length)
      if (/^[a-f0-9]{40,64}$/.test(oid)) status.commit = oid.slice(0, 8)
    } else if (record.startsWith('# branch.ab ')) {
      const counts = /^# branch\.ab \+(\d+) -(\d+)$/.exec(record)
      if (counts) { status.ahead = Number(counts[1]); status.behind = Number(counts[2]) }
    } else if (/^[12u?] /.test(record)) {
      const kind = record[0]
      const pathOffset = kind === '?' ? 1 : kind === '1' ? 8 : kind === '2' ? 9 : 10
      const path = record.split(' ').slice(pathOffset).join(' ')
      const conflict = kind === 'u'
      status.changed++
      if (conflict) status.conflicts++
      if (status.files.length < 60) status.files.push({ path, conflict, untracked: kind === '?',
        staged: !conflict && kind !== '?' && record[2] !== '.', unstaged: !conflict && kind !== '?' && record[3] !== '.' })
      if (kind === '2') index++ // The next NUL record is the previous name of the same file.
    }
  }
  return status
}

export async function comparisonGitStatus(run: ComparisonRun, sharedCheckouts?: ReadonlySet<string>): Promise<Record<string, ComparisonGitStatus>> {
  const targets = run.routes.flatMap(route => !route.cleanedAt && !route.releasedWorktree && route.cwd
    ? [{ sessionId: route.sessionId, directory: route.repoRoot ?? route.cwd }] : [])
  if (run.mainline?.cwd && run.mainline.phase !== 'unavailable') {
    targets.push({ sessionId: run.mainline.sessionId, directory: run.mainline.cwd })
  }
  const roots = new Map([...new Set(targets.map(target => target.directory))].map(directory =>
    [directory, gitWorktreeRoot(directory).catch(() => undefined)]))
  const byDirectory = new Map<string, string[]>()
  for (const { sessionId, directory } of targets) {
    const root = await roots.get(directory)
    if (!root) continue
    const sessions = byDirectory.get(root)
    if (sessions) sessions.push(sessionId)
    else byDirectory.set(root, [sessionId])
  }
  const entries = await Promise.all([...byDirectory].map(async ([directory, sessionIds]) =>
    ({directory, sessionIds, status: await readGitStatus(directory)})))
  // Use the branch actually checked out, including changes made outside the plugin.
  const target = run.mergeTarget
  const branches = [...new Set(entries.flatMap(({status}) => status?.branch ? ['refs/heads/' + status.branch] : []))]
  const included = target?.branch && branches.length
    ? await runGitText(target.cwd, ['for-each-ref', '--merged=refs/heads/' + target.branch,
      '--format=%(refname) %(objectname)', '--', ...branches], { timeout: 4000 })
      .then(output => new Map(output.split('\n').map(line => {
        const [ref, oid] = line.split(' ')
        return [ref, oid] as const
      }))).catch(() => undefined)
    : undefined
  return Object.fromEntries(entries.flatMap(({directory, sessionIds, status: value}) => {
    if (included && value?.branch && value.commit) {
      value.includedInTarget = included.get('refs/heads/' + value.branch)?.startsWith(value.commit) ?? false
    }
    return value ? sessionIds.map(id => [id, { ...value, shared: sessionIds.length > 1 || sharedCheckouts?.has(directory) === true }] as const) : []
  }))
}
