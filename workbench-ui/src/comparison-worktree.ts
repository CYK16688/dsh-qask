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
  worktrees: ComparisonWorktreeChoice[]
  branches?: string[]
  resumableBranches?: string[]
  canCreate?: boolean
  projectWorktree?: string
}

type ComparisonWorktreeChoice = WorktreeChoice & { cleanupId?: string; releasable?: true }
type CreateWorktreeChoice = Extract<ComparisonWorkspaceChoice, {mode: 'create'}>
type ListKey = { scope: string; revision: number }
type ListResult = { key: ListKey } & ({ options: ComparisonWorktreeOptions } | { error: string })

export interface WorktreeDeleteRequest {
  id: string
  path: string
  pauseList(): boolean
  restoreList(deleted: boolean, deletedBranch?: string): void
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
  released?: boolean
  pending?: boolean
  selection?: ComparisonWorkspaceChoice
  options?: ComparisonWorktreeOptions
  readOptions?(signal: AbortSignal): Promise<ComparisonWorktreeOptions>
  readGitStatus?(signal: AbortSignal): Promise<boolean>
  readOptionsScope?: string
  projectDirectory?: string
  worktreeDirectory?: string
  currentAllowed?: boolean
  currentReadOnly?: boolean
  busy?: boolean
  onChoose?(choice: ComparisonWorkspaceChoice): void | Promise<void>
  onBranch?(branch: string): Promise<void>
  retry?: ComparisonWorkspaceChoice
  onCancelSwitch?(): Promise<void>
  observedDirectory?: string
  onCreate?(choice: CreateWorktreeChoice): Promise<ComparisonWorktreeChoice & { branch: string }>
  onDelete?(item: WorktreeDeleteRequest): Promise<void>
  onWorkspace?(): void
  taskControls?: any
  onSettings(): void
}

const emptyFields = { baseRef: '', branch: '', directoryName: '' }
const fieldLabels = { baseRef: '起始分支或提交', branch: '分支名', directoryName: '目录名' } as const
const fieldDefaults = { baseRef: '默认当前提交', branch: '按工作树偏好生成', directoryName: '按工作树偏好生成' } as const
const WORKTREE_LIST_TIMEOUT_MS = 12_000

function normalizedPath(path: string): string {
  return path.replace(/[\\/]+/g, '/').replace(/\/$/, '') || '/'
}

function containingWorktree(directory: string | undefined, worktrees: WorktreeChoice[]): string | undefined {
  if (!directory) return
  const cwd = normalizedPath(directory)
  let match: {path: string; normalized: string} | undefined
  for (const {path} of worktrees) {
    const root = normalizedPath(path)
    if (cwd === root) return path
    if (cwd.startsWith(root.endsWith('/') ? root : root + '/') && (!match || root.length > match.normalized.length)) {
      match = {path, normalized: root}
    }
  }
  return match?.path
}

