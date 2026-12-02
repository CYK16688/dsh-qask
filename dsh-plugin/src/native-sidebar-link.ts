import { translateMessage } from './locale.js'

const seatSelector = '[data-sidebar-right-session]'
const mountWait = 3_000
const mountCheckInterval = 16

function hasNativeSidebarSeat(sessionId: string): boolean {
  const seats = globalThis.document?.querySelectorAll?.(seatSelector)
  return seats !== undefined && Array.from(seats).some(seat =>
    seat.getAttribute('data-sidebar-right-session') === sessionId && !seat.closest('[hidden]'))
}

/** Let DSH run its original link action after the source session owns the right sidebar. */
export function createNativeSidebarLink(ctx: any, selectSession: (sessionId: string) => boolean) {
  let pending: { timer?: ReturnType<typeof setTimeout> } | undefined

  function cancel(): void {
    if (pending?.timer !== undefined) clearTimeout(pending.timer)
    pending = undefined
  }

  function afterSelection(sessionId: string, run: () => void): void {
    cancel()
    const sidebar = ctx.get?.('sidebarRight')
    const notify = () => ctx.get?.('contextMenus')?.notify?.(translateMessage('无法打开原生侧边栏。'))
    if (!sessionId || typeof sidebar?.mounted?.getSnapshot !== 'function') {
      notify()
      return
    }

    const request: NonNullable<typeof pending> = {}
    const deadline = Date.now() + mountWait
    pending = request

    function fail(): void {
      if (pending !== request) return
      cancel()
      notify()
    }

    function check(): void {
      if (pending !== request) return
      // `mounted` publishes before React adopts the Session's sidebar store.
      if (sidebar.mounted.getSnapshot() === sessionId && hasNativeSidebarSeat(sessionId)) {
        cancel()
        try { run() } catch { notify() }
        return
      }
      if (Date.now() >= deadline) { fail(); return }
      request.timer = setTimeout(check, mountCheckInterval)
    }

    try {
      if (sidebar.mounted.getSnapshot() !== sessionId && !selectSession(sessionId)) { fail(); return }
    } catch { fail(); return }
    if (pending === request) request.timer = setTimeout(check, 0)
  }

  return { afterSelection, cancel }
}
