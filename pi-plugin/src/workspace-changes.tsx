import React, { useEffect, useId, useRef, useState } from 'react'
import { READ_TIMEOUT_MS, readSignal, value } from './api.js'
import type { PiSessionChanges } from './session-changes.js'

const patchTitles = { staged: '已暂存', unstaged: '未暂存', untracked: '未跟踪' }

function fileLabel(file: PiSessionChanges['files'][number]) {
  if (file.conflict) return '冲突'
  if (file.untracked) return '未跟踪'
  if (file.staged && file.unstaged) return '已暂存 · 未暂存'
  return file.staged ? '已暂存' : '未暂存'
}

export function PiWorkspaceChanges({ sessionId, onClose }: { sessionId: string; onClose(): void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [revision, setRevision] = useState(0)
  const [result, setResult] = useState<{ sessionId: string; revision: number; changes?: PiSessionChanges; error?: string }>()
  const current = result?.sessionId === sessionId && result.revision === revision ? result : undefined
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { if (element?.open) element.close() }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    const deadline = AbortSignal.timeout(READ_TIMEOUT_MS)
    const signal = readSignal(controller.signal, deadline)
    void value<PiSessionChanges>('api/session/changes', { sessionId }, signal).then(
      changes => { if (!signal.aborted) setResult({ sessionId, revision, changes }) },
      error => {
        if (!controller.signal.aborted) setResult({ sessionId, revision,
          error: deadline.aborted ? '读取工作树改动超时。' : error?.message || '无法读取工作树改动。' })
      },
    )
    return () => controller.abort()
  }, [sessionId, revision])
  const changes = current?.changes
  return <dialog ref={dialog} aria-labelledby={titleId} onClose={onClose}
    className="dsh-comparison__selection-dialog pi-workspace-changes">
    <div className="dsh-comparison__dialog-frame">
      <header className="dsh-comparison__dialog-header">
        <h2 id={titleId}>工作树改动</h2>
        {changes && <div className="pi-workspace-changes-meta">
          <code>{changes.branch ?? '分离 HEAD'}</code>
          <span title={changes.cwd}>{changes.cwd}</span>
        </div>}
      </header>
      <div className="dsh-comparison__dialog-body" aria-busy={!current}>
        {!current && <p role="status">正在读取改动…</p>}
        {current?.error && <p role="alert">{current.error}</p>}
        {changes && !changes.files.length && <p>没有未提交改动。</p>}
        {changes && changes.files.length > 0 && <ul className="pi-workspace-changes-files">
          {changes.files.map(file => <li key={file.path}>
            <code>{file.path}</code><span>{fileLabel(file)}</span>
          </li>)}
        </ul>}
        {changes?.truncated && <p role="status">这里只显示部分改动预览。可在工作目录中查看完整内容。</p>}
        {changes?.patches.map(({ kind, text }) => <details key={kind} open={changes.patches.length === 1}>
          <summary>{patchTitles[kind]}的差异</summary>
          <pre tabIndex={0} aria-label={patchTitles[kind] + '的差异'}>{text}</pre>
        </details>)}
      </div>
      <footer className="dsh-comparison__dialog-footer">
        <button type="button" disabled={!current} onClick={() => setRevision(old => old + 1)}>刷新</button>
        <button type="button" autoFocus onClick={() => dialog.current?.close()}>关闭</button>
      </footer>
    </div>
  </dialog>
}
