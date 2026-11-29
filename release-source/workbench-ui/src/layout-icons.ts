import type { PRESETS } from './layout-ui.js'

type LayoutId = typeof PRESETS[number]['id']
type CreateElement = (tag: string, props: Record<string, unknown>, ...children: any[]) => any

const grids: Record<LayoutId, readonly [columns: number, rows: number]> = {
  single: [1, 1],
  dual: [2, 1],
  triple: [3, 1],
  quad: [2, 2],
  hexa: [3, 2],
}

/** Layout geometry for the window controls. */
export function layoutIcon(h: CreateElement, id: string): any {
  const [columns, rows] = Object.hasOwn(grids, id) ? grids[id as LayoutId] : grids.dual
  const frameWidth = 20
  const frameHeight = 14
  const gap = 2
  const width = (frameWidth - gap * (columns - 1)) / columns
  const height = (frameHeight - gap * (rows - 1)) / rows
  const panes = Array.from({ length: columns * rows }, (_, index) => h('rect', {
    key: index,
    x: (24 - frameWidth) / 2 + (index % columns) * (width + gap),
    y: (20 - frameHeight) / 2 + Math.floor(index / columns) * (height + gap),
    width,
    height,
    rx: columns === 1 ? 2.6 : 1.25,
  }))

  return h('svg', {
    className: 'dsh-multipane__icon dsh-multipane__layout-icon',
    viewBox: '0 0 24 20',
    fill: 'currentColor',
    'aria-hidden': true,
    focusable: 'false',
  }, ...panes)
}
