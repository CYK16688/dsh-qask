import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { lstat, mkdir, mkdtemp, opendir, readFile, readlink, realpath, rm, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, relative, resolve, sep } from 'node:path'
import { constants as osConstants, tmpdir } from 'node:os'
import {
  createBashToolDefinition, createEditToolDefinition, createWriteToolDefinition,
} from '@earendil-works/pi-coding-agent'

type WriteTool = 'write' | 'edit' | 'bash'

export interface WorkspaceApprovalRequest {
  tool: WriteTool
  cwd: string
  target: string
  input: unknown
}

interface PendingApproval extends WorkspaceApprovalRequest {
  id: string
  sessionId: string
  createdAt: number
}

type Approve = (request: WorkspaceApprovalRequest, signal?: AbortSignal) => Promise<boolean>

/** Each response is valid for one tool call in one session. */
export function createWorkspaceApprovalBroker({ timeoutMs = 120_000 } = {}) {
  const requests = new Map<string, { request: PendingApproval; finish(allowed: boolean): void }>()
  let closed = false
  return {
    request(sessionId: string, input: WorkspaceApprovalRequest, signal?: AbortSignal): Promise<boolean> {
      if (closed || signal?.aborted || requests.size >= 32) return Promise.resolve(false)
      const id = randomUUID()
      return new Promise((resolveApproval) => {
        const finish = (allowed: boolean) => {
          if (!requests.delete(id)) return
          clearTimeout(timer)
          signal?.removeEventListener('abort', cancel)
          resolveApproval(allowed)
        }
        const cancel = () => finish(false)
        const timer = setTimeout(cancel, timeoutMs)
        timer.unref()
        requests.set(id, { request: { ...structuredClone(input), id, sessionId, createdAt: Date.now() }, finish })
        signal?.addEventListener('abort', cancel, { once: true })
        if (signal?.aborted) cancel()
      })
    },
    list(sessionId?: string): PendingApproval[] {
      return [...requests.values()].map(({ request }) => request)
        .filter((request) => !sessionId || request.sessionId === sessionId)
        .map((request) => structuredClone(request))
    },
    decide(id: string, allowed: boolean, sessionId?: string): boolean {
      const item = requests.get(id)
      if (!item || typeof allowed !== 'boolean' || (sessionId && item.request.sessionId !== sessionId)) return false
      item.finish(allowed)
      return true
    },
    cancelSession(sessionId: string): void {
      for (const item of requests.values()) if (item.request.sessionId === sessionId) item.finish(false)
    },
    close(): void {
      closed = true
      for (const item of requests.values()) item.finish(false)
    },
  }
}

const metadataName = /^\.git$/i
const maxOutput = 8 * 1024 * 1024
const bubblewrap = '/usr/bin/bwrap'

function within(root: string, path: string): boolean {
  const offset = relative(root, path)
  return offset === '' || (!isAbsolute(offset) && offset !== '..' && !offset.startsWith('..' + sep))
}

async function validateWorkspace(cwd: string, workspaceRoot: string) {
  const [root, directory] = await Promise.all([realpath(workspaceRoot), realpath(cwd)])
  if (root !== workspaceRoot || directory !== cwd || root === parse(root).root ||
      !within(root, directory) || /[\u0000-\u001f\u007f]/.test(root) || !(await lstat(directory)).isDirectory()) {
    throw new Error('无法确认沙箱的工作树目录')
  }
}

async function checkFilePath(root: string, path: string): Promise<void> {
  if (path === root || !within(root, path)) throw new Error('文件必须位于候选工作树内')
  const parts = relative(root, path).split(sep)
  let current = root
  for (const [index, part] of parts.entries()) {
    if (metadataName.test(part)) throw new Error('禁止修改 Git 元数据')
    current = join(current, part)
    const info = await lstat(current).catch((error) => {
      if (error.code !== 'ENOENT') throw error
      return undefined
    })
    if (info && (index < parts.length - 1 ? !info.isDirectory() : !info.isFile() || info.nlink !== 1)) {
      throw new Error('沙箱拒绝通过链接或特殊文件写入')
    }
  }
}

