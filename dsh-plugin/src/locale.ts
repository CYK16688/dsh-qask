import type { GeneratedTitle } from '../../workbench-core/src/comparison-types.js'

declare const __QASK_EN_MESSAGES__: Readonly<Record<string, string>>
declare const __QASK_EN_ERRORS__: Readonly<Record<string, string>>

const messages = typeof __QASK_EN_MESSAGES__ === 'undefined' ? {} : __QASK_EN_MESSAGES__
const errors = typeof __QASK_EN_ERRORS__ === 'undefined' ? {} : __QASK_EN_ERRORS__
const placeholder = /\{(\d+)\}/g
let readHostLanguage: (() => string | undefined) | undefined

export function setWorkbenchLanguage(readLanguage: () => string | undefined): void {
  readHostLanguage = readLanguage
}

export function isWorkbenchEnglish(): boolean {
  const language = readHostLanguage?.() ?? globalThis.document?.documentElement?.lang
  return /^en(?:$|[-_])/i.test(language ?? '')
}

function interpolate(template: string, values: readonly unknown[]): string {
  return values.length ? template.replace(placeholder, (token, index: string) =>
    Number(index) < values.length ? String(values[Number(index)]) : token) : template
}

export function translateMessage(key: string, ...values: unknown[]): string {
  const template = isWorkbenchEnglish() && Object.hasOwn(messages, key) ? messages[key] : key
  return interpolate(template, values)
}

function escapePattern(value: string): string {
  return value.replace(/[.*+?^$\{\}()|[\]\\]/g, '\\$&')
}

const errorPatterns = Object.entries(errors).flatMap(([source, target]) => {
  const variables = [...source.matchAll(placeholder)]
  if (!variables.length) return []
  let position = 0
  let pattern = '^'
  for (const variable of variables) {
    pattern += escapePattern(source.slice(position, variable.index)) + '([\\s\\S]*?)'
    position = variable.index + variable[0].length
  }
  pattern += escapePattern(source.slice(position)) + '$'
  return [{ pattern: new RegExp(pattern), target, indices: variables.map(variable => Number(variable[1])) }]
})

export function translateDiagnostic(message: string): string {
  if (!isWorkbenchEnglish() || !/\p{Script=Han}/u.test(message)) return message
  if (Object.hasOwn(messages, message)) return messages[message]
  if (Object.hasOwn(errors, message)) return errors[message]
  for (const { pattern, target, indices } of errorPatterns) {
    const match = pattern.exec(message)
    if (!match) continue
    const values: string[] = []
    indices.forEach((index, position) => {
      const value = match[position + 1]
      values[index] = Object.hasOwn(messages, value) ? messages[value] : value
    })
    return interpolate(target, values)
  }
  return message
}

const feedbackKeys = new Set(['message', 'notice', 'reason', 'branchReason', 'error', 'warning', 'gitWarning', 'worktreeError',
  'cleanupNote', 'note', 'detail', 'waitReason', 'failureLabel'])

const generatedLabels = new Set(['主线', '原主线', '其他窗口', '工作树'])

function translateGeneratedLabel(value: string, generated: GeneratedTitle): string {
  if (generated !== true) {
    if (!generated || typeof generated !== 'object') return value
    const suffix = generated.suffix === 'restored' ? ' · 恢复'
      : generated.suffix === 'old-worktree' ? ' · 旧工作树' : undefined
    if (!suffix || !value.endsWith(suffix)) return value
    const base = value.slice(0, -suffix.length)
    const label = generated.base ? translateGeneratedLabel(base, generated.base) : base
    return generated.suffix === 'restored' ? `${label} · ${translateMessage('恢复')}` : translateMessage('{0} · 旧工作树', label)
  }
  if (generatedLabels.has(value)) return messages[value] ?? errors[value] ?? value
  const window = /^窗口 (\d+)$/u.exec(value)
  if (window) return translateMessage('窗口 {0}', window[1])
  const group = /^(\d+) 窗口工作台$/u.exec(value)
  if (group) return translateMessage('{0} 窗口工作台', group[1])
  return value
}

export function parseLocalizedReply(text: string): any {
  if (!isWorkbenchEnglish()) return JSON.parse(text)
  return JSON.parse(text, (key, value) => {
    if (value?.generatedTitle && typeof value.title === 'string') {
      value.title = translateGeneratedLabel(value.title, value.generatedTitle)
    }
    return typeof value === 'string' && feedbackKeys.has(key) ? translateDiagnostic(value) : value
  })
}
