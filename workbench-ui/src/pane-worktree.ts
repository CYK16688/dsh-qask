export interface WorktreeChoice { path: string; branch?: string }

export type WorktreeAction = { mode: 'current' | 'create' } | { mode: 'existing'; path: string }

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T): [T, (next: T | ((previous: T) => T)) => void]
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
}

interface PaneWorktreeProps {
  paneId: string
  paneTitle: string
  workspace: string
  current?: WorktreeChoice | null
  cwd?: string
  status?: 'unavailable' | 'unconfirmed'
  worktrees: readonly WorktreeChoice[]
  busy: boolean
  changing: boolean
  onChoose: (action: WorktreeAction) => void
}

export function worktreeLabel(tree: WorktreeChoice): string {
  const generated = /^multipane\/([\da-f]{8})-[\da-f-]+$/i.exec(tree.branch ?? '')
  if (generated) return `multipane/${generated[1]}`
  return tree.branch || tree.path.split(/[\\/]/).filter(Boolean).at(-1) || tree.path
}

const icons = {
  branch: 'M6 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM6 8v8m12-8c0 6-12 1-12 8',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z',
  add: 'M12 5v14M5 12h14',
  down: 'm6 9 6 6 6-6',
  check: 'm5 12 4 4 10-10',
} as const

export function createPaneWorktreeControl(React: ReactHost) {
  const h = React.createElement

  function icon(name: keyof typeof icons): any {
    return h('svg', { className: 'dsh-multipane__icon', viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: icons[name] }))
  }

  return function PaneWorktreeControl({ paneId, paneTitle, workspace, current, cwd, status, worktrees, busy, changing, onChoose }: PaneWorktreeProps): any {
    const [open, setOpen] = React.useState(false)
    const trigger = React.useRef<any>(null)
    const popup = React.useRef<any>(null)
    const id = 'dsh-pane-worktree-' + paneId.replace(/[^\w-]/g, '-')
    const anchor = '--' + id
    const linked = current && current.path !== workspace ? current : null
    const directory = cwd ?? linked?.path ?? workspace
    const inWorkspace = !status && directory === workspace
    const warning = status === 'unavailable' ? '工作目录不可用' : status === 'unconfirmed' ? '工作目录未确认' : undefined
    const label = warning ?? (linked ? worktreeLabel(linked) : inWorkspace ? '工作树' : worktreeLabel({ path: directory }))
    const available = worktrees.filter((tree) => tree.path !== workspace)

    React.useEffect(() => {
      const menu = popup.current
      if (!open || !menu) return
      const dismiss = (event: { newState?: string }) => {
        if (event.newState === 'closed') setOpen(false)
      }
      menu.addEventListener('toggle', dismiss)
      menu.showPopover?.({ source: trigger.current })
      const first = menu.querySelector('[aria-current="true"]') ?? menu.querySelector('button:not(:disabled)')
      first?.focus({ preventScroll: true })
      return () => {
        menu.removeEventListener('toggle', dismiss)
        if (menu.matches?.(':popover-open')) menu.hidePopover()
      }
    }, [open])

    function choose(action: WorktreeAction, alreadySelected: boolean): void {
      setOpen(false)
      trigger.current?.focus({ preventScroll: true })
      if (!alreadySelected) onChoose(action)
    }

    function option(label: string, symbol: keyof typeof icons, action: WorktreeAction, selected = false, title?: string, disabled = false): any {
      return h('button', { key: action.mode === 'existing' ? action.path : action.mode, type: 'button',
        className: 'dsh-multipane__button dsh-pane-worktree__option', title,
        disabled: busy || disabled, 'aria-current': selected ? 'true' : undefined,
      onClick: () => choose(action, selected) },
      icon(symbol), h('span', null, label), selected && icon('check'))
    }

    return h('div', { className: 'dsh-pane-worktree' },
      h('button', { type: 'button', ref: trigger, className: 'dsh-multipane__button dsh-pane-worktree__trigger',
        style: { anchorName: anchor }, title: warning ? `${warning} · ${directory}` : inWorkspace ? '工作树 · 当前目录' : directory,
        'aria-label': paneTitle + ' 的工作树', 'aria-haspopup': 'dialog', 'aria-controls': open ? id : undefined,
        'aria-description': warning,
        'aria-expanded': open, 'aria-busy': changing || undefined, disabled: !workspace || busy,
        onClick: () => setOpen((previous) => !previous) },
      icon('branch'), h('span', null, changing ? '切换中…' : label), icon('down')),
      open && h('div', { id, ref: popup, popover: 'auto', className: 'dsh-pane-worktree__menu', role: 'dialog',
        'aria-label': '选择工作树', style: { positionAnchor: anchor } },
      h('div', { className: 'dsh-pane-worktree__choices' },
        option('使用当前目录', 'folder', { mode: 'current' }, inWorkspace, workspace),
        option('新建工作树', 'add', { mode: 'create' }, false,
          worktrees.length ? undefined : '当前目录需要是 Git 仓库', !worktrees.length)),
      available.length > 0 && h('div', { className: 'dsh-pane-worktree__existing' },
        h('div', { className: 'dsh-pane-worktree__section-label' }, '已有工作树'),
        ...available.map((tree) => option(worktreeLabel(tree), 'branch', { mode: 'existing', path: tree.path },
          !status && tree.path === directory, tree.path)))),
    )
  }
}
