import { basename } from 'node:path'
import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import type { ProjectCleanupItem, ProjectCleanupPreview, WorkbenchGroup } from '../../workbench-core/src/comparison-types.js'
import type { SessionDeleteActions } from '../../workbench-ui/src/session-delete-dialog.js'
import type { NativeDialogs } from './native-dialogs.js'

type Group = Pick<WorkbenchGroup, 'id' | 'title' | 'archivedAt' | 'deletionPending'>
export type NativeSessionRow = {id: string; cwd: string; title?: string; archived?: boolean; origin?: string}
type SessionRemovalImpact = Awaited<ReturnType<SessionDeleteActions['session']['preview']>>
type GroupRemovalImpact = Awaited<ReturnType<SessionDeleteActions['group']['preview']>>
type Request = <T>(method: string, payload?: object) => Promise<T>

export function nativeSessionTitle(session: NativeSessionRow): string {
  return session.title || basename(session.cwd) || session.id
}

export function nativeLifecycle({ui, call, choose, read, confirm, notify}: NativeDialogs & {
  ui: ExtensionUIContext
  call: Request
  confirm(title: string, message: string): Promise<boolean>
  notify(message: string): void
}) {
  async function remove(kind: 'session' | 'group', id: string, title: string) {
    const target = kind === 'group' ? '组合会话' : '会话'
    const scope = kind === 'group' ? {runId:id} : {sessionId:id}
    const endpoint = kind === 'group' ? 'comparison.workbench.delete' : 'native.session.delete'
    const preview = await call<SessionRemovalImpact | GroupRemovalImpact>(endpoint + '.preview', scope)
    if (preview.requiresRestart) {
      notify('此会话仍在使用，请稍后重新核对。')
      return false
    }
    if (!preview.token) throw new Error('Pi 未提供删除确认。')
    const label = preview.title || title
    const details = preview.pending ? ['这次删除已确认，继续完成剩余步骤。'] : [
      '将永久删除' + target + '记录，操作无法撤销。',
      ...('sessionCount' in preview ? [
        '删除 ' + preview.sessionCount + ' 个会话，保留 ' + preview.preservedSessionCount + ' 个共享或来源会话。',
      ] : ['会话中的消息、回复、工具记录、附件链接及关联的工作台记录将一并移除。']),
      '已落盘的文件、工作树和本地分支会保留。',
      ...(preview.directories.length ? ['保留的目录', ...preview.directories] : []),
      ...('managedBranches' in preview && preview.managedBranches?.length ? ['保留的本地分支', ...preview.managedBranches] : []),
      ...(preview.workbenches.length ? ['涉及工作台', ...preview.workbenches] : []),
    ]
    if (!await read('核对删除范围', [{title:label, text:details.join('\n')}], true)) return false
    const submit = preview.pending ? '继续永久删除' : '永久删除' + target
    if (!await confirm(submit, label)) return false
    const result = await call<{status: 'removed' | 'pending'}>(endpoint, {...scope, token:preview.token})
    if (result.status === 'pending') {
      notify('删除尚未完成，请从列表重新核对后继续。')
      return false
    }
    if (result.status !== 'removed') throw new Error('Pi 未确认删除结果。')
    notify('已删除' + target + '「' + label + '」。')
    return true
  }

  async function changeGroupArchive(group: Group, archived: boolean) {
    const runId = group.id
    const result = await call<{id: string; archivedAt?: string}>(archived ? 'comparison.workbench.archive' :
      'comparison.workbench.unarchive', archived ? {runId} : {runId, archivedAt:group.archivedAt})
    if (result.id !== runId || Boolean(result.archivedAt) !== archived) throw new Error('Pi 未确认工作台归档状态。')
    notify((archived ? '已归档' : '已恢复') + '「' + group.title + '」。')
  }

  async function groupActions(group: Group, {showOpen = false, recoverArchive = false} = {}) {
    const options = group.deletionPending ? ['继续永久删除组合会话'] : [
      ...(showOpen ? ['打开工作台'] : []), ...(recoverArchive ? ['恢复归档状态'] : []),
      '重命名工作台', group.archivedAt ? '恢复工作台' : '归档工作台', '解散组合', '永久删除组合会话',
    ]
    const action = await choose(group.title, options, item => item)
    switch (action) {
      case '打开工作台': return 'open'
      case '重命名工作台': {
        const title = (await ui.editor('工作台名称', group.title))?.trim()
        if (title && title !== group.title) {
          const result = await call<WorkbenchGroup>('comparison.workbench.rename', {runId:group.id, title})
          notify('工作台已重命名为「' + result.title + '」。')
        }
        break
      }
      case '恢复归档状态':
        await call('comparison.workbench.archive.recover', {runId:group.id})
        notify('工作台归档状态已恢复。')
        break
      case '归档工作台':
        if (await confirm('归档工作台', '「' + group.title + '」及其专属会话将移至归档。')) {
          await changeGroupArchive(group, true)
          return 'leave'
        }
        break
      case '恢复工作台':
        if (await confirm('恢复工作台', group.title)) await changeGroupArchive(group, false)
        break
      case '解散组合':
        if (await confirm('解散组合', '移除「' + group.title + '」的组合和对比记录，保留各个会话、归档状态、工作树和本地分支。')) {
          const result = await call<{dissolved: true}>('comparison.workbench.dissolve', {runId:group.id})
          if (result.dissolved !== true) throw new Error('Pi 未确认解散组合。')
          notify('已解散「' + group.title + '」。')
          return 'leave'
        }
        break
      case '永久删除组合会话':
      case '继续永久删除组合会话':
        if (await remove('group', group.id, group.title)) return 'leave'
        break
    }
  }

  async function changeSessionArchive(session: NativeSessionRow) {
    const archived = !session.archived
    const action = archived ? '归档会话' : '恢复会话'
    const title = nativeSessionTitle(session)
    if (!await confirm(action, title)) return
    const result = await call<{archived: boolean}>('api/session/archive', {sessionId:session.id, archived})
    if (result.archived !== archived) throw new Error('Pi 未确认会话归档状态。')
    notify((archived ? '已归档' : '已恢复') + '「' + title + '」。')
  }

  async function cleanupProject(cwd: string) {
    const preview = await call<ProjectCleanupPreview>('comparison.cleanup.project.delete.preview', {cwd})
    if (!preview.items.length) { notify('此项目没有可管理的工作树。'); return }
    const title = '项目工作树 · ' + cwd
    if (!await read(title, preview.items.map(item => ({
      title: item.title || item.path,
      text: [item.path, item.branch, item.canRemove ? '可清理目录' : item.reason || '目录保留',
        item.branchReason].filter(Boolean).join('\n'),
    })), true)) return
    const candidates = preview.items.filter(item => item.canRemove && item.fingerprint)
    if (!candidates.length) return
    const target = await choose('选择要永久删除的目录', candidates, item => item.path)
    if (target) await cleanupCheckout(cwd, target.id, target.path)
  }

  async function cleanupCheckout(cwd: string, id: string, path: string) {
    const {items} = await call<ProjectCleanupPreview>('comparison.cleanup.project.delete.preview', {cwd, id})
    const current: ProjectCleanupItem | undefined = items.find(item => item.id === id && item.path === path)
    if (!current) throw new Error('工作树已变化，请重新核对。')
    if (!await read('核对此工作树', [{title:current.title || current.path, text:[
      current.path, current.branch, current.reason, current.branchReason,
    ].filter(Boolean).join('\n')}], true)) return
    if (!current.canRemove || !current.fingerprint) { notify(current.reason || '当前工作树不能删除。'); return }
    // A single Git checkout review can also authorize removing its branch.
    const canDeleteBranch = current.state === 'git' && current.canDeleteBranch && current.branch && current.branchFingerprint
    const keepBranch = '仅删除目录，保留本地分支'
    const removeBranch = '同时删除本地分支 ' + current.branch
    const option = await choose('要如何处理「' + (current.branch || current.path) + '」？',
      canDeleteBranch ? [keepBranch, removeBranch] : [keepBranch], item => item)
    if (!option || !await confirm('永久清理所选工作树', current.path + '\n' + option)) return
    const selection = {id:current.id, fingerprint:current.fingerprint,
      ...(option === removeBranch && {deleteBranch:true, branchFingerprint:current.branchFingerprint})}
    const result = await call<ProjectCleanupPreview>('comparison.cleanup.project.delete', {cwd, items:[selection]})
    notify(result.notice || '已处理所选工作树。')
  }

  return {changeGroupArchive, changeSessionArchive, groupActions, remove, cleanupProject, cleanupCheckout}
}
