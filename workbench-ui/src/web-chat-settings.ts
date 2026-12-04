import { browserStorage } from './browser-storage.js'
import { browserLink } from './adapters.js'
import { PRESETS, MULTI_WINDOW_PRESETS } from './layout-ui.js'
import { getWebChatAdapter, webChatPresets } from './web-chat-adapters.js'

const storageKey = 'dsh-multipane.web-chat'
type Layout = typeof PRESETS[number]['id']
export interface WebChatSite { id: string; name: string; url: string }
export interface WebChatSettings { layout: Layout; sites: WebChatSite[] }

function siteName(url: string): string {
  return new (globalThis as any).URL(url).hostname
}

function defaultWebChatSettings(layout: Layout = 'dual'): WebChatSettings {
  return { layout, sites: webChatPresets.map(site => ({ ...site, id: `preset-${siteName(site.url)}` })) }
}

export function readWebChatSettings(): WebChatSettings {
  try {
    const saved = JSON.parse(browserStorage()?.getItem(storageKey) ?? 'null')
    const layout = MULTI_WINDOW_PRESETS.find(preset => preset.id === saved?.layout)?.id ?? 'dual'
    const sites: WebChatSite[] = []
    if (Array.isArray(saved?.sites)) {
      const seen = new Set<string>()
      for (const site of saved.sites) {
        const url = browserLink(site?.url)
        if (!url || typeof site.id !== 'string' || !site.id || seen.has(site.id)) continue
        seen.add(site.id)
        sites.push({ id: site.id, url, name: typeof site.name === 'string' && site.name.trim() || siteName(url) })
      }
    } else if (Array.isArray(saved?.urls)) {
      for (const [index, value] of saved.urls.entries()) {
        const url = browserLink(value)
        if (url) sites.push({ id: `legacy-${index}`, url, name: siteName(url) })
      }
    } else {
      return defaultWebChatSettings(layout)
    }
    return { layout, sites }
  } catch { return defaultWebChatSettings() }
}

export function saveWebChatSettings(change: Partial<WebChatSettings>): WebChatSettings {
  const settings = { ...readWebChatSettings(), ...change }
  const target = browserStorage()
  if (!target) throw new Error('无法保存网页设置')
  target.setItem(storageKey, JSON.stringify(settings))
  return settings
}

export function normalizeWebChatSites(sites: readonly WebChatSite[]): WebChatSite[] {
  return sites.map((site, index) => {
    const url = browserLink(site.url)
    if (!url) throw new Error(`第 ${index + 1} 个网站需要有效的 HTTP 或 HTTPS 网址。`)
    return { ...site, url, name: site.name.trim() || siteName(url) }
  })
}

export function saveWebChatSites(sites: readonly WebChatSite[]): WebChatSettings {
  const normalized = normalizeWebChatSites(sites)
  try { return saveWebChatSettings({ sites: normalized }) }
  catch { throw new Error('网页设置未能保存，请重试。') }
}

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useState<T>(initial: T | (() => T)): [T, (value: T | ((previous: T) => T)) => void]
}

const field = 'dsh-multipane__field'
const button = 'dsh-multipane__button'
let nextId = 0

