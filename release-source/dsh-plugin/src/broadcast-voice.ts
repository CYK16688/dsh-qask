import type {BroadcastVoiceProps} from './broadcast-composer.js'

const activitySlot = 'conversation.input.activity'
const namespace = 'voice-input'

interface Observable {
  getSnapshot(): unknown
  subscribe(listener: () => void): () => void
}

interface RecordingControls {
  createRecording: () => unknown
  transcribe: (...args: any[]) => unknown
  hooks: Record<string, Observable>
}

interface Activity {
  component: (props: any) => any
  locale?: string
  inject?: (sessionId: string) => RecordingControls
}

interface ActivitySlots {
  entriesOfSlot(slot: string): readonly Activity[]
  subscribe(slot: string, listener: () => void): () => void
}

interface Locale {
  bind(namespace: string): (key: string, values?: unknown) => string
  getSnapshot(): {revision: number}
  subscribe(listener: () => void): () => void
}

interface ReactBridge {
  createElement(component: any, props: any, ...children: any[]): any
  Component?: new (props: any) => {props: any}
  useMemo?<T>(factory: () => T, deps: readonly unknown[]): T
  useSyncExternalStore?<T>(subscribe: (listener: () => void) => () => void, getSnapshot: () => T): T
}

/** Use the elected DSH voice control and its own recording, readiness, and settings.
 * Its inputActions are supplied by the broadcast editor so it cannot write to a pane.
 */
export function createBroadcastVoiceInput(React: ReactBridge, slots?: ActivitySlots, locale?: Locale) {
  const {useMemo, useSyncExternalStore} = React
  if (!useMemo || !useSyncExternalStore || !React.Component || !slots?.entriesOfSlot || !slots.subscribe ||
      !locale?.bind || !locale.subscribe || !locale.getSnapshot) return

  const subscribe = (listener: () => void) => slots.subscribe(activitySlot, listener)
  const current = () => {
    try { return slots.entriesOfSlot(activitySlot)[0] } catch { return undefined }
  }
  const subscribeLocale = (listener: () => void) => locale.subscribe(listener)
  const localeVersion = () => locale.getSnapshot().revision

  class VoiceBoundary extends React.Component {
    state = {failed: false}
    static getDerivedStateFromError() { return {failed: true} }
    render() { return this.state.failed ? null : this.props.children }
  }

  const BoundControl = ({entry, ...props}: BroadcastVoiceProps & {entry: Activity}) => {
    const revision = useSyncExternalStore(subscribeLocale, localeVersion)
    const t = useMemo(() => locale.bind(namespace), [revision])
    const controls = useMemo(() => {
      if (typeof entry.component !== 'function') return
      let provided: RecordingControls | undefined
      try { provided = entry.inject?.(props.sessionId) } catch { return }
      if (!provided?.hooks?.speechReadiness || !provided.hooks.pluginNavigation ||
          typeof provided.createRecording !== 'function' || typeof provided.transcribe !== 'function') return
      // DSH inject exposes bare observables. Adapt them to the selector hooks
      // consumed by the registered component, as the native slot renderer does.
      const {hooks, ...actions} = provided
      const selectors: Record<string, (select: (value: unknown) => unknown) => unknown> = {}
      for (const [name, store] of Object.entries(hooks)) {
        if (!name || !store || typeof store.subscribe !== 'function' || typeof store.getSnapshot !== 'function') return
        const listen = (listener: () => void) => store.subscribe(listener)
        const read = () => store.getSnapshot()
        selectors['use' + name[0].toUpperCase() + name.slice(1)] = select => select(useSyncExternalStore(listen, read))
      }
      return {...actions, ...selectors}
    }, [entry, props.sessionId])
    return controls ? React.createElement(entry.component, {...controls, t, ...props}) : null
  }

  return function BroadcastVoiceInput(props: BroadcastVoiceProps) {
    const entry = useSyncExternalStore(subscribe, current)
    if (entry?.locale !== namespace) return null
    return React.createElement(VoiceBoundary, {key: props.sessionId},
      React.createElement(BoundControl, {...props, entry}))
  }
}
