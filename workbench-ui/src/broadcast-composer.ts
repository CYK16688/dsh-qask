/** The broadcast draft keeps browser Files until the user chooses recipients and sends. */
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

function imageMediaType(type: string): ImageMediaType | undefined {
  if (type === 'image/png' || type === 'image/jpeg' || type === 'image/webp' || type === 'image/gif') return type
}

function fileLabel({ file }: BroadcastFile): string {
  return file.name || (imageMediaType(file.type) ? '图片' : '文件')
}

export async function prepareBroadcastAttachments(
  service: FileUploadService | undefined,
  targets: readonly { id: string; sessionId: string }[],
  files: readonly BroadcastFile[],
  signal?: AbortSignal,
  onProgress?: (completed: number, total: number) => void,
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
        if (!service) throw new Error('DSH 附件上传不可用')
        if (files.length > MAX_BROADCAST_FILES) throw new Error(`最多发送 ${MAX_BROADCAST_FILES} 个附件`)
        for (const attachment of files) {
          if (signal?.aborted) throw new Error('附件上传已取消')
          const { file } = attachment
          const mediaType = imageMediaType(file.type)
          const result = mediaType
            ? await service.uploadImage(target.sessionId, file, mediaType, file.name || undefined, signal)
            : await service.upload(target.sessionId, file, file.name || undefined, signal)
          if (!result.ok) throw new Error(`${fileLabel(attachment)}：${result.error.message}`)
          if (!result.value.receiptId) throw new Error(`${fileLabel(attachment)}：DSH 未返回上传凭据`)
          receipts.push(result.value.receiptId)
          onProgress?.(++completed, total)
        }
        attachmentReceipts[target.id] = receipts
      } catch (error) {
        errors[target.id] = error instanceof Error ? error.message : String(error)
      }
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

export interface BroadcastComposerProps {
  text: string
  files: readonly BroadcastFile[]
  busy: boolean
  recipients: readonly { id: string; title: string }[]
  selectedPaneIds: readonly string[]
  audienceLabel?: string
  textOnly?: boolean
  nativeInput?: boolean
  attachmentProgress?: { completed: number; total: number }
  onSelectRecipient(id: string, checked: boolean): void
  onTextChange(text: string): void
  onFilesChange(files: BroadcastFile[]): void
  onSend(mode: BroadcastMode): void
}

const cls = (part: string) => `dsh-broadcast__${part}`
const iconPath = {
  add: 'M12 5v14M5 12h14',
  close: 'm6 6 12 12M18 6 6 18',
  document: 'M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9m-6-6 6 6m-6-6v6h6M8 13h8m-8 4h8',
  send: 'M12 19V5m-6 6 6-6 6 6',
}

export function createBroadcastComposer(React: ReactHost) {
  const h = React.createElement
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
    const { text, files, busy, recipients, selectedPaneIds, attachmentProgress, audienceLabel, textOnly, nativeInput,
      onSelectRecipient, onTextChange, onFilesChange, onSend } = props
    const chooser = React.useRef<any>(null)
    const editor = React.useRef<any>(null)
    const [limitNotice, setLimitNotice] = React.useState(false)
    const [dragging, setDragging] = React.useState(false)
    const enabled = !busy && selectedPaneIds.length > 0 && (text.trim() !== '' || files.length > 0)
    const sendLabel = textOnly ? '广播到选中网页' :
      (selectedPaneIds.length === recipients.length ? '发送给全部' : '发送给选中') + (audienceLabel ?? '会话')

    React.useEffect(() => {
      if (!editor.current) return
      editor.current.style.height = 'auto'
      editor.current.style.height = `${Math.min(editor.current.scrollHeight, 144)}px`
    }, [text])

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
      onSubmit: (event: any) => submit(event, 'queue'),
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
    h('textarea', {
      className: cls('editor'), 'data-composer-input': nativeInput ? '' : undefined,
      'aria-label': nativeInput ? '会话消息' : textOnly ? '网页广播消息' : '广播消息',
      'aria-keyshortcuts': 'Meta+Enter Control+Enter',
      'aria-description': textOnly ? '已适配的网站会尝试发送，自定义网站只填入。' :
        audienceLabel ? '发送给选中的' + audienceLabel : undefined,
      placeholder: nativeInput ? '发送消息…' : textOnly ? '广播到选中的网页…' : audienceLabel ? '追问' + audienceLabel + '…' : '广播消息…',
      rows: 1, ref: editor,
      value: text, readOnly: busy, onChange: (event: any) => onTextChange(event.currentTarget.value),
      onKeyDown: (event: any) => {
        if (event.key !== 'Enter' || event.shiftKey || event.altKey || (event.ctrlKey && event.metaKey)
          || event.nativeEvent?.isComposing || event.keyCode === 229) return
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
      attachmentProgress && h('span', { className: cls('status'), role: 'status' },
        `上传附件 ${attachmentProgress.completed}/${attachmentProgress.total}`),
      h('div', { className: cls('target') },
        h('div', { className: cls('recipient-list'), role: 'group', 'aria-label': '广播对象' },
          ...recipients.map((pane) => h('label', { key: pane.id, className: cls('recipient-option'), title: pane.title },
            h('input', { type: 'checkbox', className: 'dsh-multipane__checkbox', 'aria-label': '广播给 ' + pane.title,
              checked: selectedPaneIds.includes(pane.id), disabled: busy,
              onChange: (event: any) => onSelectRecipient(pane.id, event.currentTarget.checked) }),
            h('span', null, pane.title)))),
        h('button', { type: 'submit', className: cls('send'), title: textOnly ? sendLabel : `${sendLabel}（排队）`, 'aria-label': sendLabel,
          disabled: !enabled }, icon('send'))),
    ))
  }
}
