import type { WorkbenchGroup } from './comparison-types.js'
import { translateMessage } from './locale.js'
import { bindWorkbenchSidebarNavigation } from './project-workbench-sidebar-navigation.js'

type MenuPoint = { x: number; y: number }
const waitingLabels = { 'plan-review': '计划待审', question: '待回答', approval: '待审批' } as const
export type PendingSessionInteraction = keyof typeof waitingLabels
const timeUnits = [
  ['years', 365 * 86_400_000], ['months', 30 * 86_400_000], ['days', 86_400_000],
  ['hours', 3_600_000], ['minutes', 60_000],
] as const
const timeUnitLabels: Record<'years' | 'months' | 'days' | 'hours' | 'minutes', string> = {
  years: '年', months: '个月', days: '天', hours: '小时', minutes: '分钟',
}
type RelativeTimeUnit = 'now' | typeof timeUnits[number][0]
type SessionActivity = {
  running?: boolean
  completionUnread?: boolean
  pendingInteraction?: PendingSessionInteraction
  runningSubagentIds?: readonly string[]
}

interface SidebarActions {
  loadGroups(signal: AbortSignal): Promise<WorkbenchGroup[]>
  openGroup(group: WorkbenchGroup): void
  openSession(sessionId: string): boolean | void
  canOpenSession?(): boolean
  openSessionMenu?(sessionId: string, title: string, point: MenuPoint): boolean
  canOpenSessionMenu?(): boolean
  openGroupMenu?(group: WorkbenchGroup, point: MenuPoint): boolean
  canOpenGroupMenu?(): boolean
  pinnedSessionIds?(): readonly string[]
  activeRunId?(): string | undefined
  activeSessionId?(): string | undefined
  sessionPresentation?(sessionId: string): ({ title?: string; updatedAt?: number | string } & SessionActivity) | undefined
  relativeTime?(updatedAt: number, now: number): { unit: RelativeTimeUnit; n: number }
  translateTime?(key: string, values: { n: number }): string
  language?(): string | undefined
  deleteSession?(sessionId: string): void
  deleteGroup?(runId: string): void
  dissolveGroup?(group: WorkbenchGroup): void
  archiveGroup?(runId: string): Promise<{ archivedAt: string }>
  reportArchiveFailure?(message: string): void
  renameGroup(id: string, title: string): Promise<WorkbenchGroup>
  workspacePath?(workspaceId: string): string | undefined
}

type SidebarMember = WorkbenchGroup['members'][number] & SessionActivity & { activityAt?: number }
type SidebarGroup = Omit<WorkbenchGroup, 'members'> & { members: SidebarMember[]; activityAt?: number }
type LoadFeedback = 'failed' | 'stale' | 'retrying'

const G: any = globalThis
const containerClass = 'dsh-project-workbenches'
const workspaceRow = '[role="treeitem"][data-row-key^="workspace:"]'
const sessionRow = '[role="treeitem"][data-row-key^="session:"]'
const groupedSession = 'data-dsh-workbench-grouped-session'
const retryLabel = () => translateMessage('重试加载工作台')
const loadMessages: Record<LoadFeedback, string> = {
  failed: '无法加载工作台', stale: '工作台列表未更新', retrying: '正在重新加载工作台…',
}
const GROUP_LIST_TIMEOUT_MS = 12_000

function timestamp(value: string | number | undefined): number | undefined {
  const parsed = typeof value === 'number' ? new Date(value).getTime() : Date.parse(value ?? '')
  return Number.isFinite(parsed) ? parsed : undefined
}