export function createComparisonWorktreeControl(React: ReactHost, { directWorktreeCleanupOnly = false, createWithDefaults = false } = {}) {
  const h = React.createElement
  const directoryGroup = () => directWorktreeCleanupOnly ? '切换工作目录' : '仓库工作树'
  const branchGroup = () => directWorktreeCleanupOnly ? '在当前目录切换 Git 分支' : '本地分支'
  const createFields: Array<keyof typeof emptyFields> = createWithDefaults
    ? ['branch'] : ['baseRef', 'branch', 'directoryName']
  const icon = (path: string) => h('svg', { className: 'dsh-multipane__icon', viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', strokeWidth: 1.65, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
  h('path', { d: path }))
  const branchIcon = () => icon('M6 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4Zm0 12a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM18 4a2 2 0 1 0 0 4 2 2 0 0 0 0-4ZM6 8v8m12-8c0 6-12 1-12 8')

  return function ComparisonWorktreeControl({
    id, title, cwd, branch, gitStatus: status, kind, historical, unconfirmed, cleanedAt, purgedAt, released, pending,
    selection, options, readOptions, readGitStatus, readOptionsScope, projectDirectory, worktreeDirectory, currentAllowed, currentReadOnly = true,
    busy, onChoose, onBranch, retry, onCancelSwitch, observedDirectory, onCreate, onDelete, onWorkspace, onSettings, taskControls,
  }: WorktreeProps): any {
    const gitStatus = status?.unavailable ? undefined : status
    const gitUnavailable = status?.unavailable === true
    const [open, setOpen] = React.useState(false)
    const [revision, setRevision] = React.useState(0)
    const [createView, setCreateView] = React.useState<ListKey | undefined>(undefined)
    const [fields, setFields] = React.useState(emptyFields)
    const [read, setRead] = React.useState<ListResult | undefined>(undefined)
    const [gitCheck, setGitCheck] = React.useState<{ key: ListKey; checked: boolean } | undefined>(undefined)
    const [localWorktrees, setLocalWorktrees] = React.useState<{ key: ListKey; items: ComparisonWorktreeChoice[] } | undefined>(undefined)
    const [changing, setChanging] = React.useState(false)
    const [checkingDelete, setCheckingDelete] = React.useState(false)
    const [feedback, setFeedback] = React.useState<{ key: ListKey; message?: string; error?: string } | undefined>(undefined)
    const changeInFlight = React.useRef(false)
    const trigger = React.useRef<any>(null)
    const popup = React.useRef<any>(null)
    const listBody = React.useRef<HTMLDivElement | null>(null)
    const listRestore = React.useRef<{ scope: string; scrollTop: number; path: string } | null>(null)
    const mounted = React.useRef(false)
    const shouldLoad = Boolean(readOptions)
    const shouldReadGit = Boolean(readGitStatus)
    const scope = JSON.stringify([shouldLoad, shouldReadGit, readOptionsScope, projectDirectory])
    const currentList = React.useRef({ scope, revision })
    if (currentList.current.scope !== scope || currentList.current.revision !== revision) currentList.current = { scope, revision }
    const key = currentList.current
    const result = read?.key === key ? read : undefined
    const loading = open && shouldLoad && !result
    const checkingGit = shouldReadGit && gitCheck?.key !== key
    const branchStatusUnavailable = shouldReadGit && gitCheck?.key === key && (!gitCheck.checked || !gitStatus)
    const loadError = result && 'error' in result ? result.error : undefined
    const view = createView === key ? 'create' : 'menu'
    const actionFeedback = feedback?.key === key ? feedback : undefined
    const created = localWorktrees?.key === key ? localWorktrees.items : []
    const popupId = 'dsh-comparison-worktree-' + id.replace(/[^\w-]/g, '-')
    const anchor = '--' + popupId
    const choices = shouldLoad ? result && 'options' in result ? result.options : undefined : options
    const projectTree = choices?.projectWorktree ?? projectDirectory
    const selectionPath = selection?.mode === 'existing' ? selection.path : undefined
    const selectedTree = selectionPath ? choices?.worktrees.find(tree => tree.path === selectionPath) : undefined
    const directory = pending && selectionPath ? selectionPath : cwd
    const directoryParts = directory?.split(/[\\/]/).filter(Boolean) ?? []
    const directoryLabel = directoryParts.length > 2 ? '…/' + directoryParts.slice(-2).join('/') : directory
    const current = pending ? selection?.mode === 'current' || (kind === 'shared' && !selection)
      : Boolean(cwd && cwd === projectDirectory)
    const byPath = new Map<string, ComparisonWorktreeChoice>()
    if (open) {
      for (const tree of created) byPath.set(tree.path, tree)
      for (const tree of choices?.worktrees ?? []) byPath.set(tree.path, tree)
    }
    const worktrees = [...byPath.values()]
    const selectedDirectory = pending ? current ? projectTree : selectionPath : worktreeDirectory ?? cwd
    const activeTree = cleanedAt || purgedAt || released ? undefined : !pending && worktreeDirectory
      ? worktrees.find(tree => normalizedPath(tree.path) === normalizedPath(worktreeDirectory))?.path
      : containingWorktree(selectedDirectory, worktrees)
    const createdOrder = new Map(created.map((tree, index) => [tree.path, index + 1]))
    const rank = (tree: WorktreeChoice) => tree.path === activeTree ? 0 : tree.path === projectTree ? 1 : createdOrder.has(tree.path) ? 2 : 3
    worktrees.sort((a, b) => rank(a) - rank(b) || (createdOrder.get(b.path) ?? 0) - (createdOrder.get(a.path) ?? 0) || a.path.localeCompare(b.path))
    const showActions = Boolean(onChoose || onCreate)
    const createDisabled = changing || checkingDelete || busy || loading || !choices?.git || choices.canCreate === false
    const directorySection = onChoose ? directoryGroup() : '工作目录'
    const label = released ? '目录已删除' : purgedAt ? '已永久删除' : cleanedAt ? '已回收' : unconfirmed ? '上次记录的工作目录'
      : kind === 'mainline' ? '主线工作目录'
        : current ? currentReadOnly ? '项目目录 · 只读' : '项目目录'
          : pending && !directory ? '待选择项目目录'
            : pending ? selection?.mode === 'existing' ? '已有工作树' : '开始时新建工作树'
              : kind === 'isolated' ? '独立工作树' : directory ? '工作目录' : '尚未分配工作目录'
    const selectedBranch = pending && !current
      ? selection?.mode === 'create' ? selection.branch : selectedTree?.branch
      : gitStatus ? gitStatus.branch : branch
    const displayBranch = selectedBranch ?? (pending && !current ? undefined : gitStatus?.commit?.slice(0, 8))
    const checkedOutBranches = new Set(worktrees.map(tree => tree.branch))
    const freeBranches = open && onBranch ? (choices?.branches ?? []).filter(item => item !== selectedBranch && !checkedOutBranches.has(item)) : []
    const resumableBranches = new Set(open ? choices?.resumableBranches : undefined)
    const changeLabel = gitUnavailable ? 'Git 状态暂不可用' : gitStatus && (gitStatus.conflicts ? `${gitStatus.conflicts} 个冲突`
      : gitStatus.changed ? `${gitStatus.changed} 个改动` : '工作区干净')
    const gitSummary = gitStatus?.shared ? `共享目录 · ${changeLabel}` : changeLabel
    const name = pending && selection?.mode === 'create'
      ? selection.branch || selection.directoryName || '新建工作树'
      : pending && !selection && kind === 'isolated' ? '独立工作树'
        : directory ? worktreeLabel({ path: directory, branch: displayBranch }) : '工作树'

    React.useEffect(() => {
      mounted.current = true
      return () => { mounted.current = false }
    }, [])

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
      if (view === 'menu' && (loading || listRestore.current?.scope === scope)) {
        listBody.current?.focus({ preventScroll: true })
        return
      }
      const target = view === 'create' ? menu?.querySelector('input')
        : menu?.querySelector('[aria-current="true"] button:not(:disabled):not(.dsh-comparison__worktree-delete)') ??
          menu?.querySelector('button:not(:disabled):not(.dsh-comparison__worktree-delete)') ?? menu?.querySelector('[tabindex="0"]')
      target?.focus({ preventScroll: true })
    }, [open, view, key])

    React.useEffect(() => {
      if (!open || !shouldLoad || !readOptions) return
      const controller = new AbortController()
      const timeout = setTimeout(() => {
        controller.abort()
        if (currentList.current === key) setRead({ key, error: '读取工作树超时。' })
      }, WORKTREE_LIST_TIMEOUT_MS)
      void readOptions(controller.signal).then((value) => {
        if (!controller.signal.aborted && currentList.current === key) setRead({ key, options: value })
      }).catch((failure) => {
        if (!controller.signal.aborted && currentList.current === key) {
          setRead({ key, error: failure instanceof Error ? failure.message : String(failure) })
        }
      }).finally(() => clearTimeout(timeout))
      return () => { clearTimeout(timeout); controller.abort() }
    }, [open, key])

    React.useEffect(() => {
      if (!open || !readGitStatus) return
      const controller = new AbortController()
      const finish = (checked: boolean) => {
        if (!controller.signal.aborted && currentList.current === key) setGitCheck({ key, checked })
      }
      void readGitStatus(controller.signal).then(finish, () => finish(false))
      return () => controller.abort()
    }, [open, key, shouldReadGit])

    React.useEffect(() => {
      const restore = listRestore.current
      if (!open || view !== 'menu' || loading || !restore || !listBody.current) return
      listRestore.current = null
      if (restore.scope !== scope || loadError) return
      const rows = Array.from(listBody.current.querySelectorAll<HTMLElement>('[data-worktree-path]'))
      const target = rows.find(row => row.dataset.worktreePath === restore.path) ?? listBody.current
      target.focus({ preventScroll: true })
      listBody.current.scrollTop = restore.scrollTop
    }, [open, view, key, loading, loadError])

    function close(): void {
      const menu = popup.current
      const active = menu?.ownerDocument?.activeElement
      setOpen(false)
      if (menu && (menu.contains(active) || active === menu.ownerDocument.body)) {
        trigger.current?.focus({ preventScroll: true })
      }
    }

    async function checkDelete(id: string, path: string): Promise<void> {
      if (!onDelete || checkingDelete || loading || changeInFlight.current || busy) return
      const menu = popup.current
      let scrollTop = 0
      setFeedback(undefined)
      setCheckingDelete(true)
      try {
        await onDelete({ id, path,
          pauseList() {
            if (!isCurrentList()) return false
            if (menu && (popup.current !== menu || !menu.matches(':popover-open'))) return false
            scrollTop = listBody.current?.scrollTop ?? 0
            close()
            return true
          },
          restoreList(deleted) {
            if (!isCurrentList()) return
            const index = worktrees.findIndex(tree => tree.path === path)
            const nearbyPath = worktrees[index + 1]?.path ?? worktrees[index - 1]?.path
            listRestore.current = { scope, scrollTop, path: deleted ? nearbyPath ?? path : path }
            setRevision(previous => previous + 1)
            setOpen(true)
          },
        })
      } catch (failure) { reportError(failure) }
      finally { if (mounted.current) setCheckingDelete(false) }
    }

    function isCurrentList(): boolean { return mounted.current && currentList.current === key }

    function reportError(failure: unknown): void {
      if (isCurrentList()) setFeedback({ key, error: failure instanceof Error ? failure.message : String(failure) })
    }

    async function changeWorkspace(change: () => void | Promise<void>, closeOnSuccess = true): Promise<void> {
      if (changeInFlight.current || checkingDelete || busy) return
      changeInFlight.current = true
      setFeedback(undefined)
      setChanging(true)
      try {
        await change()
        if (closeOnSuccess && isCurrentList()) close()
      } catch (failure) { reportError(failure) }
      finally {
        changeInFlight.current = false
        if (mounted.current) setChanging(false)
      }
    }

    async function choose(choice: ComparisonWorkspaceChoice): Promise<void> {
      if (onChoose) await changeWorkspace(() => onChoose(choice))
    }

    async function copy(): Promise<void> {
      if (!directory) return
      try {
        await (globalThis as any).navigator.clipboard.writeText(directory)
        if (isCurrentList()) setFeedback({ key, message: '已复制目录' })
      } catch { if (isCurrentList()) setFeedback({ key, message: '复制失败，请选中上方路径手动复制。' }) }
    }

    function option(label: unknown, onClick: () => void, props: Record<string, unknown> = {}, leading?: any): any {
      return h('button', { type: 'button', className: 'dsh-multipane__button dsh-pane-worktree__option',
        onClick, disabled: changing || busy, ...props }, ...(leading ? [leading, label] : [label]))
    }

    function footerIcon(label: string, path: string, action: () => void): any {
      return h('button', { type: 'button', className: 'dsh-multipane__button dsh-multipane__button--icon',
        'aria-label': label, title: label, disabled: changing || busy, onClick: action }, icon(path))
    }

    function createWorktree(choice: CreateWorktreeChoice): Promise<void> {
      if (!onCreate) return choose(choice)
      return changeWorkspace(async () => {
        const tree = await onCreate(choice)
        if (!isCurrentList()) return
        setLocalWorktrees(previous => ({ key, items: [
          ...(previous?.key === key ? previous.items.filter(item => item.path !== tree.path) : []), tree,
        ] }))
        setFeedback({ key, message: `已新建工作树「${worktreeLabel(tree)}」，当前窗口继续使用原工作树。` })
        setCreateView(undefined)
      }, false)
    }

    function submitCreate(): void {
      const choice: CreateWorktreeChoice = { mode: 'create' }
      for (const key of createFields) {
        const value = fields[key].trim()
        if (value) choice[key] = value
      }
      void createWorktree(choice)
    }

    function showCreateForm(): void {
      setFeedback(undefined)
      setFields(!createWithDefaults && pending && selection?.mode === 'create'
        ? { baseRef: selection.baseRef ?? '', branch: selection.branch ?? '', directoryName: selection.directoryName ?? '' }
        : emptyFields)
      setCreateView(key)
    }

    return h('div', { className: 'dsh-pane-worktree dsh-comparison__worktree' },
      h('button', { type: 'button', ref: trigger, className: 'dsh-multipane__button dsh-pane-worktree__trigger',
        style: { anchorName: anchor }, title: [label, displayBranch, gitSummary, directory].filter(Boolean).join(' · '),
        'aria-label': `${title} 的工作树`, 'aria-haspopup': 'dialog', 'aria-expanded': open,
        'aria-description': [displayBranch, gitSummary].filter(Boolean).join(' · ') || undefined,
        'aria-controls': open ? popupId : undefined,
        onClick: () => {
          listRestore.current = null
          setRevision(previous => previous + 1)
          setOpen((previous) => !previous)
        } }, branchIcon(), h('span', null, name),
        (gitUnavailable || Boolean(gitStatus?.changed || gitStatus?.shared)) && h('span', { className: 'dsh-comparison__git-count',
          'aria-hidden': true, 'data-conflict': gitStatus?.conflicts ? 'true' : undefined },
          h('span', { className: 'dsh-comparison__git-count-text' }, gitStatus?.shared && '共享',
            gitStatus?.shared && gitStatus.changed > 0 && ' · ', gitUnavailable || gitStatus?.changed ? changeLabel : undefined)),
        h('span', { className: 'dsh-comparison__worktree-chevron' }, icon('m7 10 5 5 5-5'))),
      open && h('div', { id: popupId, ref: popup, popover: 'auto', role: 'dialog',
        className: 'dsh-pane-worktree__menu dsh-comparison__worktree-menu',
        'aria-label': `${title} 的工作树详情`, 'data-view': view, style: { positionAnchor: anchor } },
        view === 'menu' && h('div', { className: 'dsh-comparison__worktree-info' },
          h('strong', null, label, historical ? ' · 历史窗口' : ''),
          directory && h('code', { tabIndex: 0, 'aria-label': '工作目录路径', 'aria-description': directory,
            title: directory }, directoryLabel)),
        view === 'menu' && h('div', { ref: listBody, className: 'dsh-comparison__worktree-body', tabIndex: 0 },
          worktrees.length > 0 && directWorktreeCleanupOnly &&
            h('div', { className: 'dsh-comparison__worktree-section-label', 'aria-hidden': true }, directorySection),
          worktrees.length > 0 && h('ul', { className: 'dsh-comparison__worktree-list', 'aria-label': directorySection },
            ...worktrees.map(tree => {
              const active = tree.path === activeTree
              const treeName = worktreeLabel(tree)
              const useProject = tree.path === projectTree
              const owner = active ? undefined : tree.inUse
              const ownedByAnotherWorkbench = owner === '其他工作台'
              const usage = ownedByAnotherWorkbench ? '仍被其他工作台引用'
                : owner ? tree.releasable ? `关联「${owner}」` : `正在被「${owner}」使用` : undefined
              const treeLabel = useProject && onChoose ? '使用项目目录' : treeName
              const detail = active ? pending ? '已选择' : '当前窗口' : ownedByAnotherWorkbench ? '其他工作台' : owner ?? (useProject ? onChoose ? tree.branch : '项目目录'
                : createdOrder.has(tree.path) ? '刚创建' : undefined)
              const hint = [treeName, tree.path, usage ?? detail, usage && '共用时，文件改动会互相影响。'].filter(Boolean).join('\n')
              const cleanupId = !useProject && (tree.releasable || (!active && !tree.inUse)) ? tree.cleanupId : undefined
              const deleteLabel = (directWorktreeCleanupOnly ? '删除工作树目录 ' : '删除工作树 ') + treeName
              const name = h('span', { title: hint }, treeLabel)
              const status = detail && h('small', { title: usage ?? detail }, detail)
              return h('li', { key: tree.path, className: 'dsh-comparison__worktree-row', 'aria-current': active ? 'true' : undefined,
                'data-worktree-path': tree.path, tabIndex: -1 },
                onChoose
                  ? option(h('span', { className: 'dsh-comparison__worktree-entry' }, name, status), () => {
                    if (active && (!useProject || current)) close()
                    else void choose(useProject ? { mode: 'current' } : { mode: 'existing', path: tree.path })
                  }, { disabled: changing || checkingDelete || busy || (useProject && !currentAllowed),
                    'aria-label': usage && !useProject ? `${treeName} · ${usage}` : treeLabel,
                    'aria-description': usage ? '共用时，文件改动会互相影响。' : detail,
                    title: useProject && !currentAllowed ? '并行修改需要独立工作树' : hint })
                  : h('div', { className: 'dsh-comparison__worktree-entry dsh-comparison__worktree-entry--readonly' }, name, status),
                onDelete && cleanupId ? h('button', { type: 'button',
                    className: 'dsh-multipane__button dsh-multipane__button--icon dsh-comparison__worktree-delete',
                    'aria-label': deleteLabel, title: deleteLabel, disabled: checkingDelete || loading || changing || busy,
                    onClick: () => { void checkDelete(cleanupId, tree.path) } }, icon('m7 7 10 10m0-10L7 17'))
                  : active && h('span', { className: 'dsh-comparison__worktree-current', title: '当前工作树', 'aria-hidden': true }, icon('m6 12 4 4 8-8')))
            })),
          onBranch && freeBranches.length > 0 && h('div', { className: 'dsh-comparison__worktree-branch-section' },
            h('div', { className: 'dsh-comparison__worktree-section-label', 'aria-hidden': true }, branchGroup()),
            h('ul', { className: 'dsh-comparison__worktree-list', 'aria-label': branchGroup() },
              ...freeBranches.map(branch => {
                const reserved = resumableBranches.has(branch)
                const hint = reserved ? '此分支用于重建原会话的工作树。' : `在当前目录切换到 ${branch}`
                return h('li', { key: branch, className: 'dsh-comparison__worktree-row' },
                  option(reserved ? h('span', { className: 'dsh-comparison__worktree-entry' },
                    h('span', {title: branch}, branch), h('small', null, '续聊保留')) : branch,
                  () => { void changeWorkspace(() => onBranch(branch)) }, {
                    disabled: reserved || loading || changing || checkingDelete || busy || checkingGit || branchStatusUnavailable || Boolean(gitStatus?.changed),
                    title: hint, 'aria-label': reserved ? branch : undefined, 'aria-description': reserved ? hint : undefined,
                  }))
              })),
            checkingGit && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' }, '正在检查 Git 改动…'),
            branchStatusUnavailable && !gitUnavailable &&
              h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' }, 'Git 状态暂不可用'),
            !checkingGit && !branchStatusUnavailable && Boolean(gitStatus?.changed) && h('p', { className: 'dsh-comparison__worktree-feedback' },
              '当前工作树有未提交改动，处理改动后可切换分支。')),
          gitUnavailable && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' }, changeLabel),
          gitStatus && Boolean(gitStatus.shared || gitStatus.changed || gitStatus.conflicts || gitStatus.ahead || gitStatus.behind || gitStatus.files.length) &&
            h('div', { className: 'dsh-comparison__git-details' },
            h('div', null, gitStatus.shared && '共享目录 · ', changeLabel,
              Boolean(gitStatus.ahead) && ` · 相对上游领先 ${gitStatus.ahead} 个提交`,
              Boolean(gitStatus.behind) && ` · 相对上游落后 ${gitStatus.behind} 个提交`),
            gitStatus.files.length > 0 && h('ul', { 'aria-label': '未提交文件' }, ...gitStatus.files.map(file =>
              h('li', { key: file.path }, h('code', { title: file.path }, file.path),
                h('small', null, file.conflict ? '冲突' : file.untracked ? '未跟踪' :
                  file.staged && file.unstaged ? '部分暂存' : file.staged ? '已暂存' : '未暂存')))),
            gitStatus.changed > gitStatus.files.length && h('small', null, `另有 ${gitStatus.changed - gitStatus.files.length} 个文件`)),
          gitStatus?.shared && h('p', { className: 'dsh-comparison__worktree-feedback' },
            '这个目录正被多个窗口共用，一个窗口的文件改动会影响其他窗口。'),
          taskControls,
          observedDirectory && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' },
            '原生会话已移到 ', h('code', null, observedDirectory), '。请选择工作树，重新绑定会话权限。'),
          retry && onChoose && onCancelSwitch && h('div', { className: 'dsh-multipane__actions' },
            option('重试切换', () => { void choose(retry) }),
            option('放弃切换', () => { void changeWorkspace(onCancelSwitch) })),
          loading && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' }, '读取工作树…'),
          loadError && h('div', { className: 'dsh-comparison__worktree-feedback' },
            h('p', { role: 'alert' }, loadError),
            option('重新读取工作树', () => setRevision(previous => previous + 1))),
          !loading && choices && (!choices.git || choices.canCreate === false || !worktrees.length) && h('p',
            { className: 'dsh-comparison__worktree-feedback' }, !choices.git
              ? '此项目尚未使用 Git，各窗口共享项目目录。' : choices.canCreate === false
                ? '项目尚无提交，完成首次提交后可新建工作树。' : '此项目没有可列出的工作树。')),
        checkingDelete && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' }, '正在检查工作树…'),
        view === 'menu' && h('div', { className: 'dsh-comparison__worktree-footer' },
          h('div', { className: 'dsh-comparison__worktree-actions' },
            onChoose && !byPath.has(projectTree ?? '') &&
              option('使用项目目录', () => { if (current) close(); else void choose({ mode: 'current' }) },
                { 'aria-current': current ? 'true' : undefined, disabled: changing || busy || !projectDirectory || !currentAllowed,
                  title: currentAllowed ? projectDirectory : '并行修改需要独立工作树' }),
            showActions && option('新建工作树', () => {
              if (createWithDefaults) void createWorktree({ mode: 'create' })
              else showCreateForm()
            }, { className: 'dsh-multipane__button dsh-comparison__worktree-create-action',
              disabled: createDisabled }, icon('M12 5v14M5 12h14')),
            showActions && createWithDefaults && option('指定分支名…', showCreateForm, { disabled: createDisabled }),
            onWorkspace && option('选择项目目录', () => { close(); onWorkspace() }),
            h('div', { className: 'dsh-comparison__worktree-utilities' },
              directory && footerIcon('复制目录', 'M9 9h11v11H9zM15 5H5v10', () => { void copy() }),
              footerIcon('工作树设置', 'M4 7h16M4 17h16M8 4v6m8 4v6', () => { close(); onSettings() })))),
        view === 'create' && h('div', { className: 'dsh-comparison__worktree-create', role: 'group', 'aria-label': '新建工作树',
          onKeyDown: (event: any) => {
            if (event.key !== 'Enter' || event.target?.tagName !== 'INPUT' || event.nativeEvent?.isComposing) return
            event.preventDefault()
            event.stopPropagation()
            submitCreate()
          } },
          ...createFields.map(key =>
            h('label', { key }, createWithDefaults ? 'Git 分支名' : fieldLabels[key],
              h('input', { className: 'dsh-multipane__field', value: fields[key],
                placeholder: createWithDefaults ? '留空自动生成'
                  : onCreate && key === 'baseRef' ? '默认项目目录的当前提交' : fieldDefaults[key],
                disabled: changing || busy, autoComplete: 'off', spellCheck: false, maxLength: 240,
                onChange: (event: any) => {
                  const value = event.currentTarget.value
                  setFields((previous) => ({ ...previous, [key]: value }))
                } }))),
          h('div', { className: 'dsh-multipane__actions' },
            h('button', { type: 'button', className: 'dsh-multipane__button', disabled: changing || busy,
              onClick: () => setCreateView(undefined) }, '返回'),
            h('button', { type: 'button', className: 'dsh-multipane__button dsh-multipane__button--primary',
              disabled: changing || busy, onClick: submitCreate }, onCreate ? '新建' : pending ? '确认' : '新建并使用'))),
        actionFeedback?.error && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'alert' }, actionFeedback.error),
        actionFeedback?.message && h('p', { className: 'dsh-comparison__worktree-feedback', role: 'status' }, actionFeedback.message)),
    )
  }
}
