import { spawn, type ChildProcess } from 'node:child_process'
import { homedir, release, tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

export function supportsNativeWindow() {
  return process.platform === 'darwin' && Number.parseInt(release(), 10) >= 23
}

interface Launch {
  executable: string
  args: string[]
  input?: string
}

function createWindow(label: string, launch: Launch, onExit?: () => void) {
  let active: ChildProcess | undefined
  let starting: Promise<void> | undefined
  let exited: Promise<void> | undefined
  let closed = false

  function open(): Promise<void> {
    if (closed) throw new Error('工作台已关闭。')
    if (!supportsNativeWindow()) {
      throw new Error(label + '需要 macOS 14 或更高版本的系统 WebKit。当前平台仍可在 Pi 终端使用会话工作台。')
    }
    if (starting) return starting
    if (active && active.exitCode === null && active.signalCode === null && active.kill('SIGUSR1')) {
      return Promise.resolve()
    }
    const executable = fileURLToPath(new URL('./native/' + launch.executable, import.meta.url))
    const child = spawn(executable, launch.args, {
      stdio: ['pipe', 'pipe', 'ignore'],
      env: { HOME: homedir(), TMPDIR: tmpdir(), PATH: '/usr/bin:/bin', LANG: process.env.LANG || 'zh_CN.UTF-8' },
    })
    child.stdin.on('error', () => {})
    child.stdin.end(launch.input)
    active = child
    exited = new Promise<void>(resolve => child.once('close', () => {
      if (active === child) { active = undefined; onExit?.() }
      resolve()
    }))
    const ready = new Promise<void>((resolve, reject) => {
      let response = ''
      const fail = () => reject(new Error('无法打开' + label + '，请确认当前已登录 macOS 图形桌面。'))
      child.once('error', fail)
      child.once('close', fail)
      const timer = setTimeout(() => { child.kill('SIGKILL'); fail() }, 15_000)
      const dispose = () => {
        clearTimeout(timer)
        child.removeListener('close', fail)
        child.stdout.removeListener('data', received)
      }
      function received(data: string) {
        response += data
        if (response.startsWith('READY\n')) { dispose(); resolve() }
        else if (response.includes('\n') || response.length > 64) { dispose(); child.kill(); fail() }
      }
      child.stdout.setEncoding('utf8').on('data', received)
      child.once('close', dispose)
    })
    starting = ready.finally(() => { starting = undefined })
    return starting
  }
  return {
    open,
    async close() {
      closed = true
      const child = active
      if (!child) return
      const done = exited
      const timer = setTimeout(() => child.kill('SIGKILL'), 2_000)
      try { child.kill(); await done } finally { clearTimeout(timer) }
    },
  }
}

export function createNativeWebWindow(dataDirectory: string) {
  return createWindow('Pi 网页窗口', {executable: 'qask-web-darwin', args: [dataDirectory]})
}

export interface ProjectWindowLocation { cwd?: string; sessionId?: string; runId?: string }

export function createNativeProjectWindows(baseURL: string) {
  const windows = new Map<string, ReturnType<typeof createWindow>>()
  let closed = false
  return {
    open(location: ProjectWindowLocation = {}) {
      if (closed) throw new Error('工作台已关闭。')
      if (!supportsNativeWindow()) throw new Error('Pi 图形工作台需要 macOS 14 或更高版本。')
      const url = new URL(baseURL)
      if (location.cwd) url.searchParams.set('cwd', location.cwd)
      if (location.sessionId) url.searchParams.set('session', location.sessionId)
      if (location.runId) url.searchParams.set('run', location.runId)
      const key = url.href
      let window = windows.get(key)
      if (!window) {
        // Keep an existing run (including its unsent files) alive when opening a different one.
        window = createWindow('Pi 图形工作台', {executable: 'qask-project-darwin', args: [], input: key + '\n'},
          () => { windows.delete(key) })
        windows.set(key, window)
      }
      return window.open()
    },
    async close() {
      closed = true
      await Promise.all([...windows.values()].map(window => window.close()))
    },
  }
}
