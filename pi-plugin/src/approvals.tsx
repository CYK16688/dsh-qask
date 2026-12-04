import React, { useEffect, useState } from 'react'
import { pollWhileVisible, value } from './api.js'

interface Approval {
  id: string
  sessionTitle?: string
  tool: 'bash' | 'write' | 'edit'
  cwd: string
  target: string
  input: { command?: string; content?: string; edits?: Array<{ oldText: string; newText: string }> }
}

export function Approvals() {
  const [requests, setRequests] = useState<Approval[]>([])
  const [pending, setPending] = useState('')
  const [error, setError] = useState('')
  useEffect(() => pollWhileVisible(800, signal => value<Approval[]>('api/approval/list', {}, signal), setRequests), [])
  async function decide(id: string, approved: boolean) {
    setPending(id)
    setError('')
    try {
      await value('api/approval/decide', { id, approved })
      setRequests((current) => current.filter((request) => request.id !== id))
    } catch (error) { setError(error instanceof Error ? error.message : String(error)) }
    finally { setPending('') }
  }
  if (!requests.length && !error) return null
  const current = requests[0]
  return <section className="approval-panel" aria-label="工作区写入审批">
    {error && <div role="alert">{error}</div>}
    {current && <>
      <div className="approval-header" role="status">
        <strong>{current.tool === 'bash' ? '运行命令' : current.tool === 'write' ? '写入文件' : '编辑文件'}</strong>
        {current.sessionTitle && <span>{current.sessionTitle}</span>}
        {requests.length > 1 && <span>共 {requests.length} 项待审批</span>}
      </div>
      <code className="approval-path">{current.tool === 'bash' ? current.cwd : current.target}</code>
      {current.tool === 'bash' && <pre>{current.input.command}</pre>}
      {current.tool !== 'bash' && <details>
        <summary>查看写入内容</summary>
        <pre>{current.input.content ?? current.input.edits?.map(({ oldText, newText }) =>
          ['− ' + oldText, '+ ' + newText].join('\n')).join('\n\n')}</pre>
      </details>}
      <div className="approval-actions">
        <button disabled={!!pending} onClick={() => void decide(current.id, false)}>拒绝</button>
        <button disabled={!!pending} onClick={() => void decide(current.id, true)}>仅允许本次</button>
      </div>
    </>}
  </section>
}
