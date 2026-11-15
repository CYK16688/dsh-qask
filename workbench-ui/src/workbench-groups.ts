import { browserStorage } from './browser-storage.js'
import type { WorkbenchGroup } from '../../workbench-core/src/comparison-types.js'

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void]
}

interface GroupListProps {
  groups: WorkbenchGroup[]
  currentId?: string
  loading?: boolean
  disabled?: boolean
  error?: string
  onOpenGroup(group: WorkbenchGroup): void
  onOpenSession(sessionId: string): boolean | void
  onRename(groupId: string, title: string): Promise<void>
  onNew(): void
}

const keyFor = (cwd: string) => 'dsh-multipane:last-workbench:' + cwd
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
    groups, currentId, loading, disabled, error, onOpenGroup, onOpenSession, onRename, onNew,
  }: GroupListProps): any {
    const [expansion, setExpansion] = React.useState<Record<string, boolean>>({})
    const [edit, setEdit] = React.useState<{ id: string; value: string } | null>(null)
    const [saving, setSaving] = React.useState(false)
    const [feedback, setFeedback] = React.useState('')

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

    return h('section', { className: 'dsh-workbench-groups', 'aria-label': '工作台列表', 'aria-busy': loading || undefined },
      h('div', { className: cls('toolbar') },
        button([icon('M8 3v10M3 8h10'), '新建工作台'], { disabled: disabled || saving, onClick: onNew })),
      loading && !groups.length && h('p', { role: 'status' }, '正在加载工作台…'),
      (error || feedback) && h('p', { role: 'alert' }, error || feedback),
      !loading && !error && !groups.length && h('p', null, '还没有保存的工作台'),
      h('ul', { className: cls('list') }, ...groups.map((group) => {
        const expanded = expansion[group.id] ?? group.id === currentId
        const childId = 'dsh-workbench-members-' + group.id
        const activeEdit = edit?.id === group.id ? edit : null
        const created = new Date(group.createdAt)
        const date = Number.isFinite(created.getTime()) ? created.toLocaleString(undefined, {
          month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
        }) : ''
        return h('li', { key: group.id },
          h('div', { className: cls('row') },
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
                'aria-current': group.id === currentId ? 'true' : undefined, disabled: disabled || saving,
                onClick: () => onOpenGroup(group),
              }),
              date && h('time', { key: 'date', className: cls('date'), dateTime: group.createdAt }, date),
              button(icon('m3 11 7-7 2 2-7 7H3zM9 5l2 2'), {
                key: 'rename', className: 'dsh-multipane__button ' + cls('icon'), title: '重命名',
                'aria-label': '重命名 ' + group.title, disabled: disabled || saving,
                onClick: () => { setFeedback(''); setEdit({ id: group.id, value: group.title }) },
              }),
            ],
          ),
          h('ul', { id: childId, className: cls('members'), hidden: !expanded },
            ...group.members.map(member => h('li', { key: member.sessionId },
              button(h('span', null, member.title), {
                className: 'dsh-multipane__button ' + cls('name'), title: member.title,
                disabled: disabled || saving || member.unavailable,
                'aria-label': '打开会话 ' + member.title,
                onClick: () => {
                  setFeedback('')
                  if (onOpenSession(member.sessionId) === false) setFeedback('DSH 暂时无法打开这条会话。')
                },
              }),
            )),
          ),
        )
      })),
    )
  }
}
