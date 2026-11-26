import { runGit, runGitWithCode } from './safe-git.js'

const attributes = ['text', 'eol', 'crlf', 'filter', 'working-tree-encoding', 'ident'] as const
type Attributes = Record<typeof attributes[number], string>

export const liveCheckoutOptions = { includeUserConfig: true, honorCheckoutConfig: true }

async function config(root: string, pattern: string, namesOnly = false): Promise<string[]> {
  const flags = namesOnly ? ['--name-only'] : []
  const { stdout, code } = await runGitWithCode(root,
    ['config', '--null', ...flags, '--get-regexp', pattern], liveCheckoutOptions)
  if (code === 1) return []
  if (code !== 0) throw new Error('无法读取工作树的 Git 配置。')
  return stdout.toString('utf8').split('\0').slice(0, -1)
}

export async function readCheckoutPolicy(root: string, paths: string[]) {
  const [settings, raw] = await Promise.all([
    config(root, '^core\\.(autocrlf|eol|attributesfile)$'),
    paths.length ? runGit(root, ['check-attr', '-z', '--stdin', ...attributes], {
      ...liveCheckoutOptions, input: paths.join('\0') + '\0',
    }) : Buffer.alloc(0),
  ])
  const configured = new Map(settings.map(entry => {
    const separator = entry.indexOf('\n')
    return separator < 0 ? [entry, 'true'] : [entry.slice(0, separator), entry.slice(separator + 1)]
  }))
  const values = raw.toString('utf8').split('\0').slice(0, -1)
  const files = new Map<string, Attributes>()
  for (let i = 0; i < values.length; i += 3) {
    const [path, key, value] = values.slice(i, i + 3)
    const entry = files.get(path) ?? {} as Attributes
    entry[key as keyof Attributes] = value
    files.set(path, entry)
  }
  if (files.size !== paths.length || [...files.values()].some(entry => attributes.some(key => entry[key] === undefined))) {
    throw new Error('无法读取工作树的 Git 文件属性。')
  }
  const autocrlf = configured.get('core.autocrlf')?.toLowerCase()
  const auto = autocrlf !== undefined && /^(true|yes|on|1|input)$/.test(autocrlf)
  function normalizes(path: string): boolean {
    const entry = files.get(path)
    if (!entry || entry.filter !== 'unspecified' && entry.filter !== 'unset' ||
        entry['working-tree-encoding'] !== 'unspecified' && entry['working-tree-encoding'] !== 'unset' ||
        entry.ident !== 'unspecified' && entry.ident !== 'unset') return false
    const text = entry.text === 'unspecified' ? entry.crlf : entry.text
    if (text === 'unset') return false
    return text === 'set' || text === 'auto' || text === 'input' || entry.eol === 'lf' || entry.eol === 'crlf' ||
      text === 'unspecified' && auto
  }
  function writesCrlf(path: string): boolean {
    if (!normalizes(path)) return false
    const entry = files.get(path)!
    if (entry.eol === 'crlf' || entry.eol === 'lf') return entry.eol === 'crlf'
    if (entry.text === 'unspecified' && entry.crlf === 'input' || autocrlf === 'input') return false
    if (auto) return true
    const eol = configured.get('core.eol')?.toLowerCase()
    return eol === 'crlf' || eol !== 'lf' && process.platform === 'win32'
  }
  return { normalizes, writesCrlf, fingerprint: JSON.stringify([settings, values]) }
}

/** Git apply may run configured clean or smudge commands. Patches carry their own file data. */
export async function withoutCheckoutFilters(root: string): Promise<string[]> {
  const keys = await config(root, '^filter\\..*\\.(clean|smudge|process|required)$', true)
  return [...new Set(keys)].flatMap(key => ['-c', key + (key.endsWith('.required') ? '=false' : '=')])
}

/** Recognize uniform CRLF text only. Preserve mixed endings and binary data byte for byte. */
export function lfFromCrlf(data: Buffer): Buffer | undefined {
  let lines = 0
  for (let i = 0; i < data.length; i++) {
    const byte = data[i]
    if (byte === 13 && data[i + 1] === 10) {
      lines++
      i++
    } else if ((byte < 32 && byte !== 9) || byte === 127) return undefined
  }
  if (!lines) return undefined
  const converted = Buffer.allocUnsafe(data.length - lines)
  for (let read = 0, write = 0; read < data.length; read++, write++) {
    if (data[read] === 13) read++
    converted[write] = data[read]
  }
  return converted
}
