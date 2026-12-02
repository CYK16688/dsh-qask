import { browserStorage } from './browser-storage.js'
import { platformName } from '../../workbench-core/src/platform.js'
import type { WorkbenchArchiveFilter, WorkbenchGroup } from '../../workbench-core/src/comparison-types.js'

export const WORKBENCHES_CHANGED_EVENT = 'qask-workbenches-changed'

const archiveFilters: Record<WorkbenchArchiveFilter, { label: string; empty: string }> = {
  active: { label: '未归档', empty: '暂无未归档的工作台' },
  archived: { label: '已归档', empty: '暂无已归档的工作台' },
  all: { label: '全部', empty: '还没有保存的工作台' },
}

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void]
}

export interface WorkbenchGroupMenuActions {
  rename(): void
  setArchived?(archived: boolean): Promise<void>
}

export type OpenWorkbenchGroupMenu = (
  group: WorkbenchGroup,
  point: { x: number; y: number },
  actions?: WorkbenchGroupMenuActions,
) => boolean

interface GroupListProps {
  groups: WorkbenchGroup[]
  currentId?: string
  loading?: boolean
  disabled?: boolean
  error?: string
  onOpenGroup(group: WorkbenchGroup): void
  onOpenSession(sessionId: string): boolean | void
  onOpenSessionMenu?(sessionId: string, title: string, point: { x: number; y: number }): boolean
  onOpenGroupMenu?: OpenWorkbenchGroupMenu
  onRename(groupId: string, title: string): Promise<void>
  onNew(): void
  onForget?(group: WorkbenchGroup): void
  onDissolve?(group: WorkbenchGroup): void
  archiveFilter?: WorkbenchArchiveFilter
  onArchiveFilter?(filter: WorkbenchArchiveFilter): void
  onSetArchived?(group: WorkbenchGroup, archived: boolean): Promise<void>
}

const keyFor = (cwd: string) => 'dsh-multipane:last-workbench:' + cwd
export function canForgetWorkbench(entry: {
  phase: WorkbenchGroup['phase']; dismissedAt?: string; selectedRouteId?: string; canForget?: boolean;
}): boolean {
  return entry.canForget !== false && !entry.selectedRouteId &&
    (Boolean(entry.dismissedAt) || entry.phase === 'ready' || entry.phase === 'cancelled')
}

export function lastViewedWorkbench(cwd: string): string | undefined {
  try { return browserStorage()?.getItem(keyFor(cwd)) || undefined } catch { return undefined }
}

export function rememberWorkbench(cwd: string, runId: string): void {
  if (!cwd || !runId) return
  try { browserStorage()?.setItem(keyFor(cwd), runId) } catch {}
}

