import type { WorkbenchGroup } from './comparison-types.js'

interface SidebarActions {
  loadGroups(signal: AbortSignal): Promise<WorkbenchGroup[]>
  openGroup(group: WorkbenchGroup): void
  openSession(sessionId: string): boolean | void
  canOpenSession?(): boolean
  openSessionMenu?(sessionId: string, title: string, point: { x: number; y: number }): boolean
  pinnedSessionIds?(): readonly string[]
  sessionPresentation?(sessionId: string): { title?: string; running?: boolean } | undefined
  deleteSession?(sessionId: string): void
  renameGroup(id: string, title: string): Promise<WorkbenchGroup>
  workspacePath?(workspaceId: string): string | undefined
}

type SidebarGroup = Omit<WorkbenchGroup, 'members'> & {
  members: Array<WorkbenchGroup['members'][number] & { running?: boolean }>
}

const G: any = globalThis
const containerClass = 'dsh-project-workbenches'
const workspaceRow = '[role="treeitem"][data-row-key^="workspace:"]'
const sessionRow = '[role="treeitem"][data-row-key^="session:"]'
const groupedSession = 'data-dsh-workbench-grouped-session'

/** Add a sibling after each supported DSH project row. The host keeps ownership of its original rows. */
export function mountProjectWorkbenchSidebar(actions: SidebarActions): { refresh(): void; dispose(): void } {
  const document = G.document
  if (!document?.body || typeof G.MutationObserver !== 'function') return { refresh() {}, dispose() {} }
  const lifetime = new AbortController()
  const views = new Map<string, { element: any; signature: string }>()
  const hiddenRows = new Set<HTMLElement>()
  const expanded = new Set<string>()
  let groups: WorkbenchGroup[] = []
  let tree: any
  let editing: { id: string; value: string; saving: boolean; error?: string } | undefined
  let reading = false
  let requested = false
  let scheduled = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let memberMenu: HTMLElement | undefined

  function button(text: string, label: string, run: () => void): any {
    const element = document.createElement('button')
    element.type = 'button'
    element.textContent = text
    element.title = label
    element.setAttribute('aria-label', label)
    element.addEventListener('click', (event: any) => { event.stopPropagation(); run() })
    return element
  }

  function openMemberMenu(event: MouseEvent, anchor: HTMLElement, sessionId: string, title: string): void {
    const rect = anchor.getBoundingClientRect()
    const x = event.clientX || rect.left
    const y = event.clientY || rect.bottom
    if (actions.openSessionMenu?.(sessionId, title, { x, y })) {
      event.preventDefault()
      return
    }
    if (!actions.deleteSession || typeof anchor.showPopover !== 'function') return
    event.preventDefault()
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
  }

  function showRunning(button: HTMLElement): void {
    button.setAttribute('data-dsh-workbench-running', '')
    button.setAttribute('aria-description', '正在运行')
  }

  function draw(element: any, projectGroups: SidebarGroup[]): void {
    const focus = element.contains(document.activeElement) ? document.activeElement?.getAttribute('aria-label') : undefined
    const fragment = document.createDocumentFragment()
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
        expand.textContent = open ? '⌄' : '›'
        const label = (open ? '收起 ' : '展开 ') + group.title
        expand.setAttribute('aria-label', label)
        expand.title = label
        expand.setAttribute('aria-expanded', String(open))
        members.hidden = !open
      }
      expand.className = containerClass + '__icon'
      expand.setAttribute('aria-controls', members.id)
      updateExpansion()
      line.append(expand)
      const currentEdit = editing?.id === group.id ? editing : undefined
      if (currentEdit) {
        const form = document.createElement('form')
        form.className = containerClass + '__rename'
        const input = document.createElement('input')
        input.value = currentEdit.value
        input.maxLength = 80
        input.setAttribute('aria-label', '工作台名称')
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
        form.addEventListener('keydown', (event: any) => { if (event.key === 'Escape') cancel() })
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
        const name = button(group.title, '打开工作台 ' + group.title, () => actions.openGroup(group))
        name.className = containerClass + '__title'
        if (group.members.some(member => member.running)) showRunning(name)
        const rename = button('✎', '重命名 ' + group.title, () => {
          if (editing?.saving) return
          editing = { id: group.id, value: group.title, saving: false }
          reconcile()
          const input = element.querySelector('input[aria-label="工作台名称"]')
          input?.focus()
          input?.select()
        })
        rename.className = containerClass + '__icon ' + containerClass + '__edit'
        line.append(name, rename)
      }
      for (const member of group.members) {
        const child = button(member.title, '打开会话 ' + member.title, () => actions.openSession(member.sessionId))
        child.disabled = Boolean(member.unavailable)
        child.className = containerClass + '__member'
        if (member.running) showRunning(child)
        if (!child.disabled && (actions.openSessionMenu || actions.deleteSession)) {
          child.addEventListener('contextmenu', (event: MouseEvent) => openMemberMenu(event, child, member.sessionId, member.title))
        }
        members.append(child)
      }
      item.prepend(line)
      item.append(members)
      fragment.append(item)
    }
    element.replaceChildren(fragment)
    if (focus) Array.from<any>(element.querySelectorAll('[aria-label]')).find(
      target => target.getAttribute('aria-label') === focus)?.focus({ preventScroll: true })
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
    for (const row of tree.querySelectorAll(workspaceRow)) {
      const anchor = row.parentElement
      const section = anchor?.parentElement
      if (!section || section.parentElement !== tree) continue
      const id = row.getAttribute('data-row-key').slice('workspace:'.length)
      const projectGroups = groups.filter(group => group.workspaceId === id ||
        (!group.workspaceId && group.sourceCwd === actions.workspacePath?.(id)))
      if (!projectGroups.length) continue
      if (canOpen) {
        for (const group of projectGroups) {
          for (const member of group.members) {
            if (member.createdByWorkbench === true && !member.unavailable) grouped.set(member.sessionId, row)
          }
        }
      }
      if (row.getAttribute('aria-expanded') !== 'true') continue
      const visibleGroups = projectGroups.map(group => ({ ...group, members: group.members.map(member => {
        const state = actions.sessionPresentation?.(member.sessionId)
        return { ...member,
          title: member.createdByWorkbench && state?.title ? state.title : member.title,
          running: !member.unavailable && state?.running === true,
        }
      }) }))
      seen.add(id)
      let view = views.get(id)
      if (!view || view.element.parentElement !== section) {
        view?.element.remove()
        const element = document.createElement('div')
        element.className = containerClass
        element.dataset.dshProjectWorkbenches = id
        element.setAttribute('role', 'group')
        element.addEventListener('keydown', (event: any) => {
          if (event.key !== 'Tab') event.stopPropagation()
        })
        section.insertBefore(element, anchor.nextSibling)
        view = { element, signature: '' }
        views.set(id, view)
      }
      const signature = JSON.stringify([visibleGroups.map(group => [group.id, group.title, group.members]), editing?.id,
        editing?.saving, editing?.error])
      if (view.signature !== signature) {
        view.signature = signature
        draw(view.element, visibleGroups)
      }
    }
    for (const [id, view] of views) if (!seen.has(id)) { view.element.remove(); views.delete(id) }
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
    for (const row of hiddenRows) row.removeAttribute(groupedSession)
    hiddenRows.clear()
    tree = document.querySelector(workspaceRow)?.closest('[role="tree"]')
    if (!tree) return
    treeObserver.observe(tree, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-expanded', 'data-row-key'] })
    scheduleDraw()
  }
  const bodyObserver = new G.MutationObserver(bindTree)
  bodyObserver.observe(document.body, { subtree: true, childList: true })
  bindTree()

  function refresh(): void {
    if (lifetime.signal.aborted) return
    requested = true
    if (reading || timer) return
    timer = setTimeout(() => {
      timer = undefined
      requested = false
      reading = true
      void actions.loadGroups(lifetime.signal).then(value => {
        if (lifetime.signal.aborted) return
        groups = value.slice().sort((left, right) => right.createdAt.localeCompare(left.createdAt))
        scheduleDraw()
      }).catch(() => {
        if (lifetime.signal.aborted) return
        groups = []
        scheduleDraw()
      }).finally(() => { reading = false; if (requested) refresh() })
    }, 120)
  }
  refresh()
  return { refresh, dispose() {
    lifetime.abort()
    clearTimeout(timer)
    memberMenu?.remove()
    treeObserver.disconnect()
    bodyObserver.disconnect()
    for (const row of hiddenRows) row.removeAttribute(groupedSession)
    hiddenRows.clear()
    for (const view of views.values()) view.element.remove()
    views.clear()
  } }
}
