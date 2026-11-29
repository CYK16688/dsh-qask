// ../workbench-core/src/comparison-settings.ts
var defaultWorktreePreferences = {
  location: "managed",
  nameTemplate: "{project}-{window}",
  branchPrefix: "codex/assist"
};
var agentAutoLayoutValues = ["ask", "direct", "dual", "triple", "quad", "five", "hexa"];
function normalizeAgentAutoLayout(value) {
  return value !== "ask" && agentAutoLayoutValues.some((choice) => choice === value) ? "direct" : "ask";
}
function normalizeStoredComparisonSettings(settings) {
  const { workspaceSource, fixedWorkspace, startMaximized, agentAutoLayout, ...current } = settings;
  return agentAutoLayout === void 0 ? current : { ...current, agentAutoLayout: normalizeAgentAutoLayout(agentAutoLayout) };
}
function comparisonPreferences(settings, nativeWorkbench = false) {
  const taskPresetId = settings.taskPresetId ?? settings.defaultPresetId;
  const taskPreset = settings.presets.find((preset) => preset.id === taskPresetId);
  return {
    standalonePresetId: settings.standalonePresetId ?? settings.defaultPresetId,
    taskPresetId,
    taskWindowCount: settings.taskWindowCount ?? 1 + (taskPreset?.slots.length ?? 1),
    startupBehavior: settings.startupBehavior ?? "preset",
    defaultStartFrom: settings.defaultStartFrom ?? "after-team",
    defaultLayout: settings.defaultLayout ?? "auto",
    agentAutoLayout: normalizeAgentAutoLayout(settings.agentAutoLayout),
    layoutModels: settings.layoutModels ?? {},
    collapseUnselected: settings.collapseUnselected ?? true,
    remindWorktreeCleanup: settings.remindWorktreeCleanup ?? false,
    standaloneWorktree: settings.standaloneWorktree ?? (nativeWorkbench ? "create" : "current"),
    worktree: { ...defaultWorktreePreferences, ...settings.worktree }
  };
}

export {
  defaultWorktreePreferences,
  agentAutoLayoutValues,
  normalizeAgentAutoLayout,
  normalizeStoredComparisonSettings,
  comparisonPreferences
};
