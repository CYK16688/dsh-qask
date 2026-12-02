export const piThemeRoles = [
  'accent', 'borderAccent', 'borderMuted', 'text', 'muted', 'error', 'selectedBg',
  'userMessageBg', 'userMessageText', 'toolPendingBg', 'toolOutput',
] as const

const hexColor = /^#[a-f\d]{6}$/i

function textOnAccent(accent: string) {
  const linear = (offset: number) => {
    const channel = parseInt(accent.slice(offset, offset + 2), 16) / 255
    return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * linear(1) + 0.7152 * linear(3) + 0.0722 * linear(5) > 0.179 ? '#000' : '#fff'
}

export function applyPiTheme(style: CSSStyleDeclaration, query: URLSearchParams) {
  const scheme = query.get('theme')
  if (scheme === 'light' || scheme === 'dark') style.colorScheme = scheme
  const encoded = query.get('palette')
  if (!encoded || encoded.length > 2048) return

  let colors: Record<string, unknown>
  try {
    colors = JSON.parse(encoded)
  } catch { return }
  if (!colors || typeof colors !== 'object' || Array.isArray(colors)) return
  for (const role of piThemeRoles) {
    const color = colors[role]
    if (typeof color !== 'string' || !hexColor.test(color)) continue
    style.setProperty('--pi-' + role, color)
    if (role === 'accent') style.setProperty('--pi-accentText', textOnAccent(color))
  }
}
