import { constants } from 'node:fs'
import { lstat, open, realpath } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { generateUnifiedPatch } from '@earendil-works/pi-coding-agent'
import { withoutCheckoutFilters } from '../../workbench-core/src/git-checkout.js'
import { runGit, runGitText } from '../../workbench-core/src/safe-git.js'
import { pathInside, verifiedDirectory } from './session-catalogs.js'

const statusBytes = 160_000
const patchBytes = 60_000
const maxFiles = 120
const untrackedPreviewCount = 12
const untrackedPreviewBytes = 24_000
const conflicts = new Set(['DD', 'AU', 'UD', 'UA', 'DU', 'AA', 'UU'])
const pathspec = ['--', '.', ':(exclude,top).dsh/multipane', ':(exclude,top).worktrees']

export interface PiSessionChanges {
  cwd: string
  branch?: string
  files: Array<{ path: string; staged: boolean; unstaged: boolean; untracked: boolean; conflict: boolean }>
  patches: Array<{ kind: 'staged' | 'unstaged' | 'untracked'; text: string }>
  truncated: boolean
}

async function boundedGit(cwd: string, args: string[], maxBytes: number) {
  try {
    const stdout = await runGit(cwd, args, { timeout: 4000, maxBytes })
    return { text: stdout.toString('utf8'), truncated: false }
  } catch (error) {
    const result = error as { code?: string; partial?: Buffer }
    if (result.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' || !result.partial) throw error
    return { text: result.partial.toString('utf8'), truncated: true }
  }
}

async function previewUntracked(cwd: string, root: string, path: string) {
  const file = resolve(root, path)
  if (!pathInside(cwd, file) || await realpath(dirname(file)).catch(() => undefined) !== dirname(file)) return
  // NOFOLLOW and NONBLOCK reject symlinks and avoid blocking on a path replaced with a FIFO.
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => undefined)
  if (!handle) return
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.size > untrackedPreviewBytes) return
    const buffer = Buffer.alloc(info.size + 1)
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0)
    const bytes = buffer.subarray(0, bytesRead)
    if (bytesRead !== info.size || bytes.includes(0)) return
    const current = await lstat(file)
    if (current.dev !== info.dev || current.ino !== info.ino || current.ctimeMs !== info.ctimeMs || await realpath(file) !== file) return
    const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
    const display = /[\r\n\t]/u.test(path) ? JSON.stringify(path) : path
    return '--- /dev/null\n+++ b/' + display + '\n' + generateUnifiedPatch(display, '', body).split('\n').slice(2).join('\n')
  } catch { return }
  finally { await handle.close() }
}

/** Read the effective session scope without staging files or invoking checkout filters. */
export async function readSessionChanges(directory: string): Promise<PiSessionChanges> {
  const cwd = await verifiedDirectory(directory)
  const gitRoot = await runGitText(cwd, ['rev-parse', '--show-toplevel'], { timeout: 4000, maxBytes: 8192 })
    .catch(() => undefined)
  if (!gitRoot) throw new Error('当前工作目录不在 Git 工作树中。')
  const root = await realpath(gitRoot)
  if (!pathInside(root, cwd)) throw new Error('无法确认当前工作树。')
  const options = await withoutCheckoutFilters(root)
  const diff = [...options, 'diff', '--no-renames', '--no-ext-diff', '--no-textconv', '--no-color',
    '--no-relative', '--submodule=short', '--ignore-submodules=dirty']
  const [branch, status, staged, unstaged] = await Promise.all([
    runGitText(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD'], { timeout: 4000, maxBytes: 8192 }).catch(() => undefined),
    boundedGit(cwd, [...options, 'status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames',
      '--ignore-submodules=dirty', ...pathspec], statusBytes),
    boundedGit(cwd, [...diff, '--cached', ...pathspec], patchBytes),
    boundedGit(cwd, [...diff, ...pathspec], patchBytes),
  ])
  const records = status.text.split('\0').slice(0, -1)
  const files = records.slice(0, maxFiles).map(record => {
    const code = record.slice(0, 2)
    const untracked = code === '??'
    const conflict = conflicts.has(code)
    return { path: record.slice(3), staged: !untracked && !conflict && code[0] !== ' ',
      unstaged: !untracked && !conflict && code[1] !== ' ', untracked, conflict }
  })
  const untracked = files.filter(file => file.untracked)
  const previews = await Promise.all(untracked.slice(0, untrackedPreviewCount)
    .map(file => previewUntracked(cwd, root, file.path)))
  const availablePreviews = previews.filter(Boolean)
  const untrackedPatch = availablePreviews.join('\n')
  const patches: PiSessionChanges['patches'] = []
  if (staged.text) patches.push({ kind: 'staged', text: staged.text })
  if (unstaged.text) patches.push({ kind: 'unstaged', text: unstaged.text })
  if (untrackedPatch) patches.push({ kind: 'untracked', text: untrackedPatch.slice(0, patchBytes) })
  return { cwd, branch, files, patches, truncated: status.truncated || records.length > maxFiles ||
    staged.truncated || unstaged.truncated || untrackedPatch.length > patchBytes || availablePreviews.length < untracked.length }
}
