const workspaceRow = '[role="treeitem"][data-row-key^="workspace:"]'
const sessionRow = '[role="treeitem"][data-row-key^="session:"]'
const primaryButton = '[data-dsh-workbench-nav]'
const navigableRow = `${workspaceRow}, ${sessionRow}, ${primaryButton}`
const hiddenRow = '[hidden], [aria-hidden="true"], [data-dsh-workbench-grouped-session]'
const workbenchClass = 'dsh-project-workbenches'

function isNavigable(row: HTMLElement): boolean {
  return !row.matches(':disabled, [aria-disabled="true"]') && !row.closest(hiddenRow) && row.getClientRects().length > 0
}

export function bindWorkbenchSidebarNavigation(tree: HTMLElement): () => void {
  const focusOverrides = new Map<HTMLElement, () => void>()

  function focusRow(row: HTMLElement): void {
    // DSH workspace headers are clickable but may lack a tabindex.
    if (row.matches(workspaceRow) && !row.hasAttribute('tabindex')) {
      row.setAttribute('tabindex', '-1')
      const restore = () => {
        row.removeEventListener('blur', restore)
        if (row.getAttribute('tabindex') === '-1') row.removeAttribute('tabindex')
        focusOverrides.delete(row)
      }
      focusOverrides.set(row, restore)
      row.addEventListener('blur', restore)
    }
    row.focus()
  }

  function navigateGroup(current: HTMLElement, key: 'ArrowLeft' | 'ArrowRight'): boolean {
    if (!current.matches(primaryButton)) return false
    const group = current.closest(`.${workbenchClass}__group`)
    if (!group) return false
    const line = current.closest(`.${workbenchClass}__line`)
    if (!line) {
      if (key === 'ArrowRight') return false
      const parent = group.querySelector<HTMLElement>(`.${workbenchClass}__line ${primaryButton}`)
      if (!parent || !isNavigable(parent)) return false
      focusRow(parent)
      return true
    }

    const expand = line.querySelector<HTMLButtonElement>(`.${workbenchClass}__expand`)
    if (!expand) return false
    const isExpanded = expand.getAttribute('aria-expanded') === 'true'
    const shouldExpand = key === 'ArrowRight'
    if (isExpanded !== shouldExpand) {
      expand.click()
      return true
    }

    const next = shouldExpand
      ? Array.from(group.querySelectorAll<HTMLElement>(`.${workbenchClass}__members ${primaryButton}`)).find(isNavigable)
      : current.closest(`.${workbenchClass}`)?.parentElement?.querySelector<HTMLElement>(workspaceRow)
    if (!next || !isNavigable(next)) return false
    focusRow(next)
    return true
  }

  function onKeyDown(event: KeyboardEvent): void {
    if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
    const { key } = event
    const horizontal = key === 'ArrowLeft' || key === 'ArrowRight'
    const vertical = key === 'ArrowUp' || key === 'ArrowDown' || key === 'Home' || key === 'End'
    if (!horizontal && !vertical) return
    const current = event.target as HTMLElement | null
    if (!current?.matches(navigableRow) || !isNavigable(current)) return
    if (horizontal) {
      if (!navigateGroup(current, key)) return
    } else {
      const rows = Array.from(tree.querySelectorAll<HTMLElement>(navigableRow)).filter(isNavigable)
      const index = rows.indexOf(current)
      const next = key === 'Home' ? rows[0] : key === 'End' ? rows.at(-1) : rows[index + (key === 'ArrowDown' ? 1 : -1)]
      if (!next || index === -1) return
      focusRow(next)
    }
    event.preventDefault()
    event.stopPropagation()
  }

  tree.addEventListener('keydown', onKeyDown)
  return () => {
    tree.removeEventListener('keydown', onKeyDown)
    for (const restore of focusOverrides.values()) restore()
  }
}
