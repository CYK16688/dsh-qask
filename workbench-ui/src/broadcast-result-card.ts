import type { BroadcastResults, BroadcastResultTarget } from '../../workbench-core/src/broadcast-results.js'
import type { BroadcastFile } from './broadcast-composer.js'
import { verifiedTestStatus } from '../../workbench-core/src/test-evidence.js'

type Batch = NonNullable<BroadcastResults['batch']>

export interface ResultRetryOptions {
  files?: readonly BroadcastFile['file'][]
  textOnly?: boolean
}

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T): [T, (value: T | ((previous: T) => T)) => void]
  useRef<T>(initial: T): { current: T }
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
}

interface ResultCardProps {
  hub: string
  busy: boolean
  initialBatchId?: string
  load(id: string | undefined, signal: AbortSignal): Promise<BroadcastResults>
  onRetry(batch: Batch, target: BroadcastResultTarget, options: ResultRetryOptions): Promise<'submitted' | 'needs-attachments'>
  onClose(): void
  onContinue(paneId: string): void
}

const deliveryLabels = {
  sending: '投递中', sent: '已接收', queued: '排队中', steered: '等待引导', timeout: '投递未确认',
  error: '投递失败', pending: '暂未发送', skipped: '已跳过', cancelled: '已取消',
}
const executionLabels = { running: '执行中', completed: '已完成', failed: '执行失败', interrupted: '已中断' }
const testLabels = { passed: '命令成功', failed: '命令失败', running: '执行中', reported: '未核实' }
const css = (name: string) => `dsh-results__${name}`

function diffMessage({ diff, baseline, execution, delivery }: BroadcastResultTarget): string {
  if (diff?.note) return diff.note
  if (diff?.truncated) return '无法读取完整差异。'
  if (diff) return '没有检测到改动。'
  if (delivery === 'cancelled') return '此消息已取消。'
  if (delivery === 'error' || delivery === 'pending' || delivery === 'skipped') return '此消息尚未执行。'
  if (!baseline) return '没有可用的 Git 起始提交。'
  if (execution && execution.status !== 'running') return '无法核实这次广播的工作树差异。'
  return '轮次结束后记录差异。'
}

