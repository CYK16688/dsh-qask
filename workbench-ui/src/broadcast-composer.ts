/** The broadcast draft keeps browser Files until the user chooses recipients and sends. */
import { platformName } from '../../workbench-core/src/platform.js'
import type { BroadcastMode } from './host-contract.js'

export interface BroadcastFile {
  id: string
  file: Blob & { name: string }
}

type ImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif'
type UploadResult = { ok: true; value: { receiptId: string } } | { ok: false; error: { message: string } }
export interface FileUploadService {
  upload(sessionId: string, file: BroadcastFile['file'], name?: string, signal?: AbortSignal): Promise<UploadResult>
  uploadImage(sessionId: string, file: BroadcastFile['file'], mediaType: ImageMediaType, name?: string, signal?: AbortSignal): Promise<UploadResult>
}

export const MAX_BROADCAST_FILES = 16
const UPLOAD_TIMEOUT_MS = 60_000

function imageMediaType(type: string): ImageMediaType | undefined {
  if (type === 'image/png' || type === 'image/jpeg' || type === 'image/webp' || type === 'image/gif') return type
}

function fileLabel({ file }: BroadcastFile): string {
  return file.name || (imageMediaType(file.type) ? '图片' : '文件')
}

async function uploadAttachment(service: FileUploadService, sessionId: string, file: BroadcastFile['file'], signal?: AbortSignal) {
  if (signal?.aborted) throw new Error('附件上传已取消')
  const controller = new AbortController()
  const cancel = () => controller.abort(new Error('附件上传已取消'))
  signal?.addEventListener('abort', cancel, { once: true })
  const deadline = setTimeout(() => controller.abort(new Error('上传附件超时，可补发本次广播。')), UPLOAD_TIMEOUT_MS)
  try {
    const cancelled = new Promise<never>((_, reject) => {
      controller.signal.addEventListener('abort', () => reject(controller.signal.reason), { once: true })
    })
    const mediaType = imageMediaType(file.type)
    return await Promise.race([cancelled, mediaType
      ? service.uploadImage(sessionId, file, mediaType, file.name || undefined, controller.signal)
      : service.upload(sessionId, file, file.name || undefined, controller.signal)])
  } finally {
    clearTimeout(deadline)
    signal?.removeEventListener('abort', cancel)
  }
}

export async function prepareBroadcastAttachments(
  service: FileUploadService | undefined,
  targets: readonly { id: string; sessionId: string }[],
  files: readonly BroadcastFile[],
  signal?: AbortSignal,
  onProgress?: (completed: number, total: number) => void,
  onTargetReady?: (id: string, receipts?: string[], error?: string) => void,
): Promise<{ attachmentReceipts: Record<string, string[]>; errors: Record<string, string> }> {
  const attachmentReceipts: Record<string, string[]> = Object.create(null)
  const errors: Record<string, string> = Object.create(null)
  if (!files.length) return { attachmentReceipts, errors }

  const total = files.length * targets.length
  let completed = 0
  let next = 0
  onProgress?.(completed, total)
  async function uploadTargets(): Promise<void> {
    while (next < targets.length) {
      const target = targets[next++]
      const receipts: string[] = []
      try {
        if (!service) throw new Error(platformName() + ' 附件上传不可用')
        if (files.length > MAX_BROADCAST_FILES) throw new Error(`最多发送 ${MAX_BROADCAST_FILES} 个附件`)
        for (const attachment of files) {
          const result = await uploadAttachment(service, target.sessionId, attachment.file, signal)
          if (!result.ok) throw new Error(`${fileLabel(attachment)}：${result.error.message}`)
          if (!result.value.receiptId) throw new Error(`${fileLabel(attachment)}：${platformName()} 未返回上传凭据`)
          receipts.push(result.value.receiptId)
          onProgress?.(++completed, total)
        }
        attachmentReceipts[target.id] = receipts
      } catch (error) {
        errors[target.id] = error instanceof Error ? error.message : String(error)
      }
      onTargetReady?.(target.id, attachmentReceipts[target.id], errors[target.id])
    }
  }
  // Native receipts are session-scoped. Limit concurrent upload lanes as the stock composer does.
  await Promise.all(Array.from({ length: Math.min(targets.length, 2) }, uploadTargets))
  return { attachmentReceipts, errors }
}

