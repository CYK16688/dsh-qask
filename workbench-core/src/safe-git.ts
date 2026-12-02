/**
 * One hardened way to run git for this plugin.
 *
 * Every repository we touch (a pane checkout, a chosen project, a comparison
 * worktree) can be controlled by the user, so its .git/config could set a
 * core.hooksPath or core.fsmonitor, and the ambient environment could carry
 * GIT_* variables that redirect config or objects. A plain `git` call would
 * then run the repository's own code with this process's privileges. This
 * module centralises the discipline so no caller can forget a guard:
 *
 *  - drop every inherited GIT_* variable;
 *  - pin the environment to a fixed, predictable shape;
 *  - always pass the -c overrides that disable hooks, fsmonitor and path
 *    ambiguity tricks, before the caller's own arguments.
 *
 * Callers choose only what genuinely differs: whether the user's own git
 * config may apply, the stdin payload, the output limit and the timeout.
 */
import { execFile, spawn } from 'node:child_process'

interface SafeGitOptions {
  /** Let the user's global/system git config apply (rare; only for reads that must honour it). */
  includeUserConfig?: boolean
  /** Use normal Git checkout semantics for operations on a live worktree. */
  honorCheckoutConfig?: boolean
  /** Bytes written to git's stdin. */
  input?: string | Buffer
  /** Maximum captured stdout bytes. */
  maxBytes?: number
  /** Wall-clock timeout in milliseconds. */
  timeout?: number
  /** Extra environment variables merged last (e.g. GIT_INDEX_FILE). */
  env?: NodeJS.ProcessEnv
}

const DEFAULT_MAX_BYTES = 32 * 1024 * 1024
const DEFAULT_TIMEOUT_MS = 180_000

/**
 * -c overrides prepended to every git invocation. core.hooksPath=/dev/null and
 * core.fsmonitor=false stop a repository from running code on our behalf;
 * protectHFS/protectNTFS stop case/Unicode aliasing from escaping a path.
 */
// Git for Windows maps /dev/null to its null device. Node's Windows device
// namespace spelling is not a portable Git config filename.
const GIT_NULL_DEVICE = '/dev/null'
const GUARD_ARGS = [
  '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=' + GIT_NULL_DEVICE,
  '-c', 'core.protectHFS=true',
  '-c', 'core.protectNTFS=true',
  '-c', 'apply.ignoreWhitespace=no',
]

const RAW_CHECKOUT_ARGS = [
  // Plumbing in the snapshot vault uses a consistent byte representation.
  '-c', 'core.filemode=true',
  '-c', 'core.autocrlf=false',
  '-c', 'core.safecrlf=false',
]

function guardedArgs(args: readonly string[], options: SafeGitOptions): string[] {
  return [...GUARD_ARGS, ...(options.honorCheckoutConfig ? [] : RAW_CHECKOUT_ARGS), ...args]
}

/** The fixed environment every git call runs under. */
function safeGitEnv(options: SafeGitOptions = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, LC_ALL: 'C' }
  for (const name of Object.keys(env)) {
    if (name.toUpperCase().startsWith('GIT_')) delete env[name]
  }
  if (!options.includeUserConfig) {
    env.GIT_CONFIG_NOSYSTEM = '1'
    env.GIT_CONFIG_GLOBAL = GIT_NULL_DEVICE
  }
  env.GIT_NO_REPLACE_OBJECTS = '1'
  env.GIT_NO_LAZY_FETCH = '1'
  env.GIT_TERMINAL_PROMPT = '0'
  env.GIT_OPTIONAL_LOCKS = '0'
  env.GIT_ALLOW_PROTOCOL = 'file'
  if (options.env) Object.assign(env, options.env)
  return env
}

