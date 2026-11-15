import type { PaneLayout } from '../../workbench-core/src/store.js'

/** CSS layouts for any number of panes. Additional panes wrap to the next row. */
export const PRESETS = [
  { id: 'single', label: '单格', count: 1, columns: 'minmax(0, 1fr)', rows: 'minmax(180px, 1fr)' },
  { id: 'dual', label: '双格', count: 2, columns: 'repeat(2, var(--qask-pane-track))', rows: 'minmax(180px, 1fr)' },
  { id: 'triple', label: '三格', count: 3, columns: 'repeat(3, var(--qask-pane-track))', rows: 'minmax(180px, 1fr)' },
  { id: 'quad', label: '四格', count: 4, columns: 'repeat(2, var(--qask-pane-track))', rows: 'repeat(2, minmax(180px, 1fr))' },
  { id: 'hexa', label: '六格', count: 6, columns: 'repeat(3, var(--qask-pane-track))', rows: 'repeat(2, minmax(180px, 1fr))' },
] as const

/** Single-pane geometry remains readable for old histories and focused views only. */
export const MULTI_WINDOW_PRESETS = PRESETS.filter(preset => preset.id !== 'single')

export function layoutForPaneCount(layout: PaneLayout | undefined, paneCount: number): typeof PRESETS[number] {
  const saved = PRESETS.find((preset) => preset.id === layout?.preset)
  // Explicit choices apply to the count at which they were made. Keep legacy choices that fit.
  if (saved && (layout?.paneCount === paneCount || (layout?.paneCount === undefined && saved.count >= paneCount))) return saved
  return PRESETS.find((preset) => preset.count >= paneCount) ?? PRESETS[PRESETS.length - 1]
}
