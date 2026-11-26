import type { BroadcastCatalogs } from './broadcast-suggestions.js'

interface SkillCandidate {name: string; description?: string}
interface SkillMenu {
  getSnapshot(): {groups: readonly {source: string; status: string; items: readonly SkillCandidate[]}[]}
  subscribe(listener: () => void): () => void
}

const SKILL_QUERY_TIMEOUT_MS = 10_000
const NATIVE_SKILL_WAIT_MS = 500

function waitFor<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason)
    if (signal.aborted) abort()
    else signal.addEventListener('abort', abort, {once: true})
    void work.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort))
  })
}

function nativeSkillNames(menu: SkillMenu, signal: AbortSignal): Promise<Set<string>> {
  signal.throwIfAborted()
  const groupOf = () => menu.getSnapshot().groups.find(item => item.source === 'skill')
  const names = (items?: readonly SkillCandidate[]) => new Set(items?.map(item => item.name) ?? [])
  const initial = groupOf()
  if (initial?.status !== 'pending') return Promise.resolve(names(initial?.items))
  return new Promise((resolve, reject) => {
    let unsubscribe: (() => void) | undefined
    let settled = false
    function finish(items?: readonly SkillCandidate[]): void {
      if (settled) return
      settled = true
      clearTimeout(timer)
      unsubscribe?.()
      signal.removeEventListener('abort', abort)
      if (signal.aborted) reject(signal.reason)
      else resolve(names(items))
    }
    function read(): void {
      const group = groupOf()
      if (group?.status !== 'pending') finish(group?.items)
    }
    const abort = () => finish()
    const timer = setTimeout(() => finish(groupOf()?.items), NATIVE_SKILL_WAIT_MS)
    signal.addEventListener('abort', abort, {once: true})
    unsubscribe = menu.subscribe(read)
    if (settled) unsubscribe()
    else read()
  })
}

/** The native skill source also fetches on scope birth. Only opening its menu
 * should restore a worktree. Fill in any candidates its prewarm missed. */
export function installNativeWorktreeSkills(
  inputTriggers: {
    sessionOf(context: object): {menu: SkillMenu}
    registerSource(source: {
      trigger: '/'; name: string; order: number; showGroupTitle: false
      candidates(session: {sessionId: string}, request: {query: string; signal: AbortSignal}): Promise<SkillCandidate[]>
      onPick(pick: {candidate: SkillCandidate}): {text: string}
    }): () => void
  },
  bindingOf: (sessionId: string) => {ctx: object} | undefined,
  prepare: (sessionId: string, signal: AbortSignal) => Promise<boolean>,
  catalogs: BroadcastCatalogs,
  rankByName?: (skills: SkillCandidate[], query: string) => SkillCandidate[],
): () => void {
  const inFlight = new WeakMap<object, Promise<boolean>>()
  const restored = new WeakSet<object>()
  const lifetime = new AbortController()
  const unregister = inputTriggers.registerSource({
    trigger: '/', name: 'qask-worktree-skill', order: 3, showGroupTitle: false,
    async candidates({sessionId}, {query, signal}) {
      signal.throwIfAborted()
      const binding = bindingOf(sessionId)
      const skills = catalogs.skills
      if (!binding || !skills || lifetime.signal.aborted) return []
      const deadline = new AbortController()
      const request = AbortSignal.any([signal, lifetime.signal, deadline.signal])
      const timeout = setTimeout(() => deadline.abort(), SKILL_QUERY_TIMEOUT_MS)
      try {
        let opening = inFlight.get(binding)
        if (!opening) {
          // A new query can share the restoration even after the old query is cancelled.
          const restoreDeadline = new AbortController()
          const preparation = AbortSignal.any([lifetime.signal, restoreDeadline.signal])
          const restoreTimeout = setTimeout(() => restoreDeadline.abort(), SKILL_QUERY_TIMEOUT_MS)
          opening = waitFor(Promise.resolve().then(() => {
            preparation.throwIfAborted()
            return prepare(sessionId, preparation)
          }), preparation).then((success) => {
            if (success && !preparation.aborted) restored.add(binding)
            return success
          }, failure => {
            if (preparation.aborted) return false
            throw failure
          }).finally(() => {
            clearTimeout(restoreTimeout)
            inFlight.delete(binding)
          })
          inFlight.set(binding, opening)
        }
        await waitFor(opening, request)
        request.throwIfAborted()
        if (!restored.has(binding) || bindingOf(sessionId) !== binding) return []
        const [response, existing] = await Promise.all([
          waitFor(skills.list({sessionId, query}, request), request),
          nativeSkillNames(inputTriggers.sessionOf(binding.ctx).menu, request),
        ])
        request.throwIfAborted()
        if (!response.ok || bindingOf(sessionId) !== binding) return []
        const matches = rankByName ? rankByName(response.value.skills, query)
          : response.value.skills.filter(skill => skill.name.toLowerCase().includes(query.toLowerCase()))
        return matches.filter(skill => !existing.has(skill.name))
      } catch (failure) {
        signal.throwIfAborted()
        if (request.aborted) return []
        throw failure
      } finally {
        clearTimeout(timeout)
        deadline.abort()
      }
    },
    onPick: ({candidate}) => ({text: `/${candidate.name} `}),
  })
  return () => { lifetime.abort(); unregister() }
}
