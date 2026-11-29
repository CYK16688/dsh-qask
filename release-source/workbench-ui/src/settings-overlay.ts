interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
}

export function createSettingsOverlay(React: ReactHost, Modal?: any) {
  const h = React.createElement
  return function SettingsOverlay({ children, onClose }: { children: any; onClose(): void }): any {
    const dialog = React.useRef<{ showModal?(): void; close?(): void } | null>(null)
    React.useEffect(() => {
      if (Modal) return
      const previous = (globalThis as any).document?.activeElement
      dialog.current?.showModal?.()
      return () => { dialog.current?.close?.(); previous?.focus?.() }
    }, [])
    const props = { className: 'dsh-comparison__settings-modal', 'aria-label': '请外援设置' }
    return Modal ? h(Modal, { ...props, open: true, title: '请外援设置', headless: true, backdropBlur: false, shortcutModal: true, onClose }, children)
      : h('dialog', { ...props, ref: dialog, onCancel: (event: any) => { event.preventDefault(); onClose() },
        onClick: (event: any) => { if (event.target === event.currentTarget) onClose() } }, children)
  }
}