/** Run git with the hardened environment and guards; resolves to raw stdout bytes. */
export function runGit(cwd: string, args: readonly string[], options: SafeGitOptions = {}): Promise<Buffer> {
  const env = safeGitEnv(options)
  return new Promise((resolve, reject) => {
    const child = execFile('git', guardedArgs(args, options), {
      cwd, env, encoding: 'buffer',
      maxBuffer: options.maxBytes ?? DEFAULT_MAX_BYTES,
      timeout: options.timeout ?? DEFAULT_TIMEOUT_MS,
      windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error === null) { resolve(stdout); return }
      const failure = new Error(`Git ${args[0]}: ${stderr.toString().trim() || error.message}`) as Error & { code?: number | string; partial?: Buffer }
      // Preserve the underlying code so callers can distinguish "not found" (git exit 1)
      // from a real failure, and detect maxBuffer truncation (ERR_CHILD_PROCESS_STDIO_MAXBUFFER).
      const code = (error as { code?: number | string }).code
      if (typeof code === 'number' || typeof code === 'string') failure.code = code
      // Keep whatever stdout git produced before the buffer filled, for callers that tolerate truncation.
      if (code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' && Buffer.isBuffer(stdout)) failure.partial = stdout
      reject(failure)
    })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(options.input)
  })
}

/**
 * Run git and return stdout together with the exit code instead of rejecting.
 * Some git commands report an outcome through the exit status while still
 * writing useful output (e.g. `merge-tree` exits 1 when the merge conflicts).
 * Only a spawn failure rejects; a non-zero exit resolves normally.
 */
export function runGitWithCode(cwd: string, args: readonly string[], options: SafeGitOptions = {}): Promise<{ stdout: Buffer; code: number }> {
  const env = safeGitEnv(options)
  return new Promise((resolve, reject) => {
    const child = execFile('git', guardedArgs(args, options), {
      cwd, env, encoding: 'buffer',
      maxBuffer: options.maxBytes ?? DEFAULT_MAX_BYTES,
      timeout: options.timeout ?? DEFAULT_TIMEOUT_MS,
      windowsHide: true,
    }, (error, stdout) => {
      if (error === null) { resolve({ stdout, code: 0 }); return }
      const code = (error as { code?: number | string }).code
      if (typeof code === 'number') { resolve({ stdout: Buffer.isBuffer(stdout) ? stdout : Buffer.alloc(0), code }); return }
      reject(new Error(`Git ${args[0]}: ${error.message}`))
    })
    child.stdin?.on('error', () => undefined)
    child.stdin?.end(options.input)
  })
}

/** Consume stdout as Git produces it without keeping the whole result in memory. */
export function streamGitOutput(cwd: string, args: readonly string[], consume: (chunk: Buffer) => void,
  options: Pick<SafeGitOptions, 'includeUserConfig' | 'honorCheckoutConfig' | 'timeout'> = {}): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', guardedArgs(args, options), {
      cwd, env: safeGitEnv(options), stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true,
    })
    let failure: unknown
    const stop = (error: unknown) => {
      if (failure !== undefined) return
      failure = error
      child.kill('SIGKILL')
    }
    const timer = setTimeout(() => stop(new Error(`Git ${args[0]} timed out`)), options.timeout ?? DEFAULT_TIMEOUT_MS)
    timer.unref()
    child.stdout.on('data', (chunk: Buffer) => {
      if (failure !== undefined) return
      try { consume(chunk) } catch (error) { stop(error) }
    })
    child.stdout.once('error', stop)
    child.once('error', error => { failure ??= error })
    child.once('close', code => {
      clearTimeout(timer)
      if (failure !== undefined) reject(failure)
      else if (code !== 0) reject(new Error(`Git ${args[0]} exited with status ${code}`))
      else resolve()
    })
  })
}

/** Run git and return stdout as UTF-8 text with trailing newline removed. */
export async function runGitText(cwd: string, args: readonly string[], options: SafeGitOptions = {}): Promise<string> {
  return (await runGit(cwd, args, options)).toString('utf8').replace(/\r?\n$/, '')
}