// The kernel forbids creating hard links. Existing aliases must also be excluded
// before a shell can open a worktree path for writing.
async function checkShellWorkspace(directory: string, signal?: AbortSignal): Promise<string[]> {
  let count = 0
  const metadata: string[] = []
  const pending = [directory]
  while (pending.length) {
    signal?.throwIfAborted()
    const parent = pending.pop()!
    for await (const entry of await opendir(parent)) {
      signal?.throwIfAborted()
      if (++count > 200_000) throw new Error('候选目录过大，无法核对硬链接')
      const path = join(parent, entry.name)
      const info = await lstat(path)
      if (metadataName.test(entry.name)) {
        if ((!info.isDirectory() && !info.isFile()) || (info.isFile() && info.nlink !== 1)) {
          throw new Error('无法安全保护工作树的 Git 元数据')
        }
        metadata.push(path)
        continue
      }
      if (info.isDirectory()) pending.push(path)
      else if ((info.isFile() && info.nlink !== 1) || (!info.isFile() && !info.isSymbolicLink())) {
        throw new Error('工作树含硬链接或特殊文件，无法安全执行命令：' + relative(directory, path))
      }
    }
  }
  return metadata
}

function seatbeltProfile(root: string, node: string, allowedWrites?: string[]) {
  const quote = (value: string) => JSON.stringify(value)
  const libraries = [
    '/System', '/usr/bin', '/usr/lib', '/usr/libexec', '/usr/share', '/bin', '/sbin', '/usr/sbin',
    '/Library/Apple', '/Library/Developer/CommandLineTools', '/Applications/Xcode.app/Contents/Developer',
    '/private/var/db/dyld', '/private/etc', '/opt/homebrew/Cellar', '/opt/homebrew/bin',
    '/opt/homebrew/lib', '/usr/local/bin', '/usr/local/lib',
  ]
  const devices = ['/', '/dev/null', '/dev/urandom', '/dev/random', node]
  return [
    '(version 1)',
    '(deny default)',
    '(allow process-exec process-fork)',
    '(allow sysctl-read (sysctl-name-prefix "hw.") (sysctl-name-prefix "kern.os") (sysctl-name "kern.hostname") (sysctl-name "kern.version"))',
    '(allow signal (target self))',
    '(allow file-read-metadata)',
    '(allow file-read* ' + [...libraries.map((path) => '(subpath ' + quote(path) + ')'),
      ...devices.map((path) => '(literal ' + quote(path) + ')'), '(subpath ' + quote(root) + ')'].join(' ') + ')',
    ...(allowedWrites === undefined ? ['(allow file-write* (subpath ' + quote(root) + '))'] :
      allowedWrites.length ? ['(allow file-write* ' + allowedWrites.map((path) => '(literal ' + quote(path) + ')').join(' ') + ')'] : []),
    '(allow file-write-data (literal "/dev/null"))',
    '(deny file-write* (regex #"/[.][gG][iI][tT](/|$)"))',
    '(deny file-link)',
  ].join('\n')
}

