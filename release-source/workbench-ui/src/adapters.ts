/** Web records are external links. The desktop Host rejects unmanaged guests. */
export function browserLink(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '') return null
  try {
    const url = new (globalThis as any).URL(value)
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) return url.href
  } catch {}
  return null
}
