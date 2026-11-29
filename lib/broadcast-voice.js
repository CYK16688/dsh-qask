// src/broadcast-voice.ts
var activitySlot = "conversation.input.activity";
var namespace = "voice-input";
function createBroadcastVoiceInput(React, slots, locale) {
  const { useMemo, useSyncExternalStore } = React;
  if (!useMemo || !useSyncExternalStore || !React.Component || !slots?.entriesOfSlot || !slots.subscribe || !locale?.bind || !locale.subscribe || !locale.getSnapshot) return;
  const subscribe = (listener) => slots.subscribe(activitySlot, listener);
  const current = () => {
    try {
      return slots.entriesOfSlot(activitySlot)[0];
    } catch {
      return void 0;
    }
  };
  const subscribeLocale = (listener) => locale.subscribe(listener);
  const localeVersion = () => locale.getSnapshot().revision;
  class VoiceBoundary extends React.Component {
    state = { failed: false };
    static getDerivedStateFromError() {
      return { failed: true };
    }
    render() {
      return this.state.failed ? null : this.props.children;
    }
  }
  const BoundControl = ({ entry, ...props }) => {
    const revision = useSyncExternalStore(subscribeLocale, localeVersion);
    const t = useMemo(() => locale.bind(namespace), [revision]);
    const controls = useMemo(() => {
      if (typeof entry.component !== "function") return;
      let provided;
      try {
        provided = entry.inject?.(props.sessionId);
      } catch {
        return;
      }
      if (!provided?.hooks?.speechReadiness || !provided.hooks.pluginNavigation || typeof provided.createRecording !== "function" || typeof provided.transcribe !== "function") return;
      const { hooks, ...actions } = provided;
      const selectors = {};
      for (const [name, store] of Object.entries(hooks)) {
        if (!name || !store || typeof store.subscribe !== "function" || typeof store.getSnapshot !== "function") return;
        const listen = (listener) => store.subscribe(listener);
        const read = () => store.getSnapshot();
        selectors["use" + name[0].toUpperCase() + name.slice(1)] = (select) => select(useSyncExternalStore(listen, read));
      }
      return { ...actions, ...selectors };
    }, [entry, props.sessionId]);
    return controls ? React.createElement(entry.component, { ...controls, t, ...props }) : null;
  };
  return function BroadcastVoiceInput(props) {
    const entry = useSyncExternalStore(subscribe, current);
    if (entry?.locale !== namespace) return null;
    return React.createElement(
      VoiceBoundary,
      { key: props.sessionId },
      React.createElement(BoundControl, { ...props, entry })
    );
  };
}
export {
  createBroadcastVoiceInput
};