interface ReactHost {
  createElement(type: any, props: any, ...children: any[]): any
  useEffect(effect: () => void | (() => void), deps: readonly unknown[]): void
  useRef<T>(initial: T): { current: T }
  useState<T>(initial: T): [T, (value: T | ((previous: T) => T)) => void]
}

export interface BroadcastSuggestion {
  label: string
  insertText: string
  description?: string
  kind?: 'directory' | 'file' | 'skill'
}

export interface BroadcastSuggestionProvider {
  search(kind: 'skill' | 'file', query: string, sessionIds: readonly string[], signal: AbortSignal): Promise<readonly BroadcastSuggestion[]>
  skillPrefix?: string
  MenuSurface?: any
  ReferenceIconRegular?: any
}

interface BroadcastInsertion {
  draft: string
  start: number
  end: number
}

export interface BroadcastVoiceProps {
  sessionId: string
  locked: boolean
  onActiveChange(active: boolean): void
  inputActions: {
    captureInsertion(): BroadcastInsertion
    insertText(text: string, span: BroadcastInsertion): boolean
  }
}

/** Use the token at the caret, and replace its remaining suffix when editing mid-token. */
export function broadcastSuggestionToken(text: string, caret: number, skillPrefix = '') {
  const before = text.slice(0, caret)
  const quoted = /(?:^|\s)@"([^"\r\n]*)$/u.exec(before)
  const plain = /(?:^|\s)([/@])([^\s"]*)$/u.exec(before)
  if (!quoted && !plain) return
  const rawQuery = quoted ? quoted[1] : plain![2]
  const kind = quoted || plain?.[1] === '@' ? 'file' as const : 'skill' as const
  const fixedPrefix = kind === 'skill' && rawQuery.startsWith(skillPrefix) ? skillPrefix : ''
  const query = rawQuery.slice(fixedPrefix.length)
  if (kind === 'skill' && !/^[\p{L}\p{N}_-]*$/u.test(query)) return
  const suffix = text.slice(caret)
  let tail: string | undefined
  if (quoted) tail = /^[^"\r\n]*"/u.exec(suffix)?.[0]
  else if (kind === 'skill') {
    const rest = !fixedPrefix && skillPrefix.startsWith(rawQuery) ? skillPrefix.slice(rawQuery.length) : ''
    const prefixTail = rest && suffix.startsWith(rest) ? rest : ''
    tail = prefixTail + /^[\p{L}\p{N}_-]*/u.exec(suffix.slice(prefixTail.length))![0]
  }
  else tail = /^[^\s"，。；：！？,;!?]*/u.exec(suffix)?.[0].replace(/[.:]+$/u, '')
  return {kind, query, start: caret - rawQuery.length - (quoted ? 2 : 1), end: caret + (tail?.length ?? 0)}
}

export interface BroadcastComposerProps {
  text: string
  files: readonly BroadcastFile[]
  busy: boolean
  sendBlocked?: string
  recipients: readonly { id: string; title: string; sessionId?: string }[]
  selectedPaneIds: readonly string[]
  audienceLabel?: string
  textOnly?: boolean
  nativeInput?: boolean
  attachmentProgress?: { completed: number; total: number }
  onCollapse?(): void
  compare?: { scope: 'round' | 'latest'; onClick(): void }
  onOpenBroadcastHistory?(): void
  onVoiceActiveChange?(active: boolean): void
  onSelectRecipient(id: string, checked: boolean): void
  onTextChange(text: string): void
  onFilesChange(files: BroadcastFile[]): void
  onSend(mode: BroadcastMode): void
}

const cls = (part: string) => `dsh-broadcast__${part}`
const iconPath = {
  add: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M18 6 6 18',
  compare: 'M4 5h16v14H4zM9 5v14M15 5v14',
  collapse: 'm7 10 5 5 5-5',
  document: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9m-6-6 6 6m-6-6v6h6M8 13h8m-8 4h8',
  history: 'M3 12a9 9 0 1 1 2.64 6.36M3 6v6h6m3-5v5l3 2',
  send: 'M12 19V5m-6 6 6-6 6 6',
}

export function createBroadcastComposer(React: ReactHost, suggestions?: BroadcastSuggestionProvider,
  VoiceInput?: (props: BroadcastVoiceProps) => any) {
  const h = React.createElement
  let menuCount = 0
  let fileId = 0

  function icon(kind: keyof typeof iconPath): any {
    return h('svg', { className: cls('icon'), viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
      strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true },
    h('path', { d: iconPath[kind] }))
  }

  function Attachment({ attachment, busy, remove }: { attachment: BroadcastFile; busy: boolean; remove(): void }): any {
    const [preview, setPreview] = React.useState('')
    React.useEffect(() => {
      if (!imageMediaType(attachment.file.type) || typeof URL.createObjectURL !== 'function') return
      const url = URL.createObjectURL(attachment.file)
      setPreview(url)
      return () => URL.revokeObjectURL(url)
    }, [attachment.file])
    const label = fileLabel(attachment)
    return h('li', { className: cls('attachment'), title: label },
      preview ? h('img', { className: cls('preview'), src: preview, alt: '' }) : icon('document'),
      h('span', { className: cls('filename') }, label),
      h('button', { type: 'button', className: cls('remove'), disabled: busy,
        'aria-label': `移除附件 ${label}`, onClick: remove }, icon('close')),
    )
  }

  return function BroadcastComposer(props: BroadcastComposerProps): any {
    const { text, files, busy, sendBlocked, recipients, selectedPaneIds, attachmentProgress, audienceLabel, textOnly, nativeInput, onCollapse,
      compare, onOpenBroadcastHistory, onSelectRecipient, onTextChange, onFilesChange, onSend } = props
    const compareLabel = compare?.scope === 'latest' ? '对比最新结果' : '对比本轮'
    const chooser = React.useRef<any>(null)
    const editor = React.useRef<any>(null)
    const [limitNotice, setLimitNotice] = React.useState(false)
    const [dragging, setDragging] = React.useState(false)
    const [voiceActive, setVoiceActive] = React.useState(false)
    React.useEffect(() => {
      if (!voiceActive || !props.onVoiceActiveChange) return
      props.onVoiceActiveChange(true)
      return () => props.onVoiceActiveChange?.(false)
    }, [voiceActive, props.onVoiceActiveChange])
    const draftTarget = React.useRef({busy, onTextChange})
    draftTarget.current = {busy, onTextChange}
    const voiceSession = !textOnly && !nativeInput && recipients[0]?.sessionId
    const sendLabel = textOnly ? '广播到选中网页' :
      (selectedPaneIds.length === recipients.length ? '发送给全部' : '发送给选中') + (audienceLabel ?? '会话')

    React.useEffect(() => {
      if (!editor.current) return
      editor.current.style.height = 'auto'
      editor.current.style.height = `${Math.min(editor.current.scrollHeight, 144)}px`
    }, [text])

    const [caret, setCaret] = React.useState<number | null>(null)
    const [composing, setComposing] = React.useState(false)
    const [dismissed, setDismissed] = React.useState('')
    const [active, setActive] = React.useState(0)
    const [matches, setMatches] = React.useState<{key: string; items: readonly BroadcastSuggestion[]; failed?: boolean} | null>(null)
    const menuId = React.useRef('')
    if (!menuId.current) menuId.current = 'qask-broadcast-suggestions-' + ++menuCount
    const token = suggestions && !textOnly && !nativeInput && !busy && !composing && caret !== null
      ? broadcastSuggestionToken(text, caret, suggestions.skillPrefix) : undefined
    const sessions = token ? selectedPaneIds.map(id => recipients.find(item => item.id === id)?.sessionId) : []
    const key = token && sessions.length && sessions.every(Boolean) ? JSON.stringify([token, sessions]) : ''
    const open = Boolean(key && key !== dismissed)
    const enabled = !open && !busy && !sendBlocked && !voiceActive && selectedPaneIds.length > 0 && (text.trim() !== '' || files.length > 0)
    const current = open && matches?.key === key ? matches : undefined
    const items = current?.items ?? []
    const rowId = (index: number) => menuId.current + '-' + index
    React.useEffect(() => {
      if (!open || !suggestions || !token) return
      const abort = new AbortController()
      setActive(0)
      setMatches(null)
      const timer = setTimeout(async () => {
        try {
          const items = await suggestions.search(token.kind, token.query, sessions as string[], abort.signal)
          if (!abort.signal.aborted) setMatches({key, items})
        } catch {
          if (!abort.signal.aborted) setMatches({key, items: [], failed: true})
        }
      }, 80)
      return () => { clearTimeout(timer); abort.abort() }
    }, [open, key])
    React.useEffect(() => {
      if (items[active]) editor.current?.ownerDocument?.getElementById(rowId(active))?.scrollIntoView?.({block: 'nearest'})
    }, [current, active])

    function readCaret(input: HTMLTextAreaElement) {
      if (suggestions && !textOnly && !nativeInput) setCaret(input.selectionStart === input.selectionEnd ? input.selectionStart : null)
    }

    // The host may finish dictating after the user edits the draft. Returning false
    // lets the native control offer to insert the transcript at a new position.
    const inputActions: BroadcastVoiceProps['inputActions'] = {
      captureInsertion() {
        const input = editor.current as HTMLTextAreaElement | null
        return {draft: input?.value ?? '', start: input?.selectionStart ?? 0, end: input?.selectionEnd ?? 0}
      },
      insertText(transcript, span) {
        const input = editor.current as HTMLTextAreaElement | null
        if (!input || !transcript || draftTarget.current.busy || input.value !== span.draft) return false
        input.setRangeText(transcript, span.start, span.end, 'end')
        draftTarget.current.onTextChange(input.value)
        input.focus()
        readCaret(input)
        return true
      },
    }

    function choose(item: BroadcastSuggestion) {
      const input = editor.current as HTMLTextAreaElement | null
      if (!input || !token || !open || input.value !== text || input.selectionStart !== caret || input.selectionEnd !== caret) return
      const directory = item.kind === 'directory'
      const space = !directory && !/^\s/u.test(text.slice(token.end)) ? ' ' : ''
      input.setRangeText(item.insertText + space, token.start, token.end, 'end')
      input.focus()
      const nextCaret = token.start + item.insertText.length + (directory ? 0 : 1)
      input.setSelectionRange(nextCaret, nextCaret)
      setCaret(nextCaret)
      setDismissed(key)
      onTextChange(input.value)
    }

    function suggestionKey(event: any): boolean {
      if (!open) return false
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDismissed(key)
        return true
      }
      if (event.altKey || event.shiftKey) return false
      const command = event.metaKey || event.ctrlKey
      if (event.key === 'Enter' || (event.key === 'Tab' && !command && items.length)) {
        event.preventDefault()
        if (!command && !event.repeat && items[active]) choose(items[active])
        return true
      }
      if (command) return false
      if (items.length && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        event.preventDefault()
        setActive(previous => (previous + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length)
        return true
      }
      return false
    }

    function add(picked: ArrayLike<BroadcastFile['file']>): void {
      if (busy || !picked.length) return
      const available = MAX_BROADCAST_FILES - files.length
      const attachments = Array.from(picked).slice(0, available).map((file) => ({ id: `broadcast-file-${++fileId}`, file }))
      setLimitNotice(picked.length > available)
      if (attachments.length) onFilesChange([...files, ...attachments])
    }

    function submit(event: { preventDefault(): void; repeat?: boolean }, mode: BroadcastMode): void {
      event.preventDefault()
      if (enabled && !event.repeat) onSend(mode)
    }

    return h('form', {
      className: 'dsh-broadcast', 'aria-label': textOnly ? '网页广播输入框' : '广播输入框',
      'data-dragging': dragging ? 'true' : undefined,
      onSubmit: (event: any) => {
        if (event.nativeEvent?.submitter?.closest?.('[data-broadcast-voice]')) { event.preventDefault(); return }
        submit(event, 'queue')
      },
      onDragOver: (event: any) => {
        if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return
        event.preventDefault()
        event.dataTransfer.dropEffect = busy || textOnly ? 'none' : 'copy'
        setDragging(!busy && !textOnly)
      },
      onDragLeave: (event: any) => {
        if (!event.relatedTarget?.nodeType || !event.currentTarget.contains(event.relatedTarget)) setDragging(false)
      },
      onDrop: (event: any) => {
        const picked = event.dataTransfer?.files
        if (!picked?.length) return
        event.preventDefault()
        setDragging(false)
        if (!textOnly) add(picked)
      },
    },
    files.length > 0 && h('ul', { className: cls('attachments'), 'aria-label': '广播附件' },
      ...files.map((attachment) => h(Attachment, { key: attachment.id, attachment, busy, remove: () => {
        setLimitNotice(false)
        onFilesChange(files.filter((item) => item.id !== attachment.id))
      } }))),
    open && h(suggestions?.MenuSurface ?? 'div', { className: cls('suggestions'), onMouseDown: (event: any) => event.preventDefault() },
      h('div', {id: menuId.current, role: 'listbox', 'aria-label': token?.kind === 'skill' ? '技能候选' : '文件候选'},
        ...items.map((item, index) => h('div', {key: item.insertText, role: 'option', id: rowId(index),
          'aria-selected': index === active, className: cls('suggestion'), onMouseEnter: () => setActive(index),
          onClick: () => choose(item)},
          token?.kind === 'file' && suggestions?.ReferenceIconRegular && h(suggestions.ReferenceIconRegular,
            {kind: item.kind === 'directory' ? 'folder' : 'file', size: 14}),
          h('span', null, item.label), item.description && h('small', null, item.description)))),
      !items.length && h('div', {role: 'status', className: cls('suggestion-status')}, !current ? '正在查找…'
        : current.failed ? '暂时无法读取候选' : token?.kind === 'skill' ? '所选窗口没有匹配的技能' : '所选窗口没有匹配的文件')),
    h('textarea', {
      className: cls('editor'), 'data-composer-input': nativeInput ? '' : undefined,
      'aria-label': nativeInput ? '会话消息' : textOnly ? '网页广播消息' : '广播消息',
      'aria-keyshortcuts': 'Meta+Enter Control+Enter',
      'aria-description': textOnly ? '已适配的网站会尝试发送，自定义网站只填入。' :
        audienceLabel ? '发送给选中的' + audienceLabel : undefined,
      placeholder: nativeInput ? '发送消息…' : textOnly ? '广播到选中的网页…' : audienceLabel ? '追问' + audienceLabel + '…' : '广播消息…',
      rows: 1, ref: editor,
      'aria-autocomplete': suggestions && !textOnly && !nativeInput ? 'list' : undefined,
      'aria-controls': open ? menuId.current : undefined,
      'aria-activedescendant': items[active] ? rowId(active) : undefined,
      value: text, readOnly: busy,
      onChange: (event: any) => { readCaret(event.currentTarget); setDismissed(''); onTextChange(event.currentTarget.value) },
      onSelect: (event: any) => readCaret(event.currentTarget),
      onFocus: (event: any) => { readCaret(event.currentTarget); setDismissed('') },
      onBlur: () => { setCaret(null); setComposing(false) },
      onCompositionStart: () => setComposing(true),
      onCompositionEnd: (event: any) => { setComposing(false); readCaret(event.currentTarget) },
      onKeyDown: (event: any) => {
        if (composing || event.nativeEvent?.isComposing || event.keyCode === 229 || suggestionKey(event)) return
        if (event.key !== 'Enter' || event.shiftKey || event.altKey || (event.ctrlKey && event.metaKey)) return
        submit(event, event.metaKey || event.ctrlKey ? 'steer' : 'queue')
      },
      onPaste: textOnly ? undefined : (event: any) => {
        const picked = event.clipboardData?.files
        if (!picked?.length || busy) return
        event.preventDefault()
        add(picked)
        const pastedText = event.clipboardData.getData('text/plain')
        if (pastedText) {
          const { selectionStart, selectionEnd } = event.currentTarget
          onTextChange(text.slice(0, selectionStart) + pastedText + text.slice(selectionEnd))
        }
      },
    }),
    limitNotice && h('div', { className: cls('status'), role: 'status' }, `最多添加 ${MAX_BROADCAST_FILES} 个附件。`),
    h('div', { className: cls('actions') },
      !textOnly && h('input', { type: 'file', hidden: true, multiple: true, ref: chooser, 'aria-label': '广播附件文件',
        onChange: (event: any) => {
          add(event.currentTarget.files ?? [])
          event.currentTarget.value = ''
        } }),
      !textOnly && h('button', { type: 'button', className: cls('add'), title: '添加文件或图片', 'aria-label': '添加文件或图片',
        disabled: busy || files.length >= MAX_BROADCAST_FILES, onClick: () => chooser.current?.click() }, icon('add')),
      compare && h('button', { type: 'button', className: cls('compare'),
        title: compare.scope === 'latest' ? '对比各窗口的最新结果' : '对比最近一轮各窗口的结果',
        'aria-label': compareLabel, onClick: compare.onClick }, icon('compare'), compareLabel),
      onOpenBroadcastHistory && h('button', { type: 'button', className: cls('tool'),
        'aria-label': '广播记录', title: '广播记录', onClick: onOpenBroadcastHistory }, icon('history')),
      onCollapse && h('button', { type: 'button', className: cls('tool'), 'aria-expanded': true,
        'aria-label': '收起广播栏', title: '收起底部广播栏，给窗口腾出空间', onClick: onCollapse }, icon('collapse')),
      attachmentProgress && h('span', { className: cls('status'), role: 'status' },
        `上传附件 ${attachmentProgress.completed}/${attachmentProgress.total}`),
      h('div', { className: cls('target') },
        h('div', { className: cls('recipient-list'), role: 'group', 'aria-label': '广播对象' },
          ...recipients.map((pane) => h('label', { key: pane.id, className: cls('recipient-option'), title: pane.title },
            h('input', { type: 'checkbox', className: 'dsh-multipane__checkbox', 'aria-label': '广播给 ' + pane.title,
              checked: selectedPaneIds.includes(pane.id), disabled: busy,
              onChange: (event: any) => onSelectRecipient(pane.id, event.currentTarget.checked) }),
            h('span', null, pane.title)))),
        VoiceInput && voiceSession && h('div', {className: cls('voice'), 'data-broadcast-voice': '', 'data-active': voiceActive || undefined},
          h(VoiceInput, {sessionId: voiceSession, locked: busy, onActiveChange: setVoiceActive, inputActions})),
        h('button', { type: 'submit', className: cls('send'), title: sendBlocked ?? (textOnly ? sendLabel : `${sendLabel}（排队）`), 'aria-label': sendLabel,
          disabled: !enabled }, icon('send'))),
    ))
  }
}