function bindTitleReveal(row: HTMLElement, button: HTMLElement, title: HTMLElement): void {
  let frame = 0
  let hovered = false
  let focused = false

  function place(left: number, range: number): void {
    title.scrollLeft = left
    title.toggleAttribute('data-scrolled', left > 0)
    title.toggleAttribute('data-clipped', left < range)
  }

  function reveal(): void {
    const range = title.scrollWidth - title.clientWidth
    if (range <= 8 || frame || title.scrollLeft > 0) return
    if (G.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      place(range, range)
      return
    }
    if (typeof G.requestAnimationFrame !== 'function') return
    let startedAt: number | undefined
    function advance(now: number): void {
      frame = 0
      if (!title.isConnected) return
      startedAt ??= now
      const left = Math.min((now - startedAt) * 0.03, range)
      place(left, range)
      if (left < range) frame = G.requestAnimationFrame(advance)
    }
    frame = G.requestAnimationFrame(advance)
  }

  function reset(): void {
    if (hovered || focused) return
    if (frame) G.cancelAnimationFrame(frame)
    frame = 0
    place(0, 0)
  }

  row.addEventListener('pointerenter', event => {
    if (event.pointerType === 'touch') return
    hovered = true
    reveal()
  })
  row.addEventListener('pointerleave', () => { hovered = false; reset() })
  button.addEventListener('focus', () => {
    if (!button.matches(':focus-visible')) return
    focused = true
    reveal()
  })
  button.addEventListener('blur', () => { focused = false; reset() })
}

