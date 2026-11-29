const FOREGROUND_EVENT_WINDOW_MS = 150

export function subscribeToForeground(onForeground: () => void, onBackground?: () => void) {
  const document = globalThis.document
  let focused = document?.hasFocus?.() ?? true
  let previous: { event: 'focus' | 'visibilitychange'; time: number } | undefined

  const isActive = () => focused && document?.visibilityState !== 'hidden'

  function notify(event: 'focus' | 'visibilitychange'): void {
    if (!isActive()) return
    const time = Date.now()
    // Restoring the window can emit both events for the same transition.
    if (previous && previous.event !== event && time >= previous.time && time - previous.time < FOREGROUND_EVENT_WINDOW_MS) return
    previous = { event, time }
    onForeground()
  }

  const background = () => {
    previous = undefined
    onBackground?.()
  }
  const focus = () => {
    focused = true
    notify('focus')
  }
  const blur = () => {
    focused = false
    background()
  }
  const visibility = () => {
    if (document?.visibilityState === 'hidden') background()
    else notify('visibilitychange')
  }

  globalThis.addEventListener?.('focus', focus)
  globalThis.addEventListener?.('blur', blur)
  document?.addEventListener?.('visibilitychange', visibility)
  return { isActive, dispose() {
    globalThis.removeEventListener?.('focus', focus)
    globalThis.removeEventListener?.('blur', blur)
    document?.removeEventListener?.('visibilitychange', visibility)
  } }
}
