import { createComparisonTools, comparisonToolContext } from '../../workbench-core/src/comparison-tools.js'
import type { ComparisonService } from './comparison.js'
import { isNativeSubagent } from './comparison-native.js'

/** Translate DSH tool execution and synchronous prompt assembly at the host boundary. */
export function registerComparisonTools(scope: any, service: ComparisonService): void {
  const tools = scope.get?.('tools') ?? scope.tools
  if (!tools?.register) return
  service.native.activateTools(scope)
  const prompt = scope.get?.('systemPrompt') ?? scope.systemPrompt
  if (typeof prompt?.context === 'function' && typeof scope.on === 'function') {
    const name = 'qask:comparison-presets'
    const contexts = new WeakMap<object, string>()
    prompt.context({name, order: 117, interpolate: false, required: true,
      text: ({agent}: any) => isNativeSubagent(agent) ? '' : contexts.get(agent?.session) ?? ''})
    scope.on('system-prompt/assemble', async (_assembly: unknown, {agent}: any, next: () => Promise<any>) => {
      const assembly = await next()
      const session = agent?.session
      if (!session?.header?.id) return assembly
      const text = await comparisonToolContext(service, session.header.id, isNativeSubagent(agent))
      contexts.set(session, text)
      return {...assembly, contexts: assembly.contexts.map((entry: any) => entry.name === name ? {...entry, text} : entry)}
    })
  }
  for (const tool of createComparisonTools(service)) tools.register({...tool,
    execute: (args: unknown, exec: any) => tool.execute(args, {
      sessionId: exec.agent?.session?.header?.id,
      events: exec.agent?.session?.snapshotEvents?.() ?? [],
      isSubagent: isNativeSubagent(exec.agent), callId: exec.callId, signal: exec.signal,
    }),
  })
}
