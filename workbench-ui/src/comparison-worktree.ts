import type { ComparisonWorkspaceChoice } from '../../workbench-core/src/comparison-types.js'
import type { ComparisonGitStatus } from '../../workbench-core/src/comparison-git-status.js'
import { worktreeLabel, type WorktreeChoice } from './pane-worktree.js'

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T | (() => T)): [T, (next: T | ((previous: T) => T)) => void]
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
}

export interface ComparisonWorktreeOptions {
  git: boolean
  worktrees: WorktreeChoice[]
  canCreate?: boolean
}

interface WorktreeProps {
  id: string
  title: string
  cwd?: string
  branch?: string
  gitStatus?: ComparisonGitStatus
  kind: 'mainline' | 'isolated' | 'shared' | 'directory'
  historical?: boolean
  unconfirmed?: boolean
  cleanedAt?: string
  purgedAt?: string
  pending?: boolean
  selection?: ComparisonWorkspaceChoice
  options?: ComparisonWorktreeOptions
  readOptions?(signal: AbortSignal): Promise<ComparisonWorktreeOptions>
  projectDirectory?: string
  currentAllowed?: boolean
  currentReadOnly?: boolean
  busy?: boolean
  onChoose?(choice: ComparisonWorkspaceChoice): void | Promise<void>
  onWorkspace?(): void
  taskControls?: any
  onSettings(): void
}

const emptyFields = { baseRef: '', branch: '', directoryName: '' }
const fieldLabels = { baseRef: '起始分支或提交', branch: '分支名', directoryName: '目录名' } as const
const fieldDefaults = { baseRef: '默认当前提交', branch: '按工作树偏好生成', directoryName: '按工作树偏好生成' } as const

