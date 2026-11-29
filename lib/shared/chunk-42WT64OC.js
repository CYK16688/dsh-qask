// ../workbench-ui/src/layout-ui.ts
var PRESETS = [
  { id: "single", label: "\u5355\u683C", count: 1, columns: "minmax(0, 1fr)", rows: "minmax(180px, 1fr)" },
  { id: "dual", label: "\u53CC\u683C", count: 2, columns: "repeat(2, var(--qask-pane-track))", rows: "minmax(180px, 1fr)" },
  { id: "triple", label: "\u4E09\u683C", count: 3, columns: "repeat(3, var(--qask-pane-track))", rows: "minmax(180px, 1fr)" },
  { id: "quad", label: "\u56DB\u683C", count: 4, columns: "repeat(2, var(--qask-pane-track))", rows: "repeat(2, minmax(180px, 1fr))" },
  { id: "hexa", label: "\u516D\u683C", count: 6, columns: "repeat(3, var(--qask-pane-track))", rows: "repeat(2, minmax(180px, 1fr))" }
];
var MULTI_WINDOW_PRESETS = PRESETS.filter((preset) => preset.id !== "single");
function layoutForPaneCount(layout, paneCount) {
  const saved = PRESETS.find((preset) => preset.id === layout?.preset);
  if (saved && (layout?.paneCount === paneCount || layout?.paneCount === void 0 && saved.count >= paneCount)) return saved;
  return PRESETS.find((preset) => preset.count >= paneCount) ?? PRESETS[PRESETS.length - 1];
}

export {
  PRESETS,
  MULTI_WINDOW_PRESETS,
  layoutForPaneCount
};
