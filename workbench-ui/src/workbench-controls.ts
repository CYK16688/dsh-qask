import type { BroadcastMode } from './host-contract.js'
import { layoutIcon } from './layout-icons.js'
import { PRESETS, MULTI_WINDOW_PRESETS } from './layout-ui.js'
import { BRAND_NAME } from '../../workbench-core/src/brand.js'

export const WORKBENCH_LABEL = BRAND_NAME

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(value: T): [T, (value: T | ((previous: T) => T)) => void]
  useRef<T>(value: T): { current: T }
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
}

interface WorkbenchControlsProps {
  layoutId: string
  enabled: boolean
  busy: boolean
  maximized: boolean
  panes: readonly { id: string; title: string }[]
  activePaneId?: string | null
  picker: any
  broadcastReady: boolean
  onBroadcast: (mode: BroadcastMode) => void
  onBroadcastResults: () => void
  onLayout: (id: typeof PRESETS[number]['id']) => void
  onMaximize: () => void
  onFocusPane: (id: string) => void
  onAdd: () => void
  onRefresh: () => void
  onExit: () => void
}

type Popover = 'panes' | 'settings'
const popoverId = { panes: 'dsh-multipane-pane-picker', settings: 'dsh-multipane-settings' } as const
const iconPaths = {
  panes: 'M4 5h4v4H4zM4 15h4v4H4zM12 7h8M12 17h8',
  maximize: 'M9 4H4v5m11-5h5v5M4 15v5h5m11-5v5h-5',
  restore: 'M4 9h5V4m11 5h-5V4M9 20v-5H4m11 5v-5h5',
  more: 'M5 12h.01M12 12h.01M19 12h.01',
  focus: 'M6 18 18 6m-9 0h9v9',
  add: 'M12 5v14M5 12h14',
  refresh: 'M19 10a7 7 0 1 0-.5 6M19 5v5h-5',
  back: 'm11 6-6 6 6 6m-6-6h14',
  send: 'M12 19V5m-6 6 6-6 6 6',
  results: 'M5 4h14v16H5zM8 9h8M8 13h8M8 17h5',
} as const

const css = (name: string): string => 'dsh-multipane__' + name