export function createBroadcastResultCard(React: ReactHost) {
  const h = React.createElement

  function TargetCard({ target, busy, retrying, choose, retry }: {
    target: BroadcastResultTarget
    busy: boolean
    retrying: boolean
    choose(paneId: string): void
    retry(options: ResultRetryOptions): Promise<'submitted' | 'needs-attachments' | undefined>
  }): any {
    const [files, setFiles] = React.useState<BroadcastFile['file'][] | undefined>(undefined)
    const { execution, baseline, diff } = target
    const label = execution ? executionLabels[execution.status] : deliveryLabels[target.delivery]

    async function retryTarget(options: ResultRetryOptions): Promise<void> {
      const outcome = await retry(options)
      if (outcome === 'needs-attachments') setFiles([])
      else if (outcome === 'submitted') setFiles(undefined)
    }

    return h('article', { key: target.paneId, className: css('pane'), 'aria-label': target.title },
      h('header', { className: css('pane-header') },
        h('h3', null, target.title, execution?.model && h('span', { className: css('model') }, execution.model)),
        h('span', { className: css('status'), 'data-result-status': execution?.status ?? target.delivery, role: 'status' }, label)),
      baseline && h('p', { className: css('baseline'), title: baseline.path }, '发送时提交 ', h('code', null, baseline.commit.slice(0, 8))),
      target.note && h('p', { className: css('hint') }, target.note),
      target.evidenceUnavailable && h('p', { className: css('hint') }, '暂时无法读取会话记录。'),
      execution?.sharedTurn && h('p', { className: css('hint') }, '此轮还有其他用户消息，以下回复和命令来自本次消息之后。'),
      target.effectiveText !== undefined && h('details', { className: css('section'), open: true },
        h('summary', null, '此窗格修改后的消息'),
        h('pre', { className: css('reply') }, target.effectiveText || '（没有文字）')),
      h('section', { className: css('section') }, h('h4', null, '原始回复'),
        execution?.replies.length ? execution.replies.map((reply, index) => h('pre', { key: index, className: css('reply') }, reply))
          : h('p', { className: css('hint') }, '暂无回复。')),
      h('section', { className: css('section') }, h('h4', null, '本轮改动'),
        diff?.patch ? h('details', { open: diff.patch.length < 1800 }, h('summary', null, '相对轮次开始的差异'),
          h('pre', { className: css('code') }, diff.patch), diff.truncated && h('p', { className: css('hint') }, '差异已截断。'))
          : h('p', { className: css('hint') }, diffMessage(target))),
      h('section', { className: css('section') }, h('h4', null, '测试结果'),
        execution?.tests.length ? execution.tests.map((test, index) => {
          const status = verifiedTestStatus(test)
          return h('details', { key: index, open: true },
            h('summary', null, h('code', null, test.command), ' · ',
              status === 'running' && execution.status !== 'running' ? '未记录到退出结果' : testLabels[status]),
            test.note && h('p', { className: css('hint') }, test.note),
            test.output && h('pre', { className: css('code') }, test.output))
        })
          : h('p', { className: css('hint') }, '尚未记录到测试命令。')),
      target.retry === 'attachments' && files !== undefined && h('label', { className: css('retry-files') },
        '重新选择原附件',
        h('input', { type: 'file', multiple: true, disabled: busy, 'aria-label': `选择 ${target.title} 的原附件`,
          onChange: (event: any) => setFiles(Array.from(event.currentTarget.files ?? [])) })),
      h('footer', { className: css('pane-footer') },
        target.retry && target.canContinue && h('button', { type: 'button', className: 'dsh-multipane__button',
          disabled: busy || (files !== undefined && files.length === 0),
          'aria-label': `重试 ${target.title}`, onClick: () => { void retryTarget({ files }) } },
          retrying ? '重试中…' : '重试'),
        target.retryTextOnly && target.canContinue && h('button', { type: 'button', className: 'dsh-multipane__button',
          disabled: busy, 'aria-label': `按保存的文字重试 ${target.title}`, onClick: () => { void retryTarget({ textOnly: true }) } },
          '按保存的文字重试'),
        h('button', { type: 'button', className: 'dsh-multipane__button', disabled: !target.canContinue,
          'aria-label': `在 ${target.title} 继续`, onClick: () => choose(target.paneId) }, '在此窗格继续')))
  }

  return function BroadcastResultCard({ hub, busy, initialBatchId, load, onRetry, onClose, onContinue }: ResultCardProps): any {
    const dialog = React.useRef<any>(null)
    const retryLock = React.useRef(false)
    const [selected, setSelected] = React.useState<string | undefined>(initialBatchId)
    const [data, setData] = React.useState<BroadcastResults | undefined>(undefined)
    const [error, setError] = React.useState('')
    const [retryError, setRetryError] = React.useState('')
    const [retrying, setRetrying] = React.useState<string | undefined>(undefined)
    const [refresh, setRefresh] = React.useState(0)
    React.useEffect(() => {
      const element = dialog.current
      element?.showModal()
      return () => element?.close()
    }, [])
    React.useEffect(() => {
      const controller = new AbortController()
      let reading = false
      async function poll(): Promise<void> {
        if (reading) return
        reading = true
        try {
          const result = await load(selected, controller.signal)
          if (!controller.signal.aborted) { setData(result); setError('') }
        } catch (failure) {
          if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : String(failure))
        } finally { reading = false }
      }
      void poll()
      const timer = setInterval(poll, 2000)
      return () => { controller.abort(); clearInterval(timer) }
    }, [hub, selected, refresh])

    const missing = selected && data && !data.batches.some((item) => item.id === selected)
    const batch = selected && data?.batch?.id !== selected ? undefined : data?.batch

    async function retryTarget(batch: Batch, target: BroadcastResultTarget, options: ResultRetryOptions) {
      if (busy || retryLock.current) return
      retryLock.current = true
      setSelected(batch.id)
      setRetrying(target.paneId)
      setRetryError('')
      try {
        const outcome = await onRetry(batch, target, options)
        if (outcome === 'submitted') setData((previous) => {
          const current = previous?.batch
          if (!current || current.id !== batch.id) return previous
          return { ...previous, batch: { ...current, targets: current.targets.map((item) => item.paneId === target.paneId
            ? { ...item, delivery: 'sending', note: undefined, retry: undefined, retryTextOnly: false } : item) } }
        })
        return outcome
      } catch (failure) {
        setRetryError(`${target.title}：${failure instanceof Error ? failure.message : String(failure)}`)
      } finally {
        retryLock.current = false
        setRetrying(undefined)
        setRefresh((previous) => previous + 1)
      }
    }

    return h('dialog', { ref: dialog, className: 'dsh-results', 'aria-label': '广播结果',
      onCancel: (event: any) => { event.preventDefault(); onClose() } },
      h('header', { className: css('header') },
        h('h2', null, '广播结果'),
        Boolean(data?.batches.length) && h('select', { className: 'dsh-multipane__field', 'aria-label': '广播批次',
          value: selected ?? data?.batch?.id, disabled: Boolean(retrying),
          onChange: (event: any) => { setSelected(event.currentTarget.value); setRetryError('') } },
          missing && h('option', { value: selected, disabled: true }, '该批次已不在历史中'),
          ...data!.batches.map((item) => h('option', { key: item.id, value: item.id },
            `${new Date(item.createdAt).toLocaleString()} · ${item.text.trim().slice(0, 45) || '附件广播'}`))),
        h('button', { type: 'button', className: 'dsh-multipane__button', onClick: onClose }, '关闭')),
      h('div', { className: css('body') },
        error && h('p', { role: 'alert' }, error),
        retryError && h('p', { role: 'alert' }, retryError),
        batch ? h('div', null,
          h('details', { className: css('prompt') }, h('summary', null, batch.text.trim().slice(0, 115) || '附件广播'),
            h('pre', { className: css('reply') }, batch.text || '这次广播只发送了附件。'),
            Boolean(batch.attachments?.length) && h('ul', { 'aria-label': '本次广播的附件' }, ...batch.attachments!.map(
              (attachment, index) => h('li', { key: index }, attachment.name)))),
          h('div', { className: css('grid') }, ...batch.targets.map((target) => h(TargetCard, {
            key: `${batch.id}:${target.paneId}`, target, busy: busy || Boolean(retrying), retrying: retrying === target.paneId,
            retry: (options: ResultRetryOptions) => retryTarget(batch, target, options),
            choose: (paneId: string) => { dialog.current?.close(); onContinue(paneId) },
          })))) : h('p', { role: 'status' }, missing ? '该批次已不在历史中，请选择其他批次。'
          : !data || selected ? '正在读取广播结果…' : '发送一次广播后，结果会显示在这里。')))
  }
}
