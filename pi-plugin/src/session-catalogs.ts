import { opendir, realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import type { BroadcastFileReference, BroadcastSkill } from '../../workbench-ui/src/broadcast-suggestions.js'

const namePattern = /^[\p{L}\p{N}_-]{1,64}$/u
const explicitSkill = /(?:^|\s)\/skill:([\p{L}\p{N}_-]{1,64})(?=$|[\s。，；：！？,;!?])/gu
const displayLimit = 80
const maxDirectories = 32
const maxEntries = 2500
const blockedDirectories = new Set(['.git', '.worktrees', '.dsh'])

export interface PiSkillReference extends BroadcastSkill {
  path: string
}

export function pathInside(root: string, path: string) {
  const difference = relative(root, path)
  return difference !== '..' && !difference.startsWith('..' + sep) && !isAbsolute(difference)
}

export async function verifiedDirectory(cwd: string) {
  const actual = await realpath(cwd).catch(() => undefined)
  if (actual !== cwd || !(await stat(actual).catch(() => undefined))?.isDirectory()) {
    throw new Error('当前工作目录不可用。')
  }
  return actual
}

function matchesPathQuery(part: string) {
  return part !== '.' && part !== '..' && !blockedDirectories.has(part.toLowerCase()) &&
    !/[\u0000-\u001f\u007f-\u009f"\\]/u.test(part)
}

export async function listSessionFileReferences(cwd: string, query: string, signal: AbortSignal): Promise<BroadcastFileReference[]> {
  if (query.length > 240 || query.startsWith('/') || !query.split('/').every(matchesPathQuery)) return []
  const root = await verifiedDirectory(cwd)
  const parts = query.split('/')
  const prefix = parts.slice(0, -1).join('/')
  const match = parts.at(-1)!.toLowerCase()
  const base = resolve(root, prefix)
  if (!pathInside(root, base) || await realpath(base).catch(() => undefined) !== base) return []
  let scanned = 0
  const folders = [{ path: base, depth: 0 }]
  const matches: BroadcastFileReference[] = []
  for (const { path, depth } of folders) {
    signal.throwIfAborted()
    if (scanned >= maxEntries) break
    if (await realpath(path).catch(() => undefined) !== path) continue
    const handle = await opendir(path).catch(() => undefined)
    if (!handle) continue
    for await (const entry of handle) {
      signal.throwIfAborted()
      if (++scanned > maxEntries) break
      if (!matchesPathQuery(entry.name) || (!match.startsWith('.') && entry.name.startsWith('.'))) continue
      const fullPath = resolve(path, entry.name)
      const directory = entry.isDirectory()
      if (!directory && !entry.isFile()) continue
      if (entry.name.toLowerCase().includes(match) && matches.length < maxEntries) {
        const reference = relative(root, fullPath).split(sep).join('/')
        if (reference.length <= 240) matches.push({ path: reference, kind: directory ? 'directory' : 'file' })
      }
      if (directory && match && depth < 2 && folders.length < maxDirectories && entry.name !== 'node_modules') {
        folders.push({ path: fullPath, depth: depth + 1 })
      }
    }
  }
  return matches.sort((a, b) => a.path.split('/').length - b.path.split('/').length || a.path.localeCompare(b.path))
    .slice(0, displayLimit)
}

export function filterSessionSkills(skills: readonly PiSkillReference[], query: string): BroadcastSkill[] {
  if (query.length > 64 || (query && !namePattern.test(query))) return []
  const requested = query.toLowerCase()
  const matches = new Map<string, BroadcastSkill>()
  for (const { name, description } of skills) {
    if (!namePattern.test(name) || !name.toLowerCase().includes(requested) || matches.has(name)) continue
    matches.set(name, { name, description: description?.slice(0, 240) })
  }
  return [...matches.values()].sort((a, b) => Number(b.name.toLowerCase().startsWith(requested)) -
    Number(a.name.toLowerCase().startsWith(requested)) || a.name.localeCompare(b.name)).slice(0, displayLimit)
}

export function requestedSkillNames(text: string): string[] {
  const names = new Set<string>()
  for (const match of text.matchAll(explicitSkill)) {
    names.add(match[1])
    if (names.size >= 8) break
  }
  return [...names]
}

export function withSkillReferences(text: string, names: string[], skills: readonly PiSkillReference[]): string {
  const found = new Map(skills.map(skill => [skill.name, skill.path]))
  const references = names.flatMap(name => {
    const path = found.get(name)
    return path ? ['- ' + name + ' ' + JSON.stringify(path)] : []
  })
  return references.length
    ? text + '\n\n请先读取并使用明确提到的 Pi 技能说明：\n' + references.join('\n')
    : text
}