export function createWorkbenchGroupList(React: ReactHost) {
  const h = React.createElement
  const cls = (part: string) => 'dsh-workbench-groups__' + part
  const button = (content: any, props: Record<string, unknown>) =>
    h('button', { type: 'button', className: 'dsh-multipane__button', ...props }, content)
  const icon = (path: string) => h('svg', { viewBox: '0 0 16 16', width: 14, height: 14,
    fill: 'none', stroke: 'currentColor', strokeWidth: 1.4, strokeLinecap: 'round', strokeLinejoin: 'round',
    'aria-hidden': true }, h('path', { d: path }))

  return function WorkbenchGroupList({
    groups, currentId, loading, disabled, error, onOpenGroup, onOpenSession, onOpenSessionMenu, onRename, onNew, onForget,
    onOpenGroupMenu, onDissolve, archiveFilter = 'active', onArchiveFilter, onSetArchived,
  }: GroupListProps): any {
    const [expansion, setExpansion] = React.useState<Record<string, boolean>>({})
    const [edit, setEdit] = React.useState<{ id: string; value: string } | null>(null)
    const [saving, setSaving] = React.useState(false)
    const [feedback, setFeedback] = React.useState('')
    const [archiveStatus, setArchiveStatus] = React.useState('')

    async function save(group: WorkbenchGroup, value: string): Promise<void> {
      const title = value.trim()
      if (!title || saving || disabled) return
      setFeedback('')
      if (title === group.title) { setEdit(null); return }
      setSaving(true)
      try {
        await onRename(group.id, title)
        setEdit(null)
      } catch (failure) {
        setFeedback(failure instanceof Error ? failure.message : '无法保存工作台名称。')
      } finally { setSaving(false) }
    }

    async function setArchived(group: WorkbenchGroup, archived: boolean, trigger?: HTMLButtonElement): Promise<void> {
      if (!onSetArchived || saving || disabled) return
      setFeedback('')
      setArchiveStatus('')
      if (archiveFilter !== 'all' && trigger && trigger.ownerDocument.activeElement === trigger) {
        trigger.closest('.dsh-workbench-groups')?.querySelector('select')?.focus()
      }
      setSaving(true)
      try {
        await onSetArchived(group, archived)
        setArchiveStatus(archived ? `已归档「${group.title}」` : `已恢复「${group.title}」，可在未归档列表中找到。`)
      } catch (failure) {
        setFeedback(failure instanceof Error ? failure.message : (archived ? '无法归档工作台，请重试。' : '无法恢复工作台，请重试。'))
      } finally { setSaving(false) }
    }

    return h('section', { className: 'dsh-workbench-groups', 'aria-label': '工作台列表', 'aria-busy': loading || undefined },
      h('div', { className: cls('toolbar') },
        button([icon('M8 3v10M3 8h10'), '新建工作台'], { disabled: disabled || saving, onClick: onNew }),
        onArchiveFilter && h('select', { className: 'dsh-multipane__field',
          'aria-label': '工作台归档状态', value: archiveFilter, disabled,
          onChange: (event: { currentTarget: { value: WorkbenchArchiveFilter } }) => {
            setEdit(null)
            setFeedback('')
            setArchiveStatus('')
            onArchiveFilter(event.currentTarget.value)
          },
        }, ...Object.entries(archiveFilters).map(([value, { label }]) => h('option', { key: value, value }, label)))),
      loading && !groups.length && h('p', { role: 'status' }, '正在加载工作台…'),
      (error || feedback) && h('p', { role: 'alert' }, error || feedback),
      onSetArchived && h('div', { role: 'status', className: cls('status') }, archiveStatus),
      !loading && !error && !groups.length && h('p', null, archiveFilters[onArchiveFilter ? archiveFilter : 'all'].empty),
      h('ul', { className: cls('list') }, ...groups.map((group) => {
        const expanded = expansion[group.id] ?? group.id === currentId
        const childId = 'dsh-workbench-members-' + group.id
        const activeEdit = edit?.id === group.id ? edit : null
        const groupMenu = onOpenGroupMenu
        const archived = Boolean(group.archivedAt)
        const archiveAction = archived ? '恢复工作台' : '归档工作台'
        const created = new Date(group.createdAt)
        const date = Number.isFinite(created.getTime()) ? created.toLocaleString(undefined, {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
        }) : ''
        const rename = () => { setFeedback(''); setEdit({ id: group.id, value: group.title }) }
        function openGroupMenu(event: MouseEvent | KeyboardEvent): void {
          if (event.defaultPrevented || disabled || saving || activeEdit) return
          const anchor = event.currentTarget as HTMLElement
          const { left, bottom } = anchor.getBoundingClientRect()
          const point = 'clientX' in event && (event.clientX || event.clientY)
            ? { x: event.clientX, y: event.clientY } : { x: left, y: bottom }
          if (!groupMenu || !groupMenu(group, point, {
            rename, setArchived: onSetArchived ? value => setArchived(group, value) : undefined,
          })) return
          event.preventDefault()
          event.stopPropagation()
        }
        const keyboardMenu = groupMenu ? (event: KeyboardEvent) => {
          if (!event.repeat && !event.isComposing && !event.ctrlKey && !event.metaKey && !event.altKey &&
            (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10'))) openGroupMenu(event)
        } : undefined
        return h('li', { key: group.id },
          h('div', { className: cls('row'), onContextMenu: groupMenu ? openGroupMenu : undefined },
            button(icon(expanded ? 'm4 6 4 4 4-4' : 'm6 4 4 4-4 4'), {
              className: 'dsh-multipane__button ' + cls('icon'), 'aria-label': (expanded ? '收起 ' : '展开 ') + group.title,
              'aria-expanded': expanded, 'aria-controls': childId, disabled: disabled || !group.members.length,
              onClick: () => setExpansion(previous => ({ ...previous, [group.id]: !expanded })),
            }),
            activeEdit ? h('form', { className: cls('rename'), onSubmit: (event: { preventDefault(): void }) => {
              event.preventDefault(); void save(group, activeEdit.value)
            }, onKeyDown: (event: { key: string; stopPropagation(): void }) => {
              if (event.key === 'Escape' && !saving) { event.stopPropagation(); setEdit(null); setFeedback('') }
            } },
              h('input', { className: 'dsh-multipane__field', 'aria-label': '工作台名称', value: activeEdit.value,
                maxLength: 80, autoFocus: true, disabled: disabled || saving,
                onChange: (event: { currentTarget: { value: string } }) => {
                  setEdit({ id: group.id, value: event.currentTarget.value }); setFeedback('')
                } }),
              h('button', { className: 'dsh-multipane__button', type: 'submit',
                disabled: disabled || saving || !activeEdit.value.trim() }, '保存'),
              button('取消', { disabled: saving, onClick: () => { setEdit(null); setFeedback('') } }),
            ) : [
              button(h('span', null, group.title), {
                key: 'title', className: 'dsh-multipane__button ' + cls('name'), title: group.title,
                'aria-current': group.id === currentId ? 'true' : undefined, disabled: disabled || saving || group.deletionPending,
                onKeyDown: keyboardMenu,
                onClick: () => onOpenGroup(group),
              }),
              archiveFilter === 'all' && archived && h('span', { key: 'archived', className: cls('archive-status') }, '已归档'),
              date && h('time', { key: 'date', className: cls('date'), dateTime: group.createdAt }, date),
              !groupMenu && button(icon('m3 11 7-7 2 2-7 7H3zM9 5l2 2'), {
                key: 'rename', className: 'dsh-multipane__button ' + cls('icon'), title: '重命名',
                'aria-label': '重命名 ' + group.title, disabled: disabled || saving || group.deletionPending,
                onClick: rename,
              }),
              onSetArchived && button(archived ? '恢复' : icon('M3 6h10v7H3zM2 3h12v3H2zM6.5 9h3'), {
                key: 'archive', className: archived ? 'dsh-multipane__button' : 'dsh-multipane__button ' + cls('icon'), title: archiveAction,
                'aria-label': (archived ? '恢复 ' : '归档 ') + group.title, disabled: disabled || saving || group.deletionPending,
                onClick: (event?: { currentTarget: HTMLButtonElement }) => { void setArchived(group, !archived, event?.currentTarget) },
              }),
              groupMenu && button(icon('M3 8h.01M8 8h.01M13 8h.01'), {
                key: 'menu', className: 'dsh-multipane__button ' + cls('icon'), title: '组合会话操作',
                'aria-label': '组合会话操作 ' + group.title, 'aria-haspopup': 'menu', disabled: disabled || saving,
                onClick: openGroupMenu, onKeyDown: keyboardMenu,
              }),
              !groupMenu && onDissolve && !group.deletionPending && button('解散', {
                key: 'dissolve', 'aria-label': '解散组合，保留会话 ' + group.title, disabled: disabled || saving,
                onClick: () => onDissolve(group),
              }),
              !onOpenGroupMenu && !onDissolve && onForget && canForgetWorkbench(group) &&
                button(icon('M6 6l4 4M10 6l-4 4'), {
                  key: 'delete', className: 'dsh-multipane__button ' + cls('icon') + ' ' + cls('delete'), title: '删除这次对比记录',
                  'aria-label': '删除 ' + group.title, disabled: disabled || saving,
                  onClick: () => { setFeedback(''); onForget(group) },
                }),
            ],
          ),
          h('ul', { id: childId, className: cls('members'), hidden: !expanded },
            ...group.members.map(member => {
              const restoreMenu = Boolean(member.archived && onOpenSessionMenu)
              const label = member.archived ? member.title + ' · 已归档' : member.title
              function openMenu(event: MouseEvent | KeyboardEvent): void {
                const { left, bottom } = (event.currentTarget as HTMLElement).getBoundingClientRect()
                const point = 'clientX' in event && (event.clientX || event.clientY)
                  ? { x: event.clientX, y: event.clientY } : { x: left, y: bottom }
                if (!onOpenSessionMenu?.(member.sessionId, member.title, point)) return
                event.preventDefault()
                event.stopPropagation()
              }
              return h('li', { key: member.sessionId },
                button(h('span', null, label), {
                  className: 'dsh-multipane__button ' + cls('name'), title: label,
                  disabled: disabled || saving || group.deletionPending || member.unavailable || (member.archived && !restoreMenu),
                  'aria-label': (restoreMenu ? '会话操作 ' : '打开会话 ') + label,
                  'aria-haspopup': restoreMenu ? 'menu' : undefined,
                  onContextMenu: onOpenSessionMenu ? openMenu : undefined,
                  onKeyDown: onOpenSessionMenu ? (event: KeyboardEvent) => {
                    if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) openMenu(event)
                  } : undefined,
                  onClick: (event: MouseEvent) => {
                    if (restoreMenu) { openMenu(event); return }
                    if (member.archived) return
                    setFeedback('')
                    if (onOpenSession(member.sessionId) === false) setFeedback(platformName() + ' 暂时无法打开这条会话。')
                  },
                }),
              )
            }),
          ),
        )
      })),
    )
  }
}