// The workspace is a writable bind mount. New hardlinks are blocked by the
// kernel so one path cannot become an alias for another mutable inode.
function linuxHardlinkFilter(): Buffer {
  const arch = process.arch === 'arm64' ? 0xc00000b7 : process.arch === 'x64' ? 0xc000003e : undefined
  if (arch === undefined) throw new Error('当前 Linux 架构没有已验证的写入沙箱')
  const load = 0x20
  const equal = 0x15
  const bitSet = 0x45
  const ret = 0x06
  const deny = 0x00050000 | osConstants.errno.EPERM
  const instructions = [
    [load, 0, 0, 4], // struct seccomp_data.arch
    [equal, 1, 0, arch],
    [ret, 0, 0, 0x80000000], // reject an alternate ABI
    [load, 0, 0, 0], // struct seccomp_data.nr
    ...(process.arch === 'x64' ? [
      [bitSet, 0, 1, 0x40000000], [ret, 0, 0, deny], // reject x32 syscalls
      [equal, 0, 1, 86], [ret, 0, 0, deny], // link
    ] : []),
    [equal, 0, 1, process.arch === 'arm64' ? 37 : 265], [ret, 0, 0, deny], // linkat
    // The kernel's io_uring link operation does not pass through linkat's syscall filter.
    [equal, 0, 1, 425], [ret, 0, 0, deny], // io_uring_setup
    [equal, 0, 1, 426], [ret, 0, 0, deny], // io_uring_enter
    [equal, 0, 1, 427], [ret, 0, 0, deny], // io_uring_register
    [ret, 0, 0, 0x7fff0000], // allow
  ]
  const filter = Buffer.alloc(instructions.length * 8)
  for (const [index, [code, trueSkip, falseSkip, value]] of instructions.entries()) {
    const offset = index * 8
    filter.writeUInt16LE(code, offset)
    filter.writeUInt8(trueSkip, offset + 2)
    filter.writeUInt8(falseSkip, offset + 3)
    filter.writeUInt32LE(value, offset + 4)
  }
  return filter
}

function bubblewrapArgs(options: CommandOptions, node: string): string[] {
  const systemDirs = [
    '/usr/bin', '/usr/sbin', '/usr/lib', '/usr/lib64', '/usr/lib32', '/usr/libexec', '/usr/share', '/usr/include',
    '/usr/local/bin', '/usr/local/lib', '/bin', '/sbin', '/lib', '/lib64', '/lib32',
    '/etc/ld.so.cache', '/etc/nsswitch.conf',
  ]
  if (within(options.root, node) || systemDirs.some((path) => within(path, options.root))) {
    throw new Error('候选工作树与沙箱运行环境重叠')
  }
  return [
    '--unshare-user', '--disable-userns', '--unshare-pid', '--unshare-net', '--unshare-ipc', '--unshare-uts',
    '--new-session', '--die-with-parent', '--cap-drop', 'ALL',
    ...systemDirs.flatMap((path) => ['--ro-bind-try', path, path]),
    ...(systemDirs.some((path) => within(path, node)) ? [] : ['--ro-bind', node, node]),
    '--proc', '/proc', '--remount-ro', '/proc', '--dev', '/dev', '--remount-ro', '/dev',
    options.allowedWrites?.length === 0 ? '--ro-bind' : '--bind', options.root, options.root,
    ...(options.metadata ?? []).flatMap((path) => ['--ro-bind', path, path]),
    '--remount-ro', '/', '--chdir', options.cwd, '--seccomp', '3',
    '--', options.executable, ...options.args,
  ]
}

interface CommandOptions {
  cwd: string
  root: string
  executable: string
  args: string[]
  input?: string
  allowedWrites?: string[]
  metadata?: string[]
  signal?: AbortSignal
  timeout?: number
  onData?: (data: Buffer) => void
}

interface CommandResult {
  exitCode: number | null
  stdout: Buffer
  stderr: Buffer
}

