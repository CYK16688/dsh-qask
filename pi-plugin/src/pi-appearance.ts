import type { Theme } from '@earendil-works/pi-coding-agent'
import { colorToHex } from '@earendil-works/pi-tui'
import { piThemeRoles, type PiAppearance } from './theme.js'

/** Pi resolves theme tokens against the active terminal before we reuse them in the workbench. */
export function readPiAppearance(theme?: Pick<Theme, 'appearance' | 'colors'>): PiAppearance | null {
  if (!theme) return null
  const colors = theme.colors
  const palette: NonNullable<PiAppearance['palette']> = {}
  for (const role of piThemeRoles) {
    const color = colors?.[role]
    if (color) palette[role] = colorToHex(color)
  }
  const {appearance} = theme
  return {scheme: appearance === 'light' || appearance === 'dark' ? appearance : undefined, palette}
}
