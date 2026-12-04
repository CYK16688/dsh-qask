import type { ExtensionUIContext } from '@earendil-works/pi-coding-agent'
import { matchesKey, replaceControlCharacters, stripTerminalSequences, truncateToWidth, wrapTextWithAnsi } from '@earendil-works/pi-tui'

export function oneLine(value: string): string {
  return replaceControlCharacters(stripTerminalSequences(value))
}

export type NativeDialogs = ReturnType<typeof nativeDialogs>
export function nativeDialogs(ui: ExtensionUIContext, signal: AbortSignal) {
  async function choose<T>(title: string, items: readonly T[], label: (item: T) => string): Promise<T | undefined> {
    signal.throwIfAborted()
    const options = items.map((item, i) => (i + 1) + '. ' + oneLine(label(item)))
    const answer = await ui.select(oneLine(title), options, {signal})
    return answer ? items[options.indexOf(answer)] : undefined
  }
  async function many<T>(title: string, items: readonly T[], label: (item: T) => string, defaults: readonly T[] = []) {
    const selected = new Set(defaults)
    while (true) {
      const options = [{index: -1, label: '完成选择（' + selected.size + '）'},
        ...items.map((item, index) => ({index, label: (selected.has(item) ? '☑ ' : '☐ ') + label(item)}))]
      const answer = await choose(title, options, item => item.label)
      if (!answer) return
      if (answer.index === -1) return [...selected]
      const item = items[answer.index]
      if (selected.has(item)) selected.delete(item)
      else selected.add(item)
    }
  }
  async function read(title: string, sections: Array<{title: string; text: string}>, review = false) {
    if (!sections.length) return false
    signal.throwIfAborted()
    const pages = sections.map(section => ({title: oneLine(section.title),
      text: stripTerminalSequences(section.text).split('\n').map(oneLine).join('\n')}))
    return ui.custom<boolean>((tui, theme, _keys, done) => {
      let index = 0, scroll = 0, columnCount = 1, height = 1, maxScroll = 0
      let lastWidth = -1
      const cache = new Map<number, string[]>()
      const finish = () => done(false)
      signal.addEventListener('abort', finish, {once: true})
      if (signal.aborted) queueMicrotask(finish)
      return {
        dispose() { signal.removeEventListener('abort', finish) },
        invalidate() { lastWidth = -1 },
        handleInput(key) {
          if (matchesKey(key, 'escape')) return finish()
          if (matchesKey(key, 'enter')) return done(true)
          if (matchesKey(key, 'down')) scroll++
          else if (matchesKey(key, 'up')) scroll--
          else if (matchesKey(key, 'pageDown')) scroll += height
          else if (matchesKey(key, 'pageUp')) scroll -= height
          else if (matchesKey(key, 'left') || matchesKey(key, 'right')) {
            const next = index + (matchesKey(key, 'right') ? columnCount : -columnCount)
            if (next >= 0 && next < pages.length) { index = next; scroll = 0 }
          }
          scroll = Math.max(0, Math.min(scroll, maxScroll))
          tui.requestRender()
        },
        render(width) {
          columnCount = Math.min(pages.length, width >= 80 ? 2 : 1)
          index = Math.floor(index / columnCount) * columnCount
          const cellWidth = Math.max(1, Math.floor((width - 3 * (columnCount - 1)) / columnCount))
          height = Math.max(1, tui.terminal.rows - 7)
          if (lastWidth !== cellWidth) { cache.clear(); lastWidth = cellWidth }
          const columns = pages.slice(index, index + columnCount).map((page, i) => {
            let content = cache.get(index + i)
            if (!content) { content = wrapTextWithAnsi(page.text, cellWidth); cache.set(index + i, content) }
            return {title: page.title, content}
          })
          maxScroll = Math.max(0, ...columns.map(col => col.content.length - height))
          scroll = Math.min(scroll, maxScroll)
          const row = (cells: string[]) => cells.map(cell => truncateToWidth(cell, cellWidth, '…', true)).join(' │ ')
          const lines = [theme.fg('accent', truncateToWidth(oneLine(title), width)),
            theme.fg('muted', row(columns.map(col => col.title)))]
          for (let y = 0; y < height; y++) {
            if (columns.every(col => scroll + y >= col.content.length)) break
            lines.push(row(columns.map(col => col.content[scroll + y] ?? '')))
          }
          const page = pages.length > columnCount ? '← → 换窗口  ' + (index + 1) + '–' + (index + columns.length) + '/' + pages.length + '  ' : ''
          lines.push(theme.fg('dim', truncateToWidth(page + '↑ ↓ 滚动  PgUp/PgDn 翻页  Esc 返回' + (review ? '  Enter 继续' : ''), width)))
          return lines
        },
      }
    })
  }
  return {choose, many, read}
}
