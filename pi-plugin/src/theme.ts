export const piThemeRoles = [
  'accent', 'borderAccent', 'borderMuted', 'text', 'muted', 'error', 'selectedBg',
  'userMessageBg', 'userMessageText', 'toolPendingBg', 'toolOutput',
] as const

export interface PiAppearance {
  scheme?: 'light' | 'dark'
  palette?: Partial<Record<typeof piThemeRoles[number], string>>
}

const hexColor = /^#[a-f\d]{6}$/i

function textOnAccent(accent: string) {
  const linear = (offset: number) => {
    const channel = parseInt(accent.slice(offset, offset + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5) > 0.179 ? '#000' : '#fff'
}

export function readPiTheme(query: URLSearchParams): PiAppearance {
  const scheme = query.get('theme')
  const appearance: PiAppearance = scheme === 'light' || scheme === 'dark' ? {scheme} : {}
  const encoded = query.get('palette')
  if (!encoded || encoded.length > 2048) return appearance
  try { appearance.palette = JSON.parse(encoded) } catch { /* Leave the default palette in use. */ }
  return appearance
}

export function applyPiTheme(style: CSSStyleDeclaration, appearance: PiAppearance) {
  const {scheme, palette} = appearance
  if (scheme === 'light' || scheme === 'dark') style.colorScheme = scheme
  else style.removeProperty('color-scheme')
  for (const role of piThemeRoles) {
    const color = palette?.[role]
    if (typeof color === 'string' && hexColor.test(color)) style.setProperty('--pi-' + role, color)
    else style.removeProperty('--pi-' + role)
  }
  const accent = palette?.accent
  if (typeof accent === 'string' && hexColor.test(accent)) style.setProperty('--pi-accentText', textOnAccent(accent))
  else style.removeProperty('--pi-accentText')
}
