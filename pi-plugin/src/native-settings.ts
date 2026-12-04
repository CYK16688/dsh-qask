import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import { comparisonPreferences } from '../../workbench-core/src/comparison-settings.js'
import type { ComparisonLayoutModelChange, ComparisonModel, ComparisonSettings, ComparisonWorktreePreferences } from '../../workbench-core/src/comparison-types.js'
import { LAYOUT_PRESET_LIST, TASK_LAYOUT_CHOICES } from '../../workbench-core/src/layout.js'
import type { NativeDialogs } from './native-dialogs.js'

type Request = <T>(method: string, payload?: object) => Promise<T>
const agentPolicies = [
  {id:'manual', label:'仅手动'}, {id:'explicit', label:'按明确要求'}, {id:'proactive', label:'允许主动发起'},
] as const
const layouts = [{id:'ask', label:'先确认窗口数'}, {id:'direct', label:'直接开始'}] as const
const locations = [
  {id:'managed', label:'插件管理目录'}, {id:'adjacent', label:'项目同级目录'}, {id:'custom', label:'自定义目录'},
] as const

export async function nativeSettings({ui, signal, call, choose, notify}: Pick<NativeDialogs, 'choose'> & {
  ui: ExtensionUIContext
  signal: AbortSignal
  call: Request
  notify(message: string): void
}) {
  const settings = await call<ComparisonSettings>('comparison.settings.get')
  const preferences = comparisonPreferences(settings, true)
  const selected = (text: string, active: boolean) => text + (active ? ' · 当前' : '')
  const menu = [
    {id:'policy', title:'Agent 发起 · ' + agentPolicies.find(item => item.id === settings.automatic)?.label},
    ...(settings.automatic !== 'manual' ? [{id:'agentLayout', title:'Agent 发起时确认窗口数'}] : []),
    {id:'defaultLayout', title:'新建独立工作台的默认布局'},
    {id:'preset', title:'默认外援预设'},
    {id:'taskWindowCount', title:'任务内默认窗口数'},
    {id:'model', title:'各布局的默认模型'},
    {id:'worktree', title:'工作树位置与命名'},
  ]
  const topic = await choose('工作台设置', menu, item => item.title)
  if (!topic) return
  let change: Partial<ComparisonSettings> | undefined
  let model: ComparisonLayoutModelChange | undefined
  switch (topic.id) {
    case 'policy': {
      const policy = await choose('Agent 发起权限', agentPolicies, item => selected(item.label, item.id === settings.automatic))
      if (!policy || policy.id === settings.automatic) return
      change = {automatic:policy.id}
      if (policy.id === 'proactive' && !preferences.taskPresetId) {
        if (!settings.presets.length) { notify('允许主动发起需要默认外援预设。请先配置预设。'); return }
        const preset = await choose('选择主动发起时使用的预设', settings.presets, item => item.name)
        if (!preset) return
        change.taskPresetId = preset.id
        change.defaultPresetId = preset.id
      }
      break
    }
    case 'agentLayout': {
      const layout = await choose('Agent 发起时', layouts, item => selected(item.label, item.id === preferences.agentAutoLayout))
      if (layout) change = {agentAutoLayout:layout.id}
      break
    }
    case 'defaultLayout': {
      const choices = [{id:'auto' as const, label:'自动'}, ...LAYOUT_PRESET_LIST]
      const layout = await choose('新建独立工作台的默认布局', choices, item => selected(item.label, item.id === preferences.defaultLayout))
      if (layout) change = {defaultLayout:layout.id}
      break
    }
    case 'preset': {
      const preset = await choose('默认外援预设', [...(settings.automatic === 'proactive' ? [] : [{id:'', name:'使用默认窗数'}]), ...settings.presets],
        item => selected(item.name, item.id === preferences.taskPresetId))
      if (preset) change = {taskPresetId:preset.id, defaultPresetId:preset.id, taskWindowCount:undefined}
      break
    }
    case 'taskWindowCount': {
      const size = await choose('任务内默认窗口数（含原会话）', TASK_LAYOUT_CHOICES, item =>
        selected(item.count + ' 个窗口', item.count === preferences.taskWindowCount))
      if (size) change = {taskWindowCount:size.count}
      break
    }
    case 'model': {
      const layout = await choose('选择布局', LAYOUT_PRESET_LIST, item => item.label)
      if (!layout) return
      const rows = Array.from({length:layout.count}, (_, index) => ({
        index, current:preferences.layoutModels[layout.id]?.[index]?.model ?? '留空',
      }))
      const row = await choose('选择默认模型对应的窗口', rows, item => '窗口 ' + (item.index + 1) + ' · ' + item.current)
      if (!row) return
      const available = await call<Array<ComparisonModel & {name?: string}>>('api/models')
      const options = [{label:'留空', model:null}, ...available.map(({name, ...model}) => ({
        label:(name || model.model) + ' · ' + model.provider, model,
      }))]
      const choice = await choose('窗口 ' + (row.index + 1) + ' 默认模型', options, item => item.label)
      if (choice) model = {layout:layout.id, index:row.index, model:choice.model}
      break
    }
    case 'worktree': {
      const worktree = preferences.worktree
      const fields = ['存放位置', '工作树名称模板', '本地分支前缀']
      const field = await choose('工作树位置与命名', fields, item => item)
      let patch: Partial<ComparisonWorktreePreferences>
      if (field === '存放位置') {
        const location = await choose(field, locations, item => selected(item.label, item.id === worktree.location))
        if (!location) return
        const directory = location.id === 'custom' ? (await ui.input('工作树存放目录（绝对路径）', worktree.directory, {signal}))?.trim() : undefined
        if (location.id === 'custom' && !directory) return
        patch = {location:location.id, directory}
      } else if (field === '工作树名称模板') {
        const nameTemplate = (await ui.input('支持 {project}、{window}、{date}', worktree.nameTemplate, {signal}))?.trim()
        if (!nameTemplate) return
        patch = {nameTemplate}
      } else if (field === '本地分支前缀') {
        const branchPrefix = (await ui.input(field, worktree.branchPrefix, {signal}))?.trim()
        if (!branchPrefix) return
        patch = {branchPrefix}
      } else return
      change = {worktree:{...worktree, ...patch}}
      break
    }
  }
  if (!change && !model) return
  const latest = await call<ComparisonSettings>('comparison.settings.get')
  await call('comparison.settings.save', {
    settings:{...latest, ...change},
    ...(model && {layoutModelChanges:[model]}),
  })
  notify('工作台设置已保存。')
}
