import type { BroadcastSuggestion, BroadcastSuggestionProvider } from './broadcast-composer.js'

export type RemoteResult<T> = {ok: true; value: T} | {ok: false; error: {message: string}}
export interface BroadcastSkill {name: string; description?: string}
export interface BroadcastFileReference {path: string; kind: 'file' | 'directory'}

export interface BroadcastCatalogs {
  skills?: {list(request: {sessionId: string; query?: string}, signal: AbortSignal): Promise<RemoteResult<{skills: BroadcastSkill[]}>>}
  fileReferences?: {list(sessionId: string, query: string, signal: AbortSignal): Promise<RemoteResult<BroadcastFileReference[]>>}
}

interface SuggestionOptions {
  rankByName?: (skills: BroadcastSkill[], query: string) => BroadcastSkill[]
  skillPrefix?: string
  MenuSurface?: BroadcastSuggestionProvider['MenuSurface']
  ReferenceIconRegular?: BroadcastSuggestionProvider['ReferenceIconRegular']
}

// The Remote returns a path, not an editor token. Follow DSH's formatFileMention
// grammar: directories keep a quoted mention open so the user can descend.
function fileSuggestion(file: BroadcastFileReference): BroadcastSuggestion | undefined {
  const directory = file.kind === 'directory'
  const path = directory ? file.path + '/' : file.path
  if (!file.path || /[\u0000-\u001f\u007f-\u009f"]/u.test(path)) return
  const insertText = /\s/u.test(path) ? '@"' + path + (directory ? '' : '"') : '@' + path
  return {label: path, insertText, kind: file.kind}
}

function valueOf<T>(response: RemoteResult<T>): T {
  if (!response.ok) throw new Error(response.error.message)
  return response.value
}

export function createBroadcastSuggestions(catalogs: BroadcastCatalogs, options: SuggestionOptions): BroadcastSuggestionProvider {
  const { skillPrefix = '' } = options
  return {
    MenuSurface: options.MenuSurface,
    ReferenceIconRegular: options.ReferenceIconRegular,
    skillPrefix,
    async search(kind, query, sessionIds, signal) {
      signal.throwIfAborted()
      const targets = [...new Set(sessionIds)]
      if (!targets.length || targets.some(id => !id)) return []
      const lists = await Promise.all(targets.map(async sessionId => {
        if (kind === 'skill') {
          if (!catalogs.skills) throw new Error('技能列表暂不可用。')
          const {skills} = valueOf(await catalogs.skills.list({sessionId, query}, signal))
          const matches = options.rankByName ? options.rankByName(skills, query)
            : skills.filter(skill => skill.name.toLowerCase().includes(query.toLowerCase()))
          return matches.map((skill): BroadcastSuggestion => ({
            label: '/' + skillPrefix + skill.name, insertText: '/' + skillPrefix + skill.name, description: skill.description, kind: 'skill',
          }))
        }
        if (!catalogs.fileReferences) throw new Error('文件列表暂不可用。')
        const paths = valueOf(await catalogs.fileReferences.list(sessionId, query, signal))
        return paths.map(fileSuggestion).filter((item): item is BroadcastSuggestion => item !== undefined)
      }))
      signal.throwIfAborted()
      // Compare full tokens, including directory markers, rather than basenames.
      const otherTargets = lists.slice(1).map(items => new Set(items.map(item => item.insertText)))
      return lists[0].filter(item => otherTargets.every(target => target.has(item.insertText)))
    },
  }
}
