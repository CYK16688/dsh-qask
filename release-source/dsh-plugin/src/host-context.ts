import type { PersistedEvent } from './broadcast-results.js'

export interface SessionFace {
  header: { cwd?: string; id?: string }
}

export interface AgentFace {
  session: SessionFace
  status?: string
  ctx?: { get?(service: string): any }
}

type AgentResolution = { agent?: AgentFace; error?: { message?: string } } | undefined

export interface MultipaneHostContext {
  inject?(services: string[], callback: (scope: any) => unknown): unknown
  webServer: {
    register(route: {
      kind: 'exact' | 'prefix'
      path: string
      handler: (req: any, res: any) => void | Promise<void>
    }): () => void
  }
  sessions: {
    get?(id: string): SessionFace | undefined
    flush(session: unknown): Promise<unknown> | unknown
  }
  connection: {
    requestRejection(request: { headers: Record<string, string | string[] | undefined> }): 401 | 403 | undefined
  }
  sessionController?: SessionControllerService
  agents?: { create(options: unknown): Promise<{ agent: AgentFace; dispose(): Promise<void> }> }
  effect(callback: () => void | (() => void), label?: string): unknown
  on?(name: 'session/event', callback: (session: SessionFace, event: PersistedEvent) => void | Promise<void>): unknown
  on?(name: 'workspace/session-unarchiving', callback: (request: { sessionId: string }) => void | Promise<void>): unknown
  on?(name: 'working-directory/access', callback: (request: { agent: AgentFace; path: string | null; signal: AbortSignal },
    next: () => Promise<string>) => Promise<string>): unknown
  get?(service: string): any
}

interface SessionControllerService {
  resolveAgent(sessionId: string): Promise<AgentResolution>
  modelCatalog?(): Promise<{ groups: Array<{ id: string; models: Array<{ id: string; name?: string }> }> }>
}