export function createWorkbenchControls(React: ReactHost) {
  const h = React.createElement

  function glyph(icon: keyof typeof iconPaths): any {
    return h('svg', { className: css('icon'), viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: icon === 'more' ? 3 : 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
      'aria-hidden': true, focusable: 'false' }, h('path', { d: iconPaths[icon] }))
  }

  function iconButton(label: string, content: any, action: () => void, attributes: Record<string, unknown> = {}): any {
    return h('button', { type: 'button', className: `${css('button')} ${css('button--icon')}`,
      title: label, 'aria-label': label, onClick: action, ...attributes }, content)
  }

  function WorkbenchControls(props: WorkbenchControlsProps): any {
    const [open, setOpen] = React.useState<Popover | null>(null)
    const toolbar = React.useRef<any>(null)
    const popup = React.useRef<any>(null)
    const quickTrigger = React.useRef<any>(null)
    const settingsTrigger = React.useRef<any>(null)

    function close(restoreFocus = false): void {
      setOpen(null)
      if (restoreFocus) (open === 'panes' ? quickTrigger : settingsTrigger).current?.focus()
    }

    React.useEffect(() => {
      const element = popup.current
      const owner = element?.ownerDocument
      if (!open || !owner) return
      const first = element.querySelector('[data-popover-first]:not(:disabled)') ?? element
      first.focus()
      const dismiss = (event: any) => {
        if (!toolbar.current?.contains(event.target)) close()
      }
      const dismissOnEscape = (event: any) => {
        if (event.key !== 'Escape' || !toolbar.current?.contains(event.target)) return
        event.preventDefault()
        event.stopPropagation()
        close(true)
      }
      owner.addEventListener('pointerdown', dismiss, true)
      owner.addEventListener('focusin', dismiss)
      owner.addEventListener('keydown', dismissOnEscape, true)
      return () => {
        owner.removeEventListener('pointerdown', dismiss, true)
        owner.removeEventListener('focusin', dismiss)
        owner.removeEventListener('keydown', dismissOnEscape, true)
      }
    }, [open])

    const toggle = (kind: Popover) => setOpen((previous) => previous === kind ? null : kind)
    const maximizeLabel = props.maximized ? '还原工作台' : '最大化工作台'

    function settingsAction(text: string, icon: keyof typeof iconPaths, run: () => void, disabled = false,
      first = false, shortcut?: string): any {
      return h('button', { type: 'button', className: `${css('button')} ${css('popover-action')}`, disabled,
        'data-popover-first': first || undefined, onClick: () => { close(true); run() } }, glyph(icon), text,
      shortcut && h('kbd', { className: css('popover-shortcut'), 'aria-hidden': true }, shortcut))
    }

    const panesPopover = open === 'panes' && h('div', { id: popoverId.panes, ref: popup, tabIndex: -1,
      className: css('popover'), role: 'dialog', 'aria-label': '快速选窗' },
    h('ul', { className: css('pane-picker') }, ...props.panes.map((pane, index) => h('li', { key: pane.id },
      h('button', { type: 'button', className: `${css('button')} ${css('pane-picker-focus')}`,
        title: '跳到 ' + pane.title, 'aria-label': '跳到 ' + pane.title, 'data-popover-first': index === 0 || undefined,
        'aria-current': pane.id === props.activePaneId ? 'true' : undefined,
        onClick: () => { close(); props.onFocusPane(pane.id) } }, h('span', null, pane.title), glyph('focus'))))),
    )

    const settingsPopover = open === 'settings' && h('div', { id: popoverId.settings, ref: popup, tabIndex: -1,
      className: css('popover'), role: 'dialog', 'aria-label': '工作台操作' },
    settingsAction('添加窗格', 'add', props.onAdd, !props.enabled || props.busy, true),
    settingsAction('刷新工作台', 'refresh', props.onRefresh, !props.enabled || props.busy),
    h('div', { className: css('popover-picker') }, props.picker),
    props.panes.length > 0 && h('div', { role: 'group', 'aria-label': '广播发送方式' },
      settingsAction('排队发送', 'send', () => props.onBroadcast('queue'), !props.broadcastReady, false, 'Enter'),
      settingsAction('引导发送', 'send', () => props.onBroadcast('steer'), !props.broadcastReady, false, '⌘/Ctrl + Enter')),
    settingsAction('返回对话', 'back', props.onExit),
    )

    return h('header', { className: css('header') },
      h('div', { className: css('header-leading') },
        h('h1', { className: css('title') }, WORKBENCH_LABEL),
        h('div', { role: 'group', 'aria-label': '窗口布局', className: css('layout') },
          ...MULTI_WINDOW_PRESETS.map((layout) => iconButton(layout.label + '布局', layoutIcon(h, layout.id), () => {
            close()
            props.onLayout(layout.id)
          }, { key: layout.id, 'data-layout-preset': layout.id, disabled: !props.enabled || props.busy,
            'aria-pressed': props.layoutId === layout.id }))),
      ),
      h('div', { className: css('toolbar'), ref: toolbar },
        h('button', { type: 'button', className: css('button'), 'aria-label': '广播结果', disabled: !props.enabled,
          onClick: () => { close(); props.onBroadcastResults() } }, glyph('results'), '广播结果'),
        iconButton('快速选窗', glyph('panes'), () => toggle('panes'), { ref: quickTrigger, 'aria-haspopup': 'dialog',
          'aria-expanded': open === 'panes', 'aria-controls': open === 'panes' ? popoverId.panes : undefined,
          disabled: props.panes.length === 0 }),
        iconButton(maximizeLabel, glyph(props.maximized ? 'restore' : 'maximize'), () => {
          close()
          props.onMaximize()
        }, { 'data-active': props.maximized || undefined }),
        iconButton('工作台操作', glyph('more'), () => toggle('settings'), { ref: settingsTrigger, 'aria-haspopup': 'dialog',
          'aria-expanded': open === 'settings', 'aria-controls': open === 'settings' ? popoverId.settings : undefined }),
        panesPopover,
        settingsPopover,
      ),
    )
  }

  return WorkbenchControls
}