/** Add a sibling after each supported DSH project row. The host keeps ownership of its original rows. */
export function mountProjectWorkbenchSidebar(actions: SidebarActions): {
  refresh(): void
  refreshSessionPresentation(): void
  group(runId: string): WorkbenchGroup | undefined
  rename(runId: string): void
  archive(runId: string): Promise<void>
  dispose(): void
} {
  const document = G.document
  if (!document?.body || typeof G.MutationObserver !== 'function') {
    return { refresh() {}, refreshSessionPresentation() {}, group() { return undefined }, rename() {}, async archive() {}, dispose() {} }
  }
  const lifetime = new AbortController()
  const views = new Map<string, { element: any; signature: string }>()
  const hiddenRows = new Set<HTMLElement>()
  const expanded = new Set<string>()
  const archiving = new Set<string>()
  let groups: WorkbenchGroup[] = []
  let tree: any
  let unbindNavigation: (() => void) | undefined
  let editing: { id: string; value: string; saving: boolean; error?: string } | undefined
  let loadState: 'initial' | 'ready' | 'failed' | 'stale' = 'initial'
  let activeRead: AbortController | undefined
  let requested = false
  let scheduled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let memberMenu: HTMLElement | undefined
  let mutationRevision = 0

  function button(text: string, label: string, run: () => void): any {
    const element = document.createElement('button')
    element.type = 'button'
    element.textContent = text
    element.title = label
    element.setAttribute('aria-label', label)
    element.addEventListener('click', (event: any) => { event.stopPropagation(); run() })
    return element
  }

  function titleButton(row: HTMLElement, title: string, label: string, run: () => void): HTMLButtonElement {
    const trigger = button('', label, run)
    trigger.title = title
    trigger.setAttribute('data-dsh-workbench-nav', '')
    const text = document.createElement('span')
    text.className = containerClass + '__title-text'
    text.textContent = title
    const indicator = document.createElement('span')
    indicator.className = containerClass + '__status'
    indicator.setAttribute('aria-hidden', 'true')
    trigger.append(text, indicator)
    bindTitleReveal(row, trigger, text)
    return trigger
  }

  function bindMenu(trigger: HTMLElement, open: (point: MenuPoint) => boolean, surface = trigger): void {
    const openAt = (event: MouseEvent | KeyboardEvent, point: MenuPoint) => {
      trigger.focus({ preventScroll: true })
      if (!open(point)) return
      event.preventDefault()
      event.stopPropagation()
    }
    surface.addEventListener('contextmenu', event => {
      if (event.defaultPrevented) return
      const rect = trigger.getBoundingClientRect()
      openAt(event, event.clientX || event.clientY ? { x: event.clientX, y: event.clientY } : { x: rect.left, y: rect.bottom })
    })
    trigger.addEventListener('keydown', event => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.ctrlKey || event.altKey || event.metaKey ||
          !(event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) return
      const rect = trigger.getBoundingClientRect()
      openAt(event, { x: rect.left, y: rect.bottom })
    })
  }

  function openMemberMenu(anchor: HTMLElement, sessionId: string, title: string, { x, y }: MenuPoint): boolean {
    if (actions.openSessionMenu?.(sessionId, title, { x, y })) return true
    if (!actions.deleteSession || typeof anchor.showPopover !== 'function') return false
    memberMenu?.remove()
    const menu = document.createElement('div') as HTMLElement
    menu.className = 'dsh-multipane-session-menu'
    menu.setAttribute('popover', 'auto')
    menu.setAttribute('role', 'menu')
    menu.setAttribute('aria-label', '会话操作')
    const remove = button('永久删除', '永久删除', () => {
      menu.hidePopover()
      anchor.focus()
      actions.deleteSession?.(sessionId)
    })
    remove.setAttribute('role', 'menuitem')
    menu.append(remove)
    menu.addEventListener('toggle', () => {
      if (menu.matches(':popover-open')) return
      menu.remove()
      if (memberMenu === menu) memberMenu = undefined
    })
    document.body.append(menu)
    memberMenu = menu
    menu.showPopover()
    menu.style.left = `${Math.max(0, Math.min(x, G.innerWidth - menu.offsetWidth))}px`
    menu.style.top = `${Math.max(0, Math.min(y, G.innerHeight - menu.offsetHeight))}px`
    remove.focus()
    return true
  }

  function group(runId: string): WorkbenchGroup | undefined {
    return groups.find(entry => entry.id === runId)
  }

  function rename(runId: string): void {
    const item = group(runId)
    if (!item || item.archivedAt || item.deletionPending || editing?.saving || archiving.has(runId)) return
    editing = { id: runId, value: item.title, saving: false }
    reconcile()
    for (const { element } of views.values()) {
      const input = element.querySelector('input[data-dsh-workbench-rename]')
      if (!input) continue
      input.focus()
      input.select()
      break
    }
  }

  async function archive(runId: string): Promise<void> {
    const item = group(runId)
    if (!item || item.archivedAt || item.deletionPending || archiving.has(runId) || !actions.archiveGroup) return
    archiving.add(runId)
    try {
      const updated = await actions.archiveGroup(runId)
      if (lifetime.signal.aborted) return
      mutationRevision++
      groups = groups.map(entry => entry.id === runId ? { ...entry, archivedAt: updated.archivedAt } : entry)
      if (editing?.id === runId) editing = undefined
      refresh()
    } finally {
      archiving.delete(runId)
      reconcile()
    }
  }

  function timeLabel(updatedAt: number, now: number): string {
    const elapsed = Math.max(0, now - updatedAt)
    const tier = actions.relativeTime ? undefined : timeUnits.find(([, duration]) => elapsed >= duration)
    const { unit, n } = actions.relativeTime?.(updatedAt, now) ?? (tier
      ? { unit: tier[0], n: Math.floor(elapsed / tier[1]) } : { unit: 'now', n: 0 })
    const key = `time.${unit}`
    const nativeLabel = actions.translateTime?.(key, { n })
    if (nativeLabel && nativeLabel !== key && nativeLabel !== `workspace.${key}`) return nativeLabel
    return unit === 'now' ? '刚刚' : `${n}${timeUnitLabels[unit] ?? ''}`
  }

  function updateTimeLabel(time: HTMLElement, now: number, button = time.parentElement): void {
    const updatedAt = timestamp(time.getAttribute('datetime') ?? undefined)
    if (updatedAt === undefined) return
    const label = timeLabel(updatedAt, now)
    if (time.textContent === label) return
    time.textContent = label
    const activity = time.dataset.activityDescription
    button?.setAttribute('aria-description', `${activity ? `${activity}，` : ''}最近更新 ${label}`)
  }

  function showUpdatedAt(button: HTMLButtonElement, updatedAt: number): void {
    const time = document.createElement('time')
    time.className = `${containerClass}__status-label ${containerClass}__time`
    time.setAttribute('datetime', new Date(updatedAt).toISOString())
    time.setAttribute('aria-hidden', 'true')
    time.dataset.activityDescription = button.getAttribute('aria-description') ?? ''
    button.append(time)
    updateTimeLabel(time, Date.now(), button)
  }

  function showActivity(button: HTMLButtonElement, members: readonly SidebarMember[], updatedAt?: number, combined = false): void {
    const pending = Object.entries(waitingLabels).map(([kind, label]) => ({ label,
      count: members.filter(member => member.pendingInteraction === kind).length,
    })).filter(entry => entry.count > 0)
    const running = members.some(member => member.running)
    const completionUnread = members.some(member => member.completionUnread)
    const memberIds = new Set(members.map(member => member.sessionId))
    const childIds = new Set(members.flatMap(member => member.runningSubagentIds ?? []))
    if (combined) for (const id of memberIds) childIds.delete(id)

    const status = pending.length ? 'warning' : running || childIds.size ? 'ongoing' : completionUnread ? 'done' : undefined
    if (status) {
      const details = pending.map(({ label, count }) => count === 1 ? label : `${label}（${count}）`)
      if (running) details.push('进行中')
      if (childIds.size) details.push(`${childIds.size} 个子智能体运行中`)
      if (completionUnread) details.push(status === 'done' ? '已完成，待查看' : combined ? '有成员完成待查看' : '已完成，待查看')
      const description = details.join('，')
      button.setAttribute('data-dsh-workbench-status', status)
      button.setAttribute('aria-description', description)
      button.title += ` · ${description}`
    }
    if (pending.length) {
      const label = document.createElement('span')
      label.className = containerClass + '__status-label'
      label.setAttribute('aria-hidden', 'true')
      const count = pending.reduce((total, entry) => total + entry.count, 0)
      label.textContent = count === 1 ? pending[0].label : `${count} 项待处理`
      button.append(label)
    } else if (updatedAt !== undefined) {
      showUpdatedAt(button, updatedAt)
    }
  }

  function draw(element: any, projectGroups: SidebarGroup[], activeRunId?: string, activeMemberId?: string, loadFeedback?: LoadFeedback): void {
    const focus = element.contains(document.activeElement) ? document.activeElement?.getAttribute('aria-label') : undefined
    const canUseSessionMenu = actions.canOpenSessionMenu?.() ?? Boolean(actions.openSessionMenu)
    const fragment = document.createDocumentFragment()
    if (loadFeedback) {
      const feedback = document.createElement('div')
      feedback.className = containerClass + '__load-feedback'
      const message = document.createElement('span')
      message.setAttribute('role', 'status')
      message.textContent = translateMessage(loadMessages[loadFeedback])
      const retry = button(translateMessage('重试'), retryLabel(), () => {
        if (!activeRead && !timer) refresh()
      })
      retry.className = containerClass + '__retry'
      retry.setAttribute('data-dsh-workbench-nav', '')
      if (loadFeedback === 'retrying') retry.setAttribute('aria-disabled', 'true')
      feedback.append(message, retry)
      fragment.append(feedback)
    }
    for (const group of projectGroups) {
      const item = document.createElement('div')
      item.className = containerClass + '__group'
      item.dataset.dshWorkbenchId = group.id
      const line = document.createElement('div')
      line.className = containerClass + '__line'
      const members = document.createElement('div')
      members.className = containerClass + '__members'
      members.id = 'dsh-project-workbench-members-' + group.id
      members.setAttribute('role', 'group')
      const expand = button('', '', () => {
        if (!expanded.delete(group.id)) expanded.add(group.id)
        updateExpansion()
      })
      function updateExpansion(): void {
        const open = expanded.has(group.id)
        const label = (open ? '收起 ' : '展开 ') + group.title
        expand.setAttribute('aria-label', label)
        expand.title = label
        expand.setAttribute('aria-expanded', String(open))
        members.hidden = !open
      }
      expand.className = containerClass + '__expand'
      expand.setAttribute('aria-controls', members.id)
      updateExpansion()
      line.append(expand)
      const currentEdit = !group.deletionPending && editing?.id === group.id ? editing : undefined
      if (currentEdit) {
        const form = document.createElement('form')
        form.className = containerClass + '__rename'
        const input = document.createElement('input')
        input.value = currentEdit.value
        input.maxLength = 80
        input.setAttribute('aria-label', '工作台名称')
        input.setAttribute('data-dsh-workbench-rename', '')
        input.disabled = currentEdit.saving
        const save = button('保存', '保存工作台名称', () => {})
        save.type = 'submit'
        save.disabled = currentEdit.saving || !currentEdit.value.trim()
        input.addEventListener('input', () => {
          currentEdit.value = input.value
          save.disabled = !currentEdit.value.trim()
        })
        function cancel(): void {
          if (!currentEdit!.saving) { editing = undefined; reconcile() }
        }
        form.addEventListener('keydown', (event: KeyboardEvent) => {
          if (event.key !== 'Escape') return
          event.stopPropagation()
          cancel()
        })
        form.addEventListener('submit', (event: any) => {
          event.preventDefault()
          const title = currentEdit.value.trim()
          if (!title || currentEdit.saving) return
          currentEdit.saving = true
          reconcile()
          void actions.renameGroup(group.id, title).then(updated => {
            if (lifetime.signal.aborted) return
            groups = groups.map(entry => entry.id === updated.id ? updated : entry)
            editing = undefined
          }).catch(failure => {
            if (lifetime.signal.aborted) return
            currentEdit.error = failure instanceof Error ? failure.message : '无法保存工作台名称。'
            currentEdit.saving = false
          }).finally(reconcile)
        })
        form.append(input, save, button('取消', '取消改名', cancel))
        line.append(form)
        if (currentEdit.error) {
          const error = document.createElement('span')
          error.setAttribute('role', 'alert')
          error.className = containerClass + '__error'
          error.textContent = currentEdit.error
          item.append(error)
        }
      } else {
        const name = titleButton(line, group.title, '打开工作台 ' + group.title, () => actions.openGroup(group))
        name.className = containerClass + '__title'
        name.disabled = Boolean(group.deletionPending)
        if (!group.deletionPending) {
          if (group.id === activeRunId) name.setAttribute('aria-current', 'true')
          showActivity(name, group.members, group.activityAt, true)
        }
        line.append(name)
        if (actions.canOpenGroupMenu?.() && actions.openGroupMenu) {
          const more = button('⋯', '组合会话操作 ' + group.title, () => {
            const { left, bottom } = more.getBoundingClientRect()
            actions.openGroupMenu?.(group, { x: left, y: bottom })
          })
          more.className = containerClass + '__icon ' + containerClass + '__quick-action'
          more.setAttribute('aria-haspopup', 'menu')
          bindMenu(name.disabled ? more : name, point => actions.openGroupMenu?.(group, point) === true, line)
          bindMenu(more, point => actions.openGroupMenu?.(group, point) === true)
          line.append(more)
        } else {
          const edit = button('✎', '重命名 ' + group.title, () => rename(group.id))
          edit.className = containerClass + '__icon ' + containerClass + '__edit'
          edit.disabled = Boolean(group.deletionPending)
          line.append(edit)
          if (actions.dissolveGroup && !group.deletionPending) {
            const dissolve = button('解散', '解散组合，保留会话 ' + group.title, () => actions.dissolveGroup?.(group))
            dissolve.className = containerClass + '__quick-action'
            line.append(dissolve)
          }
          if (actions.deleteGroup) {
            const remove = button('×', '删除组合会话「' + group.title + '」', () => actions.deleteGroup?.(group.id))
            remove.className = containerClass + '__icon'
            line.append(remove)
          }
        }
        if (actions.archiveGroup && !group.deletionPending) {
          const archiveButton = button('', '归档组合会话 ' + group.title, () => {
            archiveButton.setAttribute('aria-busy', 'true')
            void archive(group.id).catch(failure => {
              actions.reportArchiveFailure?.(failure instanceof Error ? failure.message : '无法归档组合会话。')
            }).finally(() => archiveButton.removeAttribute('aria-busy'))
          })
          archiveButton.className = containerClass + '__icon ' + containerClass + '__quick-action ' + containerClass + '__archive'
          line.append(archiveButton)
        }
      }
      if (group.deletionPending) {
        const pending = document.createElement('span')
        pending.textContent = '待删除'
        line.append(pending)
      }
      for (const member of group.members) {
        const row = document.createElement('div')
        row.className = containerClass + '__member-row'
        const canRestore = member.archived && canUseSessionMenu && actions.openSessionMenu
        const title = member.archived ? member.title + ' · 已归档' : member.title
        const child = titleButton(row, title, (canRestore ? '会话操作 ' : '打开会话 ') + title, () => {
          if (canRestore) {
            const { left, bottom } = child.getBoundingClientRect()
            actions.openSessionMenu?.(member.sessionId, member.title, { x: left, y: bottom })
          } else if (!member.archived) actions.openSession(member.sessionId)
        })
        child.disabled = Boolean(group.deletionPending || member.unavailable || (member.archived && !canRestore))
        if (canRestore) child.setAttribute('aria-haspopup', 'menu')
        child.className = containerClass + '__member'
        if (!child.disabled && member.sessionId === activeMemberId) child.setAttribute('aria-current', 'true')
        if (!group.deletionPending) showActivity(child, [member], member.activityAt)
        row.append(child)
        if (!child.disabled && (canUseSessionMenu || actions.deleteSession)) {
          const openMenu = (anchor: HTMLElement, point: MenuPoint) => member.archived
            ? actions.openSessionMenu?.(member.sessionId, member.title, point) === true
            : openMemberMenu(anchor, member.sessionId, member.title, point)
          const more = button('⋯', '更多操作 ' + member.title, () => {
            const { left, bottom } = more.getBoundingClientRect()
            openMenu(more, { x: left, y: bottom })
          })
          more.className = containerClass + '__icon ' + containerClass + '__quick-action'
          more.setAttribute('aria-haspopup', 'menu')
          bindMenu(child, point => openMenu(child, point))
          bindMenu(more, point => openMenu(more, point))
          row.append(more)
        }
        members.append(row)
      }
      item.prepend(line)
      item.append(members)
      fragment.append(item)
    }
    element.replaceChildren(fragment)
    if (focus) {
      const target = Array.from<HTMLButtonElement>(element.querySelectorAll('[aria-label]')).find(
        target => target.getAttribute('aria-label') === focus)
      const focusTarget = target ?? (focus === retryLabel() ? element.querySelector('[data-dsh-workbench-nav]') : undefined)
        ?? element.parentElement?.querySelector(workspaceRow)
      focusTarget?.focus({ preventScroll: true })
    }
  }

  function reconcileSessionRows(grouped: Map<string, HTMLElement>): void {
    const pinned = new Set(actions.pinnedSessionIds?.() ?? [])
    const next = new Set<HTMLElement>()
    for (const row of (tree?.querySelectorAll(sessionRow) ?? []) as Iterable<HTMLElement>) {
      const id = row.getAttribute('data-row-key')!.slice('session:'.length)
      const project = grouped.get(id)
      if (!project || pinned.has(id)) continue
      if (row.contains(document.activeElement)) project.focus({ preventScroll: true })
      row.setAttribute(groupedSession, '')
      next.add(row)
    }
    for (const row of hiddenRows) if (!next.has(row)) row.removeAttribute(groupedSession)
    hiddenRows.clear()
    for (const row of next) hiddenRows.add(row)
  }

  function reconcile(): void {
    if (!tree?.isConnected || lifetime.signal.aborted) return
    const seen = new Set<string>()
    const grouped = new Map<string, HTMLElement>()
    const canOpen = actions.canOpenSession?.() ?? true
    const canOpenGroupMenu = actions.canOpenGroupMenu?.() ?? false
    const activeRunId = actions.activeRunId?.()
    const activeSessionId = actions.activeSessionId?.()
    const loadFeedback = loadState === 'failed' || loadState === 'stale' ? (activeRead ? 'retrying' : loadState) : undefined
    const sourceSessions = new Set(groups.map(group => group.sourceSessionId))
    const memberCounts = new Map<string, number>()
    for (const group of groups) {
      for (const member of group.members) {
        memberCounts.set(member.sessionId, (memberCounts.get(member.sessionId) ?? 0) + 1)
      }
    }
    for (const row of tree.querySelectorAll(workspaceRow)) {
      const anchor = row.parentElement
      const section = anchor?.parentElement
      if (!section || section.parentElement !== tree || row.getAttribute('aria-expanded') !== 'true') continue
      const id = row.getAttribute('data-row-key').slice('workspace:'.length)
      const feedback = seen.size === 0 ? loadFeedback : undefined
      const projectGroups = groups.filter(group => group.workspaceId === id ||
        (!group.workspaceId && group.sourceCwd === actions.workspacePath?.(id)))
      if (!projectGroups.length && !feedback) continue
      const activeGroups = projectGroups.filter(group => !group.archivedAt || group.deletionPending)
      if (canOpen) {
        for (const group of activeGroups) {
          if (group.deletionPending) continue
          for (const member of group.members) {
            if (member.createdByWorkbench === true && !member.archived && !member.unavailable && !member.showSeparately &&
                !sourceSessions.has(member.sessionId) && memberCounts.get(member.sessionId) === 1) {
              grouped.set(member.sessionId, row)
            }
          }
        }
      }
      const visibleGroups = activeGroups.map(group => {
        let activityAt = timestamp(group.updatedAt) ?? timestamp(group.createdAt)
        const members = group.members.map(member => {
          const state = actions.sessionPresentation?.(member.sessionId)
          const available = !member.archived && !member.unavailable
          const memberActivityAt = timestamp(state?.updatedAt)
          if (available && memberActivityAt !== undefined && (activityAt === undefined || memberActivityAt > activityAt)) {
            activityAt = memberActivityAt
          }
          return { ...member,
            title: member.createdByWorkbench && state?.title ? state.title : member.title,
            activityAt: memberActivityAt,
            running: available && state?.running === true,
            completionUnread: available && state?.completionUnread === true,
            pendingInteraction: available ? state?.pendingInteraction : undefined,
            runningSubagentIds: available ? state?.runningSubagentIds : undefined,
          }
        })
        return { ...group, members, activityAt }
      })
      const activeMemberId = activeSessionId && grouped.get(activeSessionId) === row &&
        !actions.pinnedSessionIds?.()?.includes(activeSessionId) ? activeSessionId : undefined
      if (!visibleGroups.length && !feedback) continue
      seen.add(id)
      let view = views.get(id)
      if (!view || view.element.parentElement !== section) {
        view?.element.remove()
        const element = document.createElement('div')
        element.className = containerClass
        element.dataset.dshProjectWorkbenches = id
        element.setAttribute('role', 'group')
        section.insertBefore(element, anchor.nextSibling)
        view = { element, signature: '' }
        views.set(id, view)
      }
      const signature = JSON.stringify([visibleGroups.map(group => [group.id, group.title, group.deletionPending, group.members, group.activityAt]),
        activeRunId, activeMemberId, canOpenGroupMenu, actions.canOpenSessionMenu?.(), editing?.id, editing?.saving, editing?.error, feedback, actions.language?.()])
      if (view.signature !== signature) {
        view.signature = signature
        draw(view.element, visibleGroups, activeRunId, activeMemberId, feedback)
      }
    }
    for (const [id, view] of views) {
      if (seen.has(id)) continue
      if (view.element.contains(document.activeElement)) {
        view.element.parentElement?.querySelector(workspaceRow)?.focus({ preventScroll: true })
      }
      view.element.remove()
      views.delete(id)
    }
    reconcileSessionRows(grouped)
  }

  function scheduleDraw(): void {
    if (scheduled || lifetime.signal.aborted) return
    scheduled = true
    queueMicrotask(() => { scheduled = false; reconcile() })
  }

  const treeObserver = new G.MutationObserver((records: any[]) => {
    if (records.some(record => !record.target.closest?.('.' + containerClass))) scheduleDraw()
  })
  function bindTree(): void {
    if (lifetime.signal.aborted || (tree?.isConnected && tree.querySelector(workspaceRow))) return
    treeObserver.disconnect()
    unbindNavigation?.()
    for (const row of hiddenRows) row.removeAttribute(groupedSession)
    hiddenRows.clear()
    tree = document.querySelector(workspaceRow)?.closest('[role="tree"]')
    if (!tree) return
    unbindNavigation = bindWorkbenchSidebarNavigation(tree)
    treeObserver.observe(tree, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-expanded', 'data-row-key'] })
    scheduleDraw()
  }
  const bodyObserver = new G.MutationObserver(bindTree)
  bodyObserver.observe(document.body, { subtree: true, childList: true })
  bindTree()

  async function readGroups(): Promise<void> {
    const controller = new AbortController()
    activeRead = controller
    const revision = mutationRevision
    const timeout = setTimeout(() => controller.abort(), GROUP_LIST_TIMEOUT_MS)
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
    })
    let redraw = loadState === 'failed' || loadState === 'stale'
    if (redraw) scheduleDraw()
    try {
      const value = await Promise.race([actions.loadGroups(controller.signal), cancelled])
      if (lifetime.signal.aborted || controller.signal.aborted || revision !== mutationRevision) return
      groups = value.slice().sort((left, right) => right.createdAt.localeCompare(left.createdAt))
      loadState = 'ready'
      redraw = true
    } catch {
      if (lifetime.signal.aborted || revision !== mutationRevision) return
      loadState = loadState === 'ready' || loadState === 'stale' ? 'stale' : 'failed'
      redraw = true
    } finally {
      clearTimeout(timeout)
      activeRead = undefined
      if (redraw) scheduleDraw()
      if (requested) refresh()
    }
  }

  function refresh(): void {
    if (lifetime.signal.aborted) return
    requested = true
    if (activeRead || timer) return
    timer = setTimeout(() => {
      timer = undefined
      requested = false
      void readGroups()
    }, 120)
  }
  refresh()
  const timeRefresh = G.setInterval?.(() => {
    if (document.hidden) return
    const now = Date.now()
    for (const { element } of views.values()) {
      for (const label of element.querySelectorAll(`.${containerClass}__time`) as Iterable<HTMLElement>) updateTimeLabel(label, now)
    }
  }, 30_000)
  return { refresh, refreshSessionPresentation: scheduleDraw, group, rename, archive, dispose() {
    lifetime.abort()
    activeRead?.abort()
    clearTimeout(timer)
    G.clearInterval?.(timeRefresh)
    memberMenu?.remove()
    treeObserver.disconnect()
    unbindNavigation?.()
    bodyObserver.disconnect()
    for (const row of hiddenRows) row.removeAttribute(groupedSession)
    hiddenRows.clear()
    for (const view of views.values()) view.element.remove()
    views.clear()
  } }
}
