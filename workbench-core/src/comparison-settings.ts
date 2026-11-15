import type { ComparisonSettings, ComparisonWorktreePreferences } from './comparison-types.js'

export const defaultWorktreePreferences: ComparisonWorktreePreferences = {
  location: 'managed', nameTemplate: '{project}-{window}', branchPrefix: 'codex/assist',
}

export function comparisonPreferences(settings: ComparisonSettings, nativeWorkbench = false) {
  const taskPresetId = settings.taskPresetId ?? settings.defaultPresetId
  const taskPreset = settings.presets.find(preset => preset.id === taskPresetId)
  return {
    standalonePresetId: settings.standalonePresetId ?? settings.defaultPresetId,
    taskPresetId,
    taskWindowCount: settings.taskWindowCount ?? 1 + (taskPreset?.slots.length ?? 1),
    startupBehavior: settings.startupBehavior ?? 'preset',
    workspaceSource: settings.workspaceSource ?? 'context',
    fixedWorkspace: settings.fixedWorkspace ?? '',
    defaultStartFrom: settings.defaultStartFrom ?? 'after-team',
    defaultLayout: settings.defaultLayout ?? 'auto',
    layoutModels: settings.layoutModels ?? {},
    collapseUnselected: settings.collapseUnselected ?? true,
    remindWorktreeCleanup: settings.remindWorktreeCleanup ?? false,
    standaloneWorktree: settings.standaloneWorktree ?? (nativeWorkbench ? 'create' : 'current'),
    startMaximized: settings.startMaximized ?? false,
    worktree: { ...defaultWorktreePreferences, ...settings.worktree },
  }
}
