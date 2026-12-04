import { platformName } from '../../workbench-core/src/platform.js'

interface RemovalImpact {
  title: string
  directories: string[]
  workbenches: string[]
  requiresRestart: boolean
  token: string
  pending?: true
}

interface GroupRemovalImpact extends RemovalImpact {
  sessionCount: number
  preservedSessionCount: number
  managedBranches?: string[]
}

interface RemovalActions<Impact extends RemovalImpact> {
  preview(id: string): Promise<Impact>
  remove(id: string, token: string): Promise<{ status: 'pending' | 'removed' }>
}

export interface SessionDeleteActions {
  session: RemovalActions<RemovalImpact>
  group: RemovalActions<GroupRemovalImpact>
  dissolve?(id: string): Promise<void>
}

const cls = (name: string) => 'dsh-comparison__' + name

export function createSessionDeleteDialog(document: Document, actions: SessionDeleteActions, {
  hostName = platformName(), worktreeCleanupLocation = '工作台',
}: { hostName?: string; worktreeCleanupLocation?: string } = {}) {
  let dismissActive: (() => void) | undefined

  function element<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, text = '', className = ''): HTMLElementTagNameMap[Tag] {
    const node = document.createElement(tag)
    if (text) node.textContent = text
    if (className) node.className = className
    return node
  }

  function open(id: string, kind: keyof SessionDeleteActions = 'session', label?: string): void {
    const dissolving = kind === 'dissolve'
    if (dismissActive || (dissolving && !actions.dissolve)) return
    const group = kind === 'group'
    const target = dissolving ? undefined : actions[kind]
    const previous = document.activeElement as HTMLElement | null
    const dialog = element('dialog', '', cls('selection-dialog'))
    const frame = element('div', '', cls('dialog-frame'))
    const header = element('header', '', cls('dialog-header'))
    const title = element('h2', dissolving ? `解散「${label || '此组合'}」？` : group ? '删除组合会话' : '永久删除会话')
    title.id = 'multipane-delete-title'
    const body = element('div', '', cls('dialog-body'))
    const checking = group ? '正在核对组合会话及保留范围…' : '正在核对会话和成果位置…'
    const description = element('p', dissolving
      ? `将移除组合和对比记录，保留各个会话、归档状态和工作树。工作树仍可在${worktreeCleanupLocation}中清理。`
      : checking)
    description.id = 'multipane-delete-description'
    dialog.setAttribute('aria-labelledby', title.id)
    dialog.setAttribute('aria-describedby', description.id)
    const details = element('div', '', cls('session-delete-details'))
    const status = element('p', '', cls('muted'))
    status.setAttribute('role', 'status')
    status.hidden = true
    const error = element('p', '', 'dsh-multipane__alert')
    error.setAttribute('role', 'alert')
    error.hidden = true
    const footer = element('footer', '', cls('dialog-footer'))
    const buttonClass = 'dsh-multipane__button ' + cls('dialog-button')
    const cancel = element('button', '取消', buttonClass)
    cancel.type = 'button'
    cancel.autofocus = true
    const retry = element('button', '重新核对', buttonClass)
    retry.type = 'button'
    const confirm = element('button', dissolving ? '解散组合' : group ? '永久删除组合会话' : '永久删除',
      buttonClass + (dissolving ? ' dsh-multipane__button--primary' : ' ' + cls('button-danger')))
    confirm.type = 'button'
    confirm.disabled = !dissolving
    header.append(title)
    body.append(description, status, error)
    footer.append(cancel, confirm)
    frame.append(header, body, footer)
    dialog.append(frame)

    let working = false
    let needsPreview = false
    let impact: RemovalImpact | undefined

    function cleanup(): void {
      if (dismissActive !== close) return
      dismissActive = undefined
      dialog.remove()
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }

    function close(): void {
      if (dialog.open) dialog.close()
      cleanup()
    }

    function showError(failure: unknown, fallback: string): void {
      error.textContent = failure instanceof Error ? failure.message : fallback
      error.hidden = false
    }

    function offerPreviewRetry(failure: unknown, fallback: string): void {
      impact = undefined
      confirm.disabled = true
      details.remove()
      details.replaceChildren()
      description.textContent = '重新核对后再确认删除。'
      showError(failure, fallback)
      if (!needsPreview) body.append(retry)
      needsPreview = true
    }

    dialog.addEventListener('close', cleanup, { once: true })
    dialog.addEventListener('cancel', event => {
      event.preventDefault()
      if (!working) close()
    })
    cancel.addEventListener('click', () => { if (!working) close() })
    retry.addEventListener('click', () => { void loadPreview() })
    confirm.addEventListener('click', async () => {
      if (working || (!impact && !dissolving)) return
      working = true
      confirm.disabled = cancel.disabled = true
      error.hidden = true
      status.textContent = dissolving ? '正在解散组合…' : '正在永久删除…'
      status.hidden = false
      try {
        if (dissolving) {
          await actions.dissolve?.(id)
          close()
          return
        }
        if (!target || !impact) return
        const result = await target.remove(id, impact.token)
        if (!dialog.open) return
        if (result.status === 'pending') {
          status.hidden = true
          offerPreviewRetry(new Error('删除尚未完成，请重新核对后再试。'), '删除失败，请重试。')
          retry.focus()
        } else if (result.status === 'removed') close()
        else throw new Error(`${hostName} 未确认删除结果，请核对后重试。`)
      } catch (failure) {
        if (!dialog.open) return
        status.hidden = true
        if (target && failure instanceof Error && 'code' in failure && (failure.code === 'stale' || failure.code === 'pending')) {
          offerPreviewRetry(failure, '删除确认已过期。')
          retry.focus()
        } else {
          showError(failure, dissolving ? '无法解散组合，请重试。' : '删除失败，请重试。')
          confirm.disabled = false
        }
      } finally {
        working = false
        cancel.disabled = false
      }
    })

    dismissActive = close
    document.body.append(dialog)
    try {
      dialog.showModal()
    } catch (failure) {
      cleanup()
      throw failure
    }
    void loadPreview()

    async function loadPreview(): Promise<void> {
      if (!target || retry.disabled || !dialog.open) return
      retry.disabled = true
      description.textContent = checking
      error.hidden = true
      try {
        const value = await target.preview(id)
        if (!dialog.open) return
        if (value.requiresRestart) {
          offerPreviewRetry(new Error('此会话仍在使用，请稍后重试。'), '无法删除会话。')
          return
        }
        const groupImpact = group && 'sessionCount' in value ? value as GroupRemovalImpact : undefined
        impact = value
        if (value.pending) {
          title.textContent = '继续永久删除'
          description.textContent = '此会话已确认删除。继续完成剩余步骤。'
          confirm.textContent = '继续永久删除'
          confirm.disabled = false
          retry.remove()
          needsPreview = false
          cancel.focus()
          return
        }
        confirm.textContent = group ? '永久删除组合会话' : '永久删除'
        title.textContent = group ? `永久删除组合会话「${value.title}」？` : `永久删除「${value.title}」？`
        if (groupImpact) {
          const count = groupImpact.sessionCount > 0
            ? `，以及其中 ${groupImpact.sessionCount} 个会话的聊天消息、回复、工具记录和附件链接` : ''
          description.textContent = `将永久删除这条组合记录${count}。此操作无法撤销。`
          const preserved = groupImpact.preservedSessionCount > 0 ? `（共 ${groupImpact.preservedSessionCount} 个）` : ''
          details.append(element('p', `共享会话和独立的来源会话${preserved}会保留，可继续单独打开。`))
        } else {
          description.textContent = '将永久删除这条会话的消息、回复、工具记录、附件链接及关联的工作台记录。此操作无法撤销。'
        }
        details.append(element('strong', '保留的成果位置'))
        if (value.directories?.length) {
          const locations = element('ul')
          for (const path of value.directories) locations.append(element('li', path))
          details.append(locations)
        } else {
          details.append(element('p', '未找到关联目录。已另存的文件仍在原位置。', cls('muted')))
        }
        details.append(element('p', group
          ? `原项目、工作树、分支和未提交的改动都会保留。插件管理的目录可从${worktreeCleanupLocation}的「清理工作树」继续处理。`
          : '已落盘的文件和工作树内的未提交改动保留在原位置。', cls('muted')))
        if (groupImpact?.managedBranches?.length) {
          details.append(element('p', `保留的本地分支：${groupImpact.managedBranches.join('、')}`))
        }
        if (value.workbenches?.length) details.append(element('p', `涉及工作台：${value.workbenches.join('、')}`))
        status.before(details)
        confirm.disabled = false
        if (needsPreview) {
          retry.remove()
          needsPreview = false
          cancel.focus()
        }
      } catch (failure) {
        if (dialog.open) offerPreviewRetry(failure, group ? '无法核对组合会话。' : '无法核对会话。')
      } finally {
        retry.disabled = false
      }
    }
  }

  return { open, dispose: () => dismissActive?.() }
}