export function createWebChatSitesEditor(React: ReactHost) {
  const h = React.createElement
  return function WebChatSitesEditor({ onCancel, onSave, value, onChange, discard }: {
    onCancel?(): void; onSave?(settings: WebChatSettings): void
    value?: WebChatSite[]; onChange?(sites: WebChatSite[]): void
    discard?: { onDiscard(): void; onKeepEditing(): void }
  }): any {
    const [localSites, setLocalSites] = React.useState(() => readWebChatSettings().sites)
    const sites = value ?? localSites
    function setSites(change: (previous: WebChatSite[]) => WebChatSite[]): void {
      if (onChange) onChange(change(sites))
      else setLocalSites(change)
    }
    const [error, setError] = React.useState('')
    function update(id: string, change: Partial<WebChatSite>): void {
      setSites(previous => previous.map(site => site.id === id ? { ...site, ...change } : site))
      setError('')
    }
    function append(preset = { name: '', url: '' }): void {
      const id = (globalThis as any).crypto?.randomUUID?.() ?? `web-${Date.now()}-${++nextId}`
      setSites(previous => [...previous, { id, ...preset }])
      setError('')
    }
    function move(index: number, offset: number): void {
      setSites(previous => {
        const to = index + offset
        if (to < 0 || to >= previous.length) return previous
        const result = previous.slice()
        result[index] = previous[to]
        result[to] = previous[index]
        return result
      })
    }
    function save(event: { preventDefault(): void }): void {
      event.preventDefault()
      let settings: WebChatSettings
      try { settings = saveWebChatSites(sites) }
      catch (failure) { setError((failure as Error).message); return }
      onSave?.(settings)
    }

    return h(onSave ? 'form' : 'div', { className: 'dsh-web-chat__settings', 'aria-label': '常用网站',
      ...(onSave ? { onSubmit: save, noValidate: true } : {}) },
      h('div', { className: 'dsh-comparison__settings-fields' },
        h('div', { className: 'dsh-web-chat__settings-toolbar' },
          h('select', { className: field, 'aria-label': '选择常用网站', value: '',
            onChange: (event: any) => {
              const preset = webChatPresets.find(site => site.url === event.currentTarget.value)
              if (preset) append(preset)
            } },
          h('option', { value: '', disabled: true }, '选择常用网站'),
          ...webChatPresets.map(site => h('option', { key: site.url, value: site.url }, site.name))),
          h('button', { type: 'button', className: button, onClick: () => append() }, '添加网站')),
        sites.length > 0 && h('ol', { className: 'dsh-web-chat__sites' },
          ...sites.map((site, index) => {
            const label = site.name.trim() || `网站 ${index + 1}`
            const url = browserLink(site.url)
            const mode = url && (getWebChatAdapter(url).autoSend ? '可直接发送' : '仅填入')
            const control = (action: string, icon: string, onClick: () => void, disabled = false) =>
              h('button', { type: 'button', className: button + ' dsh-multipane__button--icon',
                'aria-label': action + ' ' + label, title: action, disabled, onClick }, icon)
            return h('li', { key: site.id, className: 'dsh-web-chat__site' },
              h('label', null, '名称', h('input', { className: field, 'aria-label': `网站 ${index + 1} 名称`,
                value: site.name, placeholder: '网站名称', onChange: (event: any) => update(site.id, { name: event.currentTarget.value }) })),
              h('label', null, '网址', h('input', { className: field, type: 'url', 'aria-label': `网站 ${index + 1} 网址`,
                value: site.url, placeholder: 'https://…', autoComplete: 'off', spellCheck: false,
                onChange: (event: any) => update(site.id, { url: event.currentTarget.value }) })),
              h('div', { className: 'dsh-web-chat__site-controls' },
                mode && h('small', null, mode),
                control('上移', '↑', () => move(index, -1), index === 0),
                control('下移', '↓', () => move(index, 1), index === sites.length - 1),
                control('移除', '×', () => { setSites(previous => previous.filter(item => item.id !== site.id)); setError('') })))
          }))),
      onSave && h('div', { className: 'dsh-comparison__settings-actions' },
        error && h('span', { className: 'dsh-multipane__alert', role: 'alert' }, error),
        discard && h('span', { role: 'alert' }, '有未保存的修改。'),
        h('button', { type: 'button', className: button, onClick: discard?.onDiscard ?? onCancel }, discard ? '放弃修改' : '取消'),
        discard && h('button', { type: 'button', className: button, onClick: discard.onKeepEditing }, '继续编辑'),
        h('button', { type: 'submit', className: button + ' dsh-multipane__button--primary' }, '保存网站')))
  }
}
