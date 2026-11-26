/**
 * 布局预设 —— 沿用 Qask 的页面方案（single / dual / triple / quad），
 * 并在此基础上**新增 6 格 hexa**（3 列 × 2 行）。
 *
 * Qask 的实现方式（src/renderer.js `LAYOUT_PRESETS`… 正确名 `LAYOUT_PRESETS`）是：
 *   每个预设给 count + columns（+ 可选 rows）字符串，
 *   由 `setPanelsLayoutGeometry()` 写到容器的 `--panel-columns` / `--panel-rows` 上。
 * 这里照同一套数据形状做，只是多了 hexa。
 */

/** 预设 id。 */
export type LayoutPresetId = 'single' | 'dual' | 'triple' | 'quad' | 'hexa'

/** 一个预设的几何与窗格数。 */
export interface LayoutPreset {
  id: LayoutPresetId
  label: string
  count: number
  columns: string
  rows?: string
}

/** 全部预设（顺序即按钮顺序）。 */
export const LAYOUT_PRESET_LIST: readonly LayoutPreset[] = [
  { id: 'single', label: '单格', count: 1, columns: '1fr' },
  { id: 'dual', label: '双格', count: 2, columns: 'repeat(2, 1fr)' },
  { id: 'triple', label: '三格', count: 3, columns: 'repeat(3, 1fr)' },
  { id: 'quad', label: '四格', count: 4, columns: 'repeat(2, 1fr)', rows: 'repeat(2, minmax(0, 1fr))' },
  { id: 'hexa', label: '六格', count: 6, columns: 'repeat(3, 1fr)', rows: 'repeat(2, minmax(0, 1fr))' },
]


/** Task window counts are independent of grid capacity (five uses the six-cell grid). */
export const TASK_LAYOUT_CHOICES = [
  {id: 'dual', layout: 'dual', count: 2, label: '双格'},
  {id: 'triple', layout: 'triple', count: 3, label: '三格'},
  {id: 'quad', layout: 'quad', count: 4, label: '四格'},
  {id: 'five', layout: 'hexa', count: 5, label: '五窗'},
  {id: 'hexa', layout: 'hexa', count: 6, label: '六格'},
] as const
export type TaskLayoutChoice = typeof TASK_LAYOUT_CHOICES[number]['id']
