export interface BrowserStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
  removeItem?(key: string): void
}

let override: BrowserStorage | undefined

export function setBrowserStorage(storage: BrowserStorage | undefined): void {
  override = storage
}

export function browserStorage(): BrowserStorage | undefined {
  return override ?? (globalThis as typeof globalThis & { localStorage?: BrowserStorage }).localStorage
}
