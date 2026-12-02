import { execFile } from 'node:child_process'
import { createRequire } from 'node:module'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { colorToHex } from '@earendil-works/pi-tui'
import { createPiLiveBridge, piTeamToolDefinitions, piThemeRoles, startWorkbench } from './dist/server.mjs'

const run = promisify(execFile)
const require = createRequire(import.meta.url)

async function open(url) {
  let electron = process.env.QASK_ELECTRON
  if (!electron) {
    try { electron = require('electron') } catch { /* Electron is optional. */ }
  }
  if (electron) {
    const launcher = fileURLToPath(new URL('./dist/desktop.cjs', import.meta.url))
    const { spawn } = await import('node:child_process')
    const child = spawn(electron, [launcher, url], { stdio: 'ignore', detached: true })
    await new Promise((resolve, reject) => { child.once('spawn', resolve); child.once('error', reject) })
    child.unref()
    return
  }
  if (process.platform === 'win32') await run('rundll32.exe', ['url.dll,FileProtocolHandler', url])
  else await run(process.platform === 'darwin' ? 'open' : 'xdg-open', [url])
}

function addTheme(url, theme) {
  if (theme?.appearance === 'light' || theme?.appearance === 'dark') url.searchParams.set('theme', theme.appearance)
  const colors = theme?.colors
  if (!colors) return
  const palette = {}
  for (const role of piThemeRoles) {
    const color = colors[role]
    if (color) palette[role] = colorToHex(color)
  }
  url.searchParams.set('palette', JSON.stringify(palette))
}

export default function qask(pi) {
  const live = createPiLiveBridge(pi)
  let workbench
  let attached
  let openedSource
  let openedRun
  const start = () => workbench ??= startWorkbench({
    dataDir: process.env.QASK_WORKBENCH_DATA_DIR || undefined,
  }).catch((error) => { workbench = undefined; throw error })

  async function attach(instance, ctx) {
    const connection = live.bind(ctx)
    if (attached?.connection === connection) return attached.ready
    const ready = instance.attachLiveSession(connection)
    attached = { connection, ready }
    try { return await ready }
    catch (error) {
      if (attached?.connection === connection) attached = undefined
      throw error
    }
  }

  async function present(instance, ctx, { sessionId, runId, fresh } = {}) {
    const url = new URL(instance.url)
    url.searchParams.set('cwd', ctx.cwd)
    if (sessionId) url.searchParams.set('session', sessionId)
    if (runId) url.searchParams.set('run', runId)
    if (fresh) url.searchParams.set('fresh', '1')
    if (ctx.mode === 'tui') {
      addTheme(url, ctx.ui.theme)
      await open(url.href)
    }
    ctx.ui.notify('请外援 ' + url.href, 'info')
  }

  pi.registerCommand('qask', {
    description: '打开与当前 Pi 会话实时衔接的「请外援」工作台。使用 /qask new 打开独立工作台。',
    async handler(args, ctx) {
      try {
        const fresh = args.trim() === 'new'
        const instance = await start()
        const sessionId = fresh ? undefined : await attach(instance, ctx)
        openedSource = sessionId
        await present(instance, ctx, { sessionId, fresh })
      } catch (error) {
        ctx.ui.notify(error.message, 'error')
      }
    },
  })

  const parameters = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false })
  const register = (name, description, schema) => pi.registerTool({
    name, label: name, description, parameters: schema,
    async execute(callId, args, signal, _onUpdate, ctx) {
      signal?.throwIfAborted()
      const instance = await start()
      const sessionId = await attach(instance, ctx)
      const result = await instance.executeLiveTool(sessionId, name, callId, args, signal)
      const runId = result.details?.runId
      if (name === 'start_comparison' && runId && openedRun !== runId) {
        openedSource = sessionId
        openedRun = runId
        void present(instance, ctx, { sessionId, runId })
          .catch((error) => ctx.ui.notify(error.message, 'error'))
      }
      return result
    },
  })
  register('start_comparison',
    '打开「请外援」，仅在用户明确请求多模型对比或已允许主动比较时调用。候选从当前 Pi 会话已完成的上下文继承，主线保留。返回 waiting_source 后简短告知用户并结束当前回合。',
    parameters({ question: { type: 'string', description: '给独立窗口的问题，空字符串仅打开工作台' },
      presetId: { type: 'string', description: '可选的工作台预设 ID' },
      windowCount: { type: 'integer', minimum: 2, maximum: 6, description: '本次窗数，包含第一格主线。没有特定要求时可省略。' } }, ['question']))
  register('get_comparison',
    '读取当前 Pi 会话的比较状态和已完成结果。收到 waiting_source 时结束当前回合后再查看。',
    parameters({ runId: { type: 'string', description: 'start_comparison 返回的 ID' } }, ['runId']))
  for (const tool of piTeamToolDefinitions()) register(tool.name, tool.description, tool.parameters)
  pi.on('before_agent_start', async (event, ctx) => {
    const connection = attached?.connection
    if (!workbench || !connection || live.bind(ctx) !== connection) return
    try {
      const addition = await (await workbench).liveSystemContext(await attached.ready)
      if (addition) return { systemPrompt: event.systemPrompt + '\n\n' + addition }
    } catch (error) {
      ctx.ui.notify('请外援设置暂时无法读取。' + error.message, 'warning')
    }
  })
  function disconnectBranch(_event, ctx) {
    if (openedSource) ctx.ui.notify('Pi 对话上下文已变化，请运行 /qask 连接当前分支。', 'info')
    attached = undefined
    openedSource = undefined
    openedRun = undefined
  }
  pi.on('session_tree', (event, ctx) => {
    if (event.oldLeafId !== event.newLeafId) disconnectBranch(event, ctx)
  })
  pi.on('session_compact', disconnectBranch)
  pi.on('session_shutdown', async () => {
    const current = workbench
    workbench = undefined
    attached = undefined
    openedSource = undefined
    openedRun = undefined
    if (current) await (await current).close()
  })
}
