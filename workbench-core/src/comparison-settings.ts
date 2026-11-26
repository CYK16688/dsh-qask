import type { ComparisonSettings, ComparisonWorktreePreferences } from './comparison-types.js'

export const defaultWorktreePreferences: ComparisonWorktreePreferences = {
  location: 'managed', nameTemplate: '{project}-{window}', branchPrefix: 'codex/assist',
}

// Older clients saved the layout name to mean that the Agent should start directly.
export const agentAutoLayoutValues = ['ask', 'direct', 'dual', 'triple', 'quad', 'five', 'hexa'] as const

export function normalizeAgentAutoLayout(value: unknown): 'ask' | 'direct' {
  return value !== 'ask' && agentAutoLayoutValues.some(choice => choice === value) ? 'direct' : 'ask'
}

export function normalizeStoredComparisonSettings(settings: Omit<ComparisonSettings, 'agentAutoLayout'> & {
  workspaceSource?: unknown; fixedWorkspace?: unknown; startMaximized?: unknown; agentAutoLayout?: unknown
}): ComparisonSettings {
  const {workspaceSource, fixedWorkspace, startMaximized, agentAutoLayout, ...current} = settings
  return agentAutoLayout === undefined ? current : {...current, agentAutoLayout: normalizeAgentAutoLayout(agentAutoLayout)}
}

export function comparisonPreferences(settings: ComparisonSettings, nativeWorkbench = false) {
  const taskPresetId = settings.taskPresetId ?? settings.defaultPresetId
  const taskPreset = settings.presets.find(preset => preset.id === taskPresetId)
  return {
    standalonePresetId: settings.standalonePresetId ?? settings.defaultPresetId,
    taskPresetId,
    taskWindowCount: settings.taskWindowCount ?? 1 + (taskPreset?.slots.length ?? 1),
    startupBehavior: settings.startupBehavior ?? 'preset',
    defaultStartFrom: settings.defaultStartFrom ?? 'after-team',
    defaultLayout: settings.defaultLayout ?? 'auto',
    agentAutoLayout: normalizeAgentAutoLayout(settings.agentAutoLayout),
    layoutModels: settings.layoutModels ?? {},
    collapseUnselected: settings.collapseUnselected ?? true,
    remindWorktreeCleanup: settings.remindWorktreeCleanup ?? false,
    standaloneWorktree: settings.standaloneWorktree ?? (nativeWorkbench ? 'create' : 'current'),
    worktree: { ...defaultWorktreePreferences, ...settings.worktree },
  }
}