export function createComparisonWorktreeControl(React: ReactHost) {
  const h = React.createElement
  const branchIcon = () => h('svg', { className: 'dsh-multipane__icon', viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
  h('path', { d: 'M6 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM6 8v8m12-8c0 6-12 1-12 8' }))

  return function ComparisonWorktreeControl({
    id, title, cwd, branch, gitStatus, kind, historical, unconfirmed, cleanedAt, purgedAt, pending,
    selection, options, readOptions, projectDirectory, currentAllowed, currentReadOnly = true, busy, onChoose, onWorkspace, onSettings, taskControls,
  }: WorktreeProps): any {
    const [open, setOpen] = React.useState(false)
    const [view, setView] = React.useState<'menu' | 'existing' | 'create'>('menu')
    const [fields, setFields] = React.useState(emptyFields)
    const [loaded, setLoaded] = React.useState<ComparisonWorktreeOptions | undefined>(undefined)
    const [loading, setLoading] = React.useState(false)
    const [changing, setChanging] = React.useState(false)
    const [message, setMessage] = React.useState('')
    const [error, setError] = React.useState('')
    const trigger = React.useRef<any>(null)
    const popup = React.useRef<any>(null)
    const popupId = 'dsh-comparison-worktree-' + id.replace(/[^\w-]/g, '-')
    const anchor = '--' + popupId
    const choices = options ?? loaded
    const worktrees = choices?.worktrees.filter((tree) => tree.path !== projectDirectory) ?? []
    const selectedTree = selection?.mode === 'existing' ? worktrees.find((tree) => tree.path === selection.path) : undefined
    const directory = pending && selection?.mode === 'existing' ? selection.path : cwd
    const current = pending ? selection?.mode === 'current' || (kind === 'shared' && !selection)
      : Boolean(cwd && cwd === projectDirectory)
    const label = purgedAt ? '已永久删除' : cleanedAt ? '已回收' : unconfirmed ? '上次记录的工作目录'
      : kind === 'mainline' ? '主线工作目录'
        : current ? currentReadOnly ? '项目目录 · 只读' : '项目目录'
          : pending && !directory ? '待选择项目目录'
            : pending ? selection?.mode === 'existing' ? '已有工作树' : '开始时新建工作树'
              : kind === 'isolated' ? '独立工作树' : directory ? '工作目录' : '尚未分配工作目录'
    const displayBranch = pending && !current
      ? selection?.mode === 'create' ? selection.branch : selectedTree?.branch
      : gitStatus ? gitStatus.branch ?? gitStatus.commit : branch
    const changeLabel = gitStatus && (gitStatus.conflicts ? `${gitStatus.conflicts} 个冲突`
      : gitStatus.changed ? `${gitStatus.changed} 个改动` : '工作区干净')
    const gitSummary = gitStatus?.shared ? `共享目录 · ${changeLabel}` : changeLabel
    const name = pending && selection?.mode === 'create'
      ? selection.branch || selection.directoryName || '新建工作树'
      : pending && !selection && kind === 'isolated' ? '独立工作树'
        : directory ? worktreeLabel({ path: directory, branch: displayBranch }) : '工作树'

    React.useEffect(() => {
      const menu = popup.current
      if (!open || !menu) return
      const dismiss = (event: { newState?: string }) => { if (event.newState === 'closed') setOpen(false) }
      menu.addEventListener('toggle', dismiss)
      menu.showPopover?.({ source: trigger.current })
      return () => {
        menu.removeEventListener('toggle', dismiss)
        if (menu.matches?.(':popover-open')) menu.hidePopover()
      }
    }, [open])

    React.useEffect(() => {
      if (!open) return
      const menu = popup.current
      const target = view === 'create'
        ? menu?.querySelector('input')
        : menu?.querySelector('[aria-current="true"]') ?? menu?.querySelector('button:not(:disabled)')
      target?.focus({ preventScroll: true })
    }, [open, view])

    const shouldLoad = Boolean(onChoose && readOptions)
    React.useEffect(() => {
      if (!open || !shouldLoad || !readOptions) return
      const controller = new AbortController()
      setLoading(true)
      void readOptions(controller.signal).then((value) => {
        if (!controller.signal.aborted) setLoaded(value)
      }).catch((failure) => {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
      }).finally(() => { if (!controller.signal.aborted) setLoading(false) })
      return () => controller.abort()
    }, [open, shouldLoad])

    function close(): void {
      const menu = popup.current
      const active = menu?.ownerDocument?.activeElement
      setOpen(false)
      if (menu && (menu.contains(active) || active === menu.ownerDocument.body)) {
        trigger.current?.focus({ preventScroll: true })
      }
    }

    async function choose(choice: ComparisonWorkspaceChoice): Promise<void> {
      if (!onChoose || changing || busy) return
      setError('')
      setChanging(true)
      try {
        await onChoose(choice)
        close()
      } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
      finally { setChanging(false) }
    }

    async function copy(): Promise<void> {
      if (!directory) return
      try {
        await (globalThis as any).navigator.clipboard.writeText(directory)
        setMessage('已复制目录')
      } catch { setMessage('复制失败，请选中上方路径手动复制。') }
    }

    function option(label: string, onClick: () => void, props: Record<string, unknown> = {}): any {
      return h('button', { type: 'button', className: 'dsh-multipane__button dsh-pane-worktree__option',
        onClick, disabled: changing || busy, ...props }, label)
    }

    function submitCreate(): void {
      const choice: ComparisonWorkspaceChoice = { mode: 'create' }
      for (const key of Object.keys(emptyFields) as Array<keyof typeof emptyFields>) {
        const value = fields[key].trim()
        if (value) choice[key] = value
      }
      void choose(choice)
    }

    return h('div', { className: 'dsh-pane-worktree dsh-comparison__worktree' },
      h('button', { type: 'button', ref: trigger, className: 'dsh-multipane__button dsh-pane-worktree__trigger',
        style: { anchorName: anchor }, title: [label, displayBranch, gitSummary, directory].filter(Boolean).join(' · '),
        'aria-label': title + ' 的工作树', 'aria-haspopup': 'dialog', 'aria-expanded': open,
        'aria-description': gitSummary,
        'aria-controls': open ? popupId : undefined,
        onClick: () => {
          setMessage(''); setError(''); setView('menu'); setLoaded(undefined); setLoading(false)
          setOpen((previous) => !previous)
        } }, branchIcon(), h('span', null, name),
        Boolean(gitStatus?.changed || gitStatus?.shared) && h('span', { className: 'dsh-comparison__git-count',
          'data-conflict': gitStatus?.conflicts ? 'true' : undefined }, gitStatus?.shared && '共享',
          gitStatus?.shared && gitStatus.changed > 0 && ' · ', gitStatus?.changed ? changeLabel : undefined)),
      open && h('div', { id: popupId, ref: popup, popover: 'auto', role: 'dialog',
        className: 'dsh-pane-worktree__menu dsh-comparison__worktree-menu',
        'aria-label': title + ' 的工作树详情', style: { positionAnchor: anchor } },
        view === 'menu' && h('div', { className: 'dsh-comparison__worktree-info' },
          h('strong', null, label, historical ? ' · 历史窗口' : ''),
          displayBranch && h('span', { className: 'dsh-comparison__worktree-branch' }, displayBranch),
          directory && h('code', { tabIndex: 0, 'aria-label': '工作目录路径' }, directory)),
        view === 'menu' && gitStatus && h('div', { className: 'dsh-comparison__git-details' },
          h('div', null, gitStatus.shared && '共享目录 · ', changeLabel,
            Boolean(gitStatus.ahead) && ` · 领先 ${gitStatus.ahead} 个提交`,
            Boolean(gitStatus.behind) && ` · 落后 ${gitStatus.behind} 个提交`),
          gitStatus.files.length > 0 && h('ul', { 'aria-label': '未提交文件' }, ...gitStatus.files.map(file =>
            h('li', { key: file.path }, h('code', { title: file.path }, file.path),
              h('small', null, file.conflict ? '冲突' : file.untracked ? '未跟踪' :
                file.staged && file.unstaged ? '部分暂存' : file.staged ? '已暂存' : '未暂存')))),
          gitStatus.changed > gitStatus.files.length && h('small', null, `另有 ${gitStatus.changed - gitStatus.files.length} 个文件`)),
        view === 'menu' && taskControls,
        view === 'menu' && onChoose && h('div', { className: 'dsh-pane-worktree__choices' },
          option('使用项目目录', () => { if (current) close(); else void choose({ mode: 'current' }) },
            { 'aria-current': current ? 'true' : undefined, disabled: changing || busy || !projectDirectory || !currentAllowed,
              title: currentAllowed ? projectDirectory : '并行试做需要独立工作树' }),
          option('选择已有工作树', () => setView('existing'), { disabled: changing || busy || loading || !choices?.git }),
          option('新建工作树', () => {
            setFields(pending && selection?.mode === 'create'
              ? { baseRef: selection.baseRef ?? '', branch: selection.branch ?? '', directoryName: selection.directoryName ?? '' }
              : emptyFields)
            setView('create')
          }, { disabled: changing || busy || loading || !choices?.git || choices.canCreate === false }),
          loading && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' }, '读取工作树…'),
          !loading && choices && (!choices.git || choices.canCreate === false) && h('p',
            { className: 'dsh-comparison__worktree-feedback' }, choices.git
              ? '项目尚无提交，完成首次提交后可新建工作树。' : '此项目尚未使用 Git，各窗口共享项目目录。')),
        view === 'existing' && h('div', { className: 'dsh-pane-worktree__choices' },
          option('返回', () => setView('menu')),
          !worktrees.length && h('p', { className: 'dsh-comparison__worktree-feedback' }, '此项目没有其他工作树。'),
          ...worktrees.map((tree) => {
            const active = Boolean(pending || cwd) && (selection?.mode === 'existing' ? selection.path : cwd) === tree.path
            return option(worktreeLabel(tree), () => { if (active) close(); else void choose({ mode: 'existing', path: tree.path }) },
              { key: tree.path, title: tree.path, 'aria-current': active ? 'true' : undefined })
          })),
        view === 'create' && h('div', { className: 'dsh-comparison__worktree-create', role: 'group', 'aria-label': '新建工作树',
          onKeyDown: (event: any) => {
            if (event.key !== 'Enter' || event.target?.tagName !== 'INPUT' || event.nativeEvent?.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            submitCreate()
          } },
          ...Object.entries(fieldLabels).map(([field, label]) => {
            const key = field as keyof typeof emptyFields
            return h('label', { key }, label,
              h('input', { className: 'dsh-multipane__field', value: fields[key], placeholder: fieldDefaults[key],
                disabled: changing || busy, autoComplete: 'off', spellCheck: false, maxLength: 240,
                onChange: (event: any) => {
                  const value = event.currentTarget.value
                  setFields((previous) => ({ ...previous, [key]: value }))
                } }))
          }),
          h('div', { className: 'dsh-multipane__actions' },
            h('button', { type: 'button', className: 'dsh-multipane__button', disabled: changing || busy,
              onClick: () => setView('menu') }, '返回'),
            h('button', { type: 'button', className: 'dsh-multipane__button dsh-multipane__button--primary',
              disabled: changing || busy, onClick: submitCreate }, pending ? '确认' : '新建并使用'))),
        view === 'menu' && h('div', { className: onChoose ? 'dsh-pane-worktree__existing' : undefined },
          onWorkspace && option('选择项目目录', () => { close(); onWorkspace() }),
          directory && option('复制目录', () => { void copy() }),
          option('工作树设置', () => { close(); onSettings() })),
        error && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'alert' }, error),
        message && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' }, message)),
    )
  }
}
