import { createBroadcastSuggestions, type BroadcastFileReference, type BroadcastSkill } from '../../workbench-ui/src/broadcast-suggestions.js'

type FetchValue = <T>(path: string, body?: object, signal?: AbortSignal) => Promise<T>

export function createPiBroadcastSuggestions(value: FetchValue) {
  return createBroadcastSuggestions({
    skills: {
      async list(body, signal) {
        return { ok: true, value: await value<{skills: BroadcastSkill[]}>('api/session/skills', body, signal) }
      },
    },
    fileReferences: {
      async list(sessionId, query, signal) {
        return { ok: true, value: await value<BroadcastFileReference[]>('api/session/files', { sessionId, query }, signal) }
      },
    },
  }, { skillPrefix: 'skill:' })
}