async function runSandbox(options: CommandOptions): Promise<CommandResult> {
  const linux = process.platform === 'linux'
  if (process.platform !== 'darwin' && !linux) throw new Error('当前系统无可用的工作树写入沙箱')
  options.signal?.throwIfAborted()
  const node = await realpath(process.execPath)
  const filter = linux ? linuxHardlinkFilter() : undefined
  const executable = linux ? bubblewrap : '/usr/bin/sandbox-exec'
  const args = linux ? bubblewrapArgs(options, node) :
    ['-p', seatbeltProfile(options.root, node, options.allowedWrites), options.executable, ...options.args]
  options.signal?.throwIfAborted()
  return new Promise((resolveCommand, reject) => {
    const child = spawn(executable, args, {
      cwd: options.cwd,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe', ...(filter ? ['pipe' as const] : [])],
      env: {
        PATH: [dirname(node), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', '/bin', '/usr/sbin', '/sbin'].join(':'),
        HOME: '/var/empty',
        TMPDIR: options.root,
        LANG: 'en_US.UTF-8',
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_OPTIONAL_LOCKS: '0',
      },
    })
    const killGroup = () => {
      if (!child.pid) return
      try { process.kill(-child.pid, 'SIGKILL') } catch { /* It may have already exited. */ }
    }
    let failure: unknown
    const stop = (error: unknown) => {
      failure ??= error
      killGroup()
      child.stdin.destroy()
      child.stdout.destroy()
      child.stderr.destroy()
    }
    const abort = () => stop(options.signal?.reason ?? new Error('操作已停止'))
    options.signal?.addEventListener('abort', abort, { once: true })
    if (options.signal?.aborted) abort()
    const timeout = setTimeout(() => stop(new Error('沙箱命令执行超时')), options.timeout ?? 120_000)
    timeout.unref()
    const stdout: Buffer[] = []
    const stderr: Buffer[] = []
    let bytes = 0
    let runnerDiagnostic = ''
    const collect = (chunks: Buffer[]) => (data: Buffer) => {
      bytes += data.length
      if (bytes > maxOutput) {
        stop(new Error('沙箱命令输出过大，执行已停止'))
        return
      }
      if (options.onData) options.onData(data)
      else chunks.push(data)
    }
    child.stdout.on('data', collect(stdout))
    const collectError = collect(stderr)
    child.stderr.on('data', (data: Buffer) => {
      if (runnerDiagnostic.length < 1024) runnerDiagnostic += data.toString('utf8', 0, 1024 - runnerDiagnostic.length)
      collectError(data)
    })
    child.stdin.on('error', () => {})
    child.stdin.end(options.input)
    if (filter) {
      const stream = child.stdio[3] as import('node:stream').Writable
      stream.on('error', () => {})
      stream.end(filter)
    }
    child.once('error', (error) => { failure = error })
    let remainingPipes: ReturnType<typeof setTimeout> | undefined
    child.once('exit', () => {
      killGroup()
      remainingPipes = setTimeout(() => stop(new Error('沙箱命令退出后仍有后台输出，执行结果未确认')), 1000)
      remainingPipes.unref()
    })
    child.once('close', (code, signal) => {
      clearTimeout(timeout)
      clearTimeout(remainingPipes)
      options.signal?.removeEventListener('abort', abort)
      if (failure !== undefined) reject(failure)
      else if (code !== 0 && /^(?:bwrap|sandbox-exec): /.test(runnerDiagnostic)) {
        reject(new Error('工作树沙箱未能启动命令：' + runnerDiagnostic.trim()))
      }
      else resolveCommand({
        exitCode: code ?? (signal ? 128 + osConstants.signals[signal] : null),
        stdout: Buffer.concat(stdout),
        stderr: Buffer.concat(stderr),
      })
    })
  })
}

let probe: Promise<boolean> | undefined
export function probeWorkspaceSandbox(): Promise<boolean> {
  probe ??= (async () => {
    if (!['darwin', 'linux'].includes(process.platform)) return false
    const directory = await realpath(await mkdtemp(join(tmpdir(), 'qask-sandbox-probe-')))
    try {
      const root = join(directory, 'candidate')
      const outside = join(directory, 'outside')
      await mkdir(root)
      const metadata = join(root, '.git')
      await writeFile(metadata, 'probe')
      const networkNamespace = process.platform === 'linux' ? await readlink('/proc/self/ns/net') : undefined
      const command = [
        'printf ok > local.txt',
        'if (printf escaped > "$1") 2>/dev/null; then exit 11; fi',
        'if (printf escaped > .git) 2>/dev/null; then exit 12; fi',
        'if /bin/ln local.txt alias 2>/dev/null; then exit 13; fi',
        ...(networkNamespace ? ['test "$(readlink /proc/self/ns/net)" != "$2"'] : []),
      ].join('\n')
      const result = await runSandbox({
        cwd: root, root, executable: '/bin/bash',
        args: ['--noprofile', '--norc', '-ec', command, 'qask', outside, networkNamespace ?? ''],
        timeout: 5000, metadata: [metadata],
      })
      if (result.exitCode !== 0 || await readFile(join(root, 'local.txt'), 'utf8') !== 'ok' ||
          await lstat(outside).then(() => true, () => false)) return false
      const file = join(root, 'file.txt')
      const temporary = join(root, 'temporary')
      const direct = await runSandbox({
        cwd: root, root, executable: await realpath(process.execPath),
        args: ['--input-type=module', '-e', fileWorker, '--', 'write', file, temporary],
        allowedWrites: [file, temporary], input: 'ok', timeout: 5000, metadata: [metadata],
      })
      return direct.exitCode === 0 && await readFile(file, 'utf8') === 'ok'
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  })().catch(() => false)
  return probe
}

// This code runs under the OS sandbox. The final opened inode is checked before
// truncating, so the direct tools cannot write through a swapped hard link.
const fileWorker = `
import { constants } from 'node:fs'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname } from 'node:path'
const [action, file, temporary] = process.argv.slice(1)
if (action === 'mkdir') {
  await mkdir(file, { recursive: true })
} else if (action === 'cleanup') {
  await unlink(file).catch(error => { if (error.code !== 'ENOENT') throw error })
} else if (action === 'write') {
  const lookup = () => lstat(file, { bigint: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error
  })
  const before = await lookup()
  if (before && (!before.isFile() || before.nlink !== 1n)) throw new Error('Expected a regular file with a single link')
  const handle = await open(temporary, 'wx', before ? Number(before.mode & 0o777n) : 0o666)
  try {
    try {
      await handle.writeFile(process.stdin)
      if (before) await handle.chmod(Number(before.mode & 0o777n))
    } finally { await handle.close() }
    const after = await lookup()
    if (Boolean(before) !== Boolean(after) || (before && after &&
      (before.ino !== after.ino || before.dev !== after.dev || before.ctimeNs !== after.ctimeNs || after.nlink !== 1n))) {
      throw new Error('File changed while preparing the write')
    }
    await rename(temporary, file)
  } finally { await unlink(temporary).catch(() => {}) }
} else {
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.nlink !== 1) throw new Error('Expected a regular file with a single link')
    if (info.size > ${maxOutput}) throw new Error('File is too large to edit')
    process.stdout.write(await handle.readFile())
  } finally { await handle.close() }
}
`

export function createWorkspaceWriteTools({ cwd, workspaceRoot, approve }: {
  cwd: string
  workspaceRoot: string
  approve: Approve
}) {
  async function authorize(tool: WriteTool, target: string, input: unknown, signal?: AbortSignal) {
    if (!await probeWorkspaceSandbox()) throw new Error('当前系统无可用的工作树写入沙箱')
    await validateWorkspace(cwd, workspaceRoot)
    signal?.throwIfAborted()
    if (!await approve({ tool, cwd, target, input }, signal)) throw new Error('此操作未获批准')
    signal?.throwIfAborted()
    await validateWorkspace(cwd, workspaceRoot)
  }

  const fileOperation = (signal?: AbortSignal) => async (action: 'mkdir' | 'read' | 'write', file: string, input?: string) => {
    signal?.throwIfAborted()
    const node = await realpath(process.execPath)
    const worker = ['--input-type=module', '-e', fileWorker, '--']
    const temporary = action === 'write' ? join(dirname(file), '.qask-write-' + randomUUID()) : undefined
    const command = { cwd, root: workspaceRoot, executable: node }
    const allowedWrites = temporary ? [file, temporary] : []
    if (action === 'mkdir') {
      for (let directory = file; directory !== workspaceRoot && within(workspaceRoot, directory); directory = dirname(directory)) {
        allowedWrites.push(directory)
      }
    }
    try {
      const result = await runSandbox({
        ...command, args: [...worker, action, file, ...(temporary ? [temporary] : [])], input, signal, allowedWrites,
      })
      if (result.exitCode !== 0) throw new Error('沙箱文件操作失败：' + result.stderr.toString().trim().slice(0, 1000))
      return result.stdout
    } catch (error) {
      if (temporary) await runSandbox({
        ...command, args: [...worker, 'cleanup', temporary], timeout: 5000, allowedWrites: [temporary],
      }).catch(() => {})
      throw error
    }
  }

  const write = createWriteToolDefinition(cwd)
  const edit = createEditToolDefinition(cwd)
  const bash = createBashToolDefinition(cwd, { exposeSessionEnvironment: false })
  const approvedWrite: typeof write = {
    ...write,
    async execute(id, input, signal, update, ctx) {
      const path = resolve(cwd, input.path)
      const { content } = input
      if (typeof content !== 'string' || Buffer.byteLength(content) > maxOutput) {
        throw new Error('写入内容过大或无效')
      }
      await checkFilePath(workspaceRoot, path)
      await authorize('write', path, { content }, signal)
      await checkFilePath(workspaceRoot, path)
      const perform = fileOperation(signal)
      return createWriteToolDefinition(cwd, { operations: {
        mkdir: async (directory) => { await perform('mkdir', directory) },
        writeFile: async (file, text) => { await perform('write', file, text) },
      } }).execute(id, { path, content }, signal, update, ctx)
    },
  }
  const approvedEdit: typeof edit = {
    ...edit,
    async execute(id, input, signal, update, ctx) {
      const path = resolve(cwd, input.path)
      const edits = structuredClone(input.edits)
      if (Buffer.byteLength(JSON.stringify(edits) ?? '') > maxOutput) throw new Error('编辑内容过大')
      await checkFilePath(workspaceRoot, path)
      await authorize('edit', path, { edits }, signal)
      await checkFilePath(workspaceRoot, path)
      const perform = fileOperation(signal)
      return createEditToolDefinition(cwd, { operations: {
        access: async () => { await lstat(path) },
        readFile: (file) => perform('read', file),
        writeFile: async (file, text) => { await perform('write', file, text) },
      } }).execute(id, { path, edits }, signal, update, ctx)
    },
  }
  const approvedBash: typeof bash = {
    ...bash,
    promptGuidelines: ['Commands run only inside the approved worktree, with network and environment credentials disabled.'],
    async execute(id, input, signal, update, ctx) {
      const { command, timeout } = input
      if (typeof command !== 'string' || !command.trim() || Buffer.byteLength(command) > 64 * 1024 ||
          (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0 || timeout > 300))) {
        throw new Error('命令或超时时间无效')
      }
      await authorize('bash', cwd, { command, timeout }, signal)
      const metadata = await checkShellWorkspace(workspaceRoot, signal)
      return createBashToolDefinition(cwd, {
        exposeSessionEnvironment: false,
        operations: {
          exec: async (_command, _cwd, { onData }) => runSandbox({
            cwd, root: workspaceRoot, executable: '/bin/bash', args: ['--noprofile', '--norc', '-c', command],
            signal, onData, timeout: timeout === undefined ? undefined : timeout * 1000, metadata,
          }),
        },
      }).execute(id, { command, timeout }, signal, update, ctx)
    },
  }
  return [approvedWrite, approvedEdit, approvedBash]
}
