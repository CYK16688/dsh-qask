import type { BroadcastCatalogs } from './broadcast-suggestions.js'
import { installNativeWorktreeSkills } from './native-worktree-input.js'

const G: any = globalThis

/** Read the host's Chat preference at the time a Markdown link is activated. */
export function nativeSidebarLinkOpening(ctx: any): boolean {
  try {
    const settings = ctx.get?.('configForms')?.get?.('ui-chat')
    const tabs = ctx.get?.('sidebarRightTabs')
    return settings?.getSnapshot?.()?.value?.linkOpening !== 'new-tab' && (!tabs || tabs.get('browser') !== undefined)
  } catch { return true }
}

/** Resolve broadcast catalogs and register native skill lookups for restored worktrees. */
export function installNativeWorkbenchInput(ctx: any, prepare: (sessionId: string, signal: AbortSignal) => Promise<boolean>,
  rankByName?: Parameters<typeof installNativeWorktreeSkills>[4]): BroadcastCatalogs {
  const catalogs: BroadcastCatalogs = {}
  ctx.inject?.(['inputTriggers'], (scope: any) => {
    scope.effect(() => installNativeWorktreeSkills(scope.inputTriggers,
      sessionId => ctx.sessions.binding?.(sessionId), prepare, catalogs, rankByName),
    'multipane: resume worktree for the native skill menu')
  })
  for (const key of ['skills', 'fileReferences'] as const) {
    ctx.inject?.(['remote', 'remote.' + key], (scope: any) => {
      scope.effect(() => {
        if (key === 'skills') {
          catalogs.skills = { list: ({sessionId}, signal) => scope.remote.skills.list({sessionId}, signal) }
        } else catalogs.fileReferences = scope.remote.fileReferences
        return () => { delete catalogs[key] }
      }, 'multipane: broadcast ' + key)
    })
  }
  return catalogs
}

/** DSH project, session and changes-pane actions used by the workbench. */
export function createNativeWorkspaceClient(ctx: any) {
  let openWorkspacePath: ((path: string) => Promise<boolean>) | undefined
  ctx.inject?.(['remote', 'remote.session'], (scope: any) => {
    scope.effect(() => {
      openWorkspacePath = async path => {
        try {
          const result = await scope.remote.session.openWorkspacePath({ path }, G.AbortSignal.timeout(10_000))
          return result?.ok === true && result.value?.opened === true
        } catch { return false }
      }
      return () => { openWorkspacePath = undefined }
    }, 'multipane: open workspace path')
  })

  function directoryPicker(): (() => Promise<string | undefined>) | undefined {
    const desktop = G.__DSH_DIRECTORY_PICKER__
    if (typeof desktop?.pick === 'function') return async () => (await desktop.pick()) ?? undefined
    const workspace = ctx.get?.('uiWorkspace')
    if (typeof workspace?.pickDirectory === 'function') return async () => (await workspace.pickDirectory()) ?? undefined
    const remote = ctx.get?.('remote')?.directoryPicker
    if (typeof remote?.pick !== 'function') return
    return async () => {
      const picked = await remote.pick()
      if (!picked.ok) throw new Error(picked.error?.message || '无法打开目录选择器。')
      return picked.value ?? undefined
    }
  }
  async function registerProjectDirectory(path: string): Promise<string> {
    const workspaces = ctx.get?.('workspaces') ?? ctx.workspaces
    if (typeof workspaces?.create !== 'function') throw new Error('当前 DSH 无法添加项目。')
    const workspace = await workspaces.create({path})
    if (typeof workspace?.path !== 'string' || !workspace.path) throw new Error('DSH 未返回项目目录，请重试。')
    return workspace.path
  }

  function canOpenSession(): boolean {
    return typeof ctx.get?.('uiWorkspace')?.openSession === 'function'
  }
  function openNativeSession(sessionId: string): boolean {
    const workspace = ctx.get?.('uiWorkspace')
    if (!sessionId || typeof workspace?.openSession !== 'function') return false
    try {
      workspace.openSession(sessionId)
      return true
    } catch {
      return false
    }
  }

  function canReviewWorkspaceChanges(): boolean {
    const sidebar = ctx.get?.('sidebarRight')
    return typeof sidebar?.openResource === 'function' && typeof sidebar?.mounted?.subscribe === 'function' &&
      Boolean(ctx.get?.('sidebarRightTabs')?.get?.('forge-changes'))
  }

  function reviewWorkspaceChanges(sessionId: string): boolean {
    if (!canReviewWorkspaceChanges()) return false
    const sidebar = ctx.get('sidebarRight')
    let release: (() => void) | undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    const stop = () => { release?.(); clearTimeout(timer) }
    const open = () => {
      if (sidebar.mounted.getSnapshot() !== sessionId) return
      stop()
      try { sidebar.openResource(`dsh-resource://forge-changes/${encodeURIComponent(sessionId)}/local`) }
      catch { /* The native session remains open if its review tab is unavailable. */ }
    }
    release = sidebar.mounted.subscribe(() => queueMicrotask(open))
    timer = setTimeout(stop, 3_000)
    if (!openNativeSession(sessionId)) { stop(); return false }
    open()
    return true
  }

  return {
    directoryPicker, registerProjectDirectory, canOpenSession, openNativeSession,
    openWorkspaceDirectory: (path: string) => openWorkspacePath?.(path) ?? Promise.resolve(false),
    canReviewWorkspaceChanges, reviewWorkspaceChanges,
  }
}
