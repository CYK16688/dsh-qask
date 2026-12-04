import { isAbsolute, relative, sep } from 'node:path'
import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import { comparisonAdoptionEligibility, isNativeMainline,
  type ComparisonMainlineVerification, type ComparisonModel, type ComparisonRun } from '../../workbench-core/src/comparison-types.js'
import { testCommand } from '../../workbench-core/src/broadcast-results.js'
import type { TaskAdoptionPreview, TaskAdoptionRecovery } from '../../workbench-ui/src/comparison-client-helpers.js'
import type { NativeDialogs } from './native-dialogs.js'

type Request = <T>(method: string, payload?: object) => Promise<T>
interface DeliveryOptions extends NativeDialogs {
  ui: ExtensionUIContext
  signal: AbortSignal
  call: Request
  confirm(title: string, message: string): Promise<boolean>
  notify(message: string): void
}

export function nativeDelivery({ui, signal, call, choose, read, confirm, notify}: DeliveryOptions) {
  async function recoverHandoff(run: ComparisonRun) {
    const preview = await call<TaskAdoptionRecovery>('comparison.task.adoption.recovery.preview', {runId:run.id})
    if (!await read('上次交接状态', [{title:preview.targetCwd, text:[
      '文件 · ' + ({none:'只有文字', applied:'已带回', 'not-applied':'尚未带回', unknown:'待核对'}[preview.code]),
      '上下文 · ' + ({saved:'已记录', missing:'尚未记录', unknown:'待核对'}[preview.context]), preview.reason, preview.endReason,
    ].filter(Boolean).join('\n')}], true)) return
    const choices = [...(preview.canContinue ? [{label:'继续交接', action:'continue'}] : []),
      ...(preview.canEnd ? [{label:'结束交接并保留当前文件', action:'end'}] : [])]
    const next = choices.length ? await choose('处理未完成的交接', choices, item => item.label) : undefined
    if (!next || !await confirm(next.label, preview.targetCwd)) return
    const response = await call<{confirmed:boolean; warning?:string}>('comparison.task.adoption.recovery.resolve',
      {runId:run.id, fingerprint:preview.fingerprint, action:next.action})
    notify(response.warning || (response.confirmed ? '已带回原 Pi 对话。' : '已结束本次交接。'))
  }

  async function handoff(run: ComparisonRun) {
    if (run.taskAdoption && !run.taskAdoption.confirmedAt) return recoverHandoff(run)
    const candidates = run.routes.flatMap(route => {
      const result = route.result ?? route.restoredResult
      const status = comparisonAdoptionEligibility(run,route,result)
      return !isNativeMainline(run,route) && !route.detachedAt && !route.cleanedAt && result &&
        ['eligible','adopted'].includes(status) ? [{route,result}] : []
    })
    const target = candidates.length ? await choose('选择带回原会话的回复', candidates, ({route}) => route.title) : undefined
    if (!target) { if (!candidates.length) notify('没有可带回的本轮回复。'); return }
    const scope = {runId:run.id, routeId:target.route.id, resultId:target.result.id}
    const preview = await call<TaskAdoptionPreview>('comparison.task.adoption.preview', {...scope, includeCleanup:false})
    if (preview.targetSessionId !== run.sourceSessionId) throw new Error('原会话已变化，请刷新。')
    const fileList = preview.application?.files ?? []
    const text = [preview.reply, ...fileList, preview.application?.patch,
      preview.application?.truncated && '差异预览已截断，写入将使用完整固定快照。',preview.reason,preview.notice].filter(Boolean).join('\n\n')
    if (!await read('核对带回原会话的结果', [{title:preview.targetCwd, text}], true)) return
    if (!preview.canApply || !await confirm('将结果带回原 Pi 对话', [
      target.route.title, preview.targetCwd, preview.kind === 'text' ? '将回复保存为原会话的上下文。' :
        '将回复与整份结果中的 ' + fileList.length + ' 个文件带回。文件在目标工作树保持未提交。',
    ].join('\n'))) return
    const result = await call<{confirmed:boolean; warning?:string}>('comparison.task.adoption.confirm',
      {...scope, fingerprint:preview.fingerprint})
    notify(result.warning ?? (result.confirmed ? '已将结果带回原 Pi 对话。' : '交接尚未完成，请核对交接状态。'))
  }

  function verificationText(verification?: ComparisonMainlineVerification) {
    const evidence = verification?.evidence
    return [verification?.status === 'passed' ? '目标版本复测通过' : verification?.status === 'failed' ? '目标版本复测失败' : '目标版本待复测',
      verification?.note, verification?.command, evidence?.provenance?.exitCode !== undefined && '退出码 ' + evidence.provenance.exitCode,
      evidence?.note, evidence?.output, verification?.verifiedAt].filter(Boolean).join('\n')
  }
  async function reviewReceipt(run: ComparisonRun) {
    const receipts = [...run.integrations ?? []].reverse()
    const receipt = await choose('选择合入回执', receipts, item => item.sources.map(s => s.label).join(' + ') + ' → ' +
      item.target.branch + ' @ ' + item.after.slice(0,12))
    if (!receipt) return
    const target = receipt.target
    if (!await read('合入回执', [{title:(target.branch ?? '') + ' @ ' + receipt.after, text:[
      receipt.targetChanged ? '目标分支或文件已变化。下列回执仅对应合入时的版本。' : '',
      verificationText(receipt.verification), target.cwd, '合入前 ' + receipt.before, '合入后 ' + receipt.after, ...receipt.sources.map(s => s.label + ' @ ' + s.commit),
      receipt.warning,
    ].filter(Boolean).join('\n\n')}], true)) return
    if (receipt.targetChanged || !receipt.verification?.version || receipt.id !== receipts[0].id) return
    let sessionId = receipt.targetSessionId
    if (!sessionId) {
      if (!await confirm('在目标工作树创建 Pi 验收会话', (target.branch ?? '') + ' @ ' + target.head + '\n' + target.cwd)) return
      const created = await call<{sessionId:string}>('api/session/create', {cwd:target.cwd})
      sessionId = created.sessionId
    }
    async function currentReceipt() {
      const updated = await call<ComparisonRun>('comparison.get', {runId:run.id, view:'workbench'})
      const latest = updated.integrations?.at(-1)
      if (!latest || latest.id !== receipt!.id || latest.targetChanged || latest.after !== receipt!.after ||
          latest.targetSessionId !== sessionId || latest.verification?.version?.contentFingerprint !== receipt!.verification?.version?.contentFingerprint) {
        throw new Error('目标会话、分支或版本已变化，请重新核对合入回执。')
      }
      return latest
    }
    await currentReceipt()
    const options = ['查看验收会话', '请求运行验收命令']
    const action = await choose('目标版本验收', options, name => name)
    if (!action) return
    const session = await call<{events: Array<{role:string; text:string}>; model?:ComparisonModel}>('api/session/get', {sessionId})
    if (action === options[0]) {
      await read('目标验收会话', [{title:target.cwd, text:session.events.map(e => e.role + '\n' + e.text).join('\n\n') || '还没有消息。'}])
      return
    }
    const fixed = receipt.verification.command
    const command = fixed ?? (await ui.input('输入独立的前台验收命令', '例如 npm test', {signal}))?.trim()
    if (!command) return
    if (!testCommand({name:'bash', arguments:{command}}, fixed)?.standalone) {
      throw new Error('请选择可单独核对退出码的测试命令，例如 npm test 或 node --test。')
    }
    const location = await call<{cwd:string; branch?:string}>('api/session/changes', {sessionId})
    const offset = relative(target.cwd, location.cwd)
    if (offset === '..' || offset.startsWith('..' + sep) || isAbsolute(offset) || location.branch !== target.branch) throw new Error('验收会话已离开目标工作树。')
    if (!session.model) {
      const models = await call<Array<ComparisonModel & {name?:string}>>('api/models', {sessionId})
      if (!models.length) { notify('Pi 没有可用验收模型，请配置提供方后重试。'); return }
      const selection = await choose('选择验收模型', models, m => m.provider + '/' + m.model)
      if (!selection) return
      await call('api/session/model', {sessionId, selection})
    }
    if (!await confirm('在目标 Pi 会话请求验收', [target.branch + ' @ ' + target.head, location.cwd, command].join('\n'))) return
    await currentReceipt()
    await call('api/session/send', {sessionId, mode:'queue', text:[
      '请在当前目标工作树用一次独立的前台终端调用原样运行下面这条验收命令，保持文件不变。报告实际退出码和测试输出。', command,
    ].join('\n')})
    notify('已请求目标会话复测。完成后打开此合入回执，查看实际退出码和目标版本核验结果。')
  }
  return {handoff, reviewReceipt}
}
