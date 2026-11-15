interface RemovalImpact {
  title: string
  directories: string[]
  workbenches: string[]
  requiresRestart: boolean
  token: string
}

interface SessionDeleteActions {
  preview(sessionId: string): Promise<RemovalImpact>
  remove(sessionId: string, token: string): Promise<{ status: 'pending' | 'removed' }>
}

export function createSessionDeleteDialog(document: Document, actions: SessionDeleteActions) {
  let active: HTMLDialogElement | undefined

  function open(sessionId: string): void {
    if (active) return
    const previous = document.activeElement as HTMLElement | null
    const dialog = document.createElement('dialog')
    dialog.className = 'dsh-multipane-session-delete'
    dialog.setAttribute('aria-labelledby', 'multipane-delete-title')
    dialog.setAttribute('aria-describedby', 'multipane-delete-description')
    const title = document.createElement('h2')
    title.id = 'multipane-delete-title'
    title.textContent = '永久删除会话'
    const description = document.createElement('p')
    description.id = 'multipane-delete-description'
    description.textContent = '正在核对会话和成果位置…'
    const details = document.createElement('div')
    details.className = 'dsh-multipane-session-delete__details'
    const status = document.createElement('p')
    status.setAttribute('role', 'status')
    status.hidden = true
    const buttons = document.createElement('div')
    buttons.className = 'dsh-multipane-session-delete__actions'
    const cancel = document.createElement('button')
    cancel.type = 'button'
    cancel.textContent = '取消'
    cancel.autofocus = true
    const confirm = document.createElement('button')
    confirm.type = 'button'
    confirm.className = 'dsh-multipane-session-delete__confirm'
    confirm.textContent = '永久删除'
    confirm.disabled = true
    buttons.append(cancel, confirm)
    dialog.append(title, description, details, status, buttons)
    let working = false
    let impact: RemovalImpact | undefined
    const showStatus = (message: string) => {
      status.textContent = message
      status.hidden = false
    }
    dialog.addEventListener('close', () => {
      dialog.remove()
      if (active === dialog) active = undefined
      if (previous?.isConnected) previous.focus({ preventScroll: true })
    }, { once: true })
    dialog.addEventListener('cancel', (event) => { if (working) event.preventDefault() })
    cancel.addEventListener('click', () => dialog.close())
    confirm.addEventListener('click', async () => {
      if (!impact || working) return
      working = true
      confirm.disabled = cancel.disabled = true
      showStatus('正在永久删除…')
      try {
        const result = await actions.remove(sessionId, impact.token)
        if (result.status === 'pending') {
          title.textContent = '已安排永久删除'
          description.textContent = '完全退出并重新打开 DSH 后，会完成这次删除。'
          details.hidden = status.hidden = confirm.hidden = true
          cancel.textContent = '完成'
        } else dialog.close()
      } catch (error) {
        showStatus(error instanceof Error ? error.message : '删除失败，请重试。')
        confirm.disabled = false
      } finally {
        working = false
        cancel.disabled = false
      }
    })
    active = dialog
    document.body.append(dialog)
    dialog.showModal()
    void actions.preview(sessionId).then((value) => {
      if (!dialog.open) return
      impact = value
      title.textContent = `永久删除「${value.title}」？`
      description.textContent = '聊天消息、回复、工具记录、附件链接和工作台引用将删除。请先另存需要的回复或附件。此操作无法撤销，不创建备份。'
      if (value.requiresRestart) description.textContent += ' DSH 仍持有此会话。确认后，请完全退出并重新打开 DSH 以完成删除。'
      const label = document.createElement('strong')
      label.textContent = '保留的成果位置'
      details.append(label)
      const location = document.createElement(value.directories.length ? 'ul' : 'p')
      if (value.directories.length) {
        for (const path of value.directories) {
          const entry = document.createElement('li')
          entry.textContent = path
          location.append(entry)
        }
      } else {
        location.textContent = '未找到关联目录。已另存的文件仍在原位置。'
      }
      details.append(location)
      const preserved = document.createElement('p')
      preserved.textContent = '已落盘的文件和工作树内的未提交改动保留在原位置。'
      details.append(preserved)
      if (value.workbenches.length) {
        const affected = document.createElement('p')
        affected.textContent = `涉及工作台：${value.workbenches.join('、')}`
        details.append(affected)
      }
      confirm.disabled = false
    }).catch(error => {
      if (!dialog.open) return
      description.textContent = error instanceof Error ? error.message : '无法核对会话。'
    })
  }

  return { open, dispose: () => active?.close() }
}
