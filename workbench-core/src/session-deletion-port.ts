export class NativeSessionDeleteError extends Error {
  readonly code: 'busy' | 'stale' | 'not-found' | 'unsupported' | 'pending'

  constructor(code: NativeSessionDeleteError['code'], message: string, options?: ErrorOptions) {
    super(message, options)
    this.code = code
    this.name = 'NativeSessionDeleteError'
  }
}

export interface NativeSessionDeletionPreview {
  sessionId: string
  title: string
  cwd: string
  artifactDirectories: string[]
  revision: string
  requiresRestart: boolean
  blockedReason?: string
}

export interface NativeSessionDeletionOptions {
  expectedRevision?: string
  parentSessionId?: string
}

export interface NativeSessionDeletionPort {
  preview(sessionId: string, options?: NativeSessionDeletionOptions): Promise<NativeSessionDeletionPreview>
  archive(sessionId: string, options?: NativeSessionDeletionOptions): Promise<void>
  remove(sessionId: string, options?: NativeSessionDeletionOptions): Promise<void>
  descendants(sessionId: string, confirmed: ReadonlyMap<string, string | undefined>):
    Promise<Array<{sessionId: string; parentSessionId: string; external?: true}>>
}
