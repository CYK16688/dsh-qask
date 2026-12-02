# Session view API — client facts from the shipped desktop build

DSH Desktop 0.2.2-rc.1 已实测每格可挂载独立原生会话。插件在 `main` 注册自己的工作台并声明一个 session-scoped 子槽，从宿主取得 `SessionProvider` 和 `renderFactorySlot`。每格通过 `sessions.retain(sessionId)` 获得真实会话引用，再在 provider 中渲染 `conversation.content` 的 `embedded` 变体。实现见 `src/native-conversation.ts`。以下为找到此入口前的宿主结构取证。

Derived from compiled JS only: no `.d.ts` ships (manifests declare `lib/types/**/*.d.ts`, 
but the asar carries only `lib/client.js` + `lib/index.js`).

Extracted with `@electron/asar extract-file`; local names below:

| local name | package (`lib/client.js`) |
| --- | --- |
| `session.client.js` | `dsh-client-ui-session` |
| `conversation.client.js` | `dsh-client-ui-conversation` |
| `layout.client.js` | `dsh-client-ui-layout` |
| `sidebar-right.client.js` | `dsh-client-ui-sidebar-right` |
| `renderer/client.js` | `dsh-client-ui-renderer` |

`dsh-client-ui-slots` is **not shipped as a file** — required as an external, only ever a
`devDependency`. Line numbers refer to the extracted files.

## 1. Slot names

Declaration: `slots.register({ name, key?, kind?, scope?, children, … }, Component)`.
Contribution: `slots.inject("<slotName>", function* () { … })`.

Every slot string literal found, deduped:

`contextMenu.content`, `contextMenu.icon`, `conversation.composer.bar`, `conversation.content` 
`conversation.header`, `conversation.input.dock` 
`conversation.session`, `conversation.session.header` 
`conversation.session.header.corner`, `conversation.session.header.views.actions` 
`conversation.user.text`, `conversation.user.text.node`, `conversation.view`, `main` 
`main.conversation`, `rightbar`, `rightbar.session`, `root` 
`settings.general.item`, `sidebar.right.pane.tab` 
`sidebar.right.pane.tab.title`, `sidebar.right.tab.guide.actions`

**The conversation / main-area slot is `main`**, declared `keyed` by `ui-layout`
(`layout.client.js:713-716`):

```js
"main": {
    kind: "keyed",
    scope: "root"
},
```

The centre column paints one entry of it (`layout.client.js:121-129`):

```js
function MainPanel({ usePanelInfo, renderSlot }) {
    const panelId = usePanelInfo((info) => info.activePanelId);
    return (0, react_jsx_runtime.jsx)("div", {
        className: AppFrame_module_css_default.mainPanel,
        "data-global-panel": panelId !== null || void 0,
        children: renderSlot("main", {}, { entryKey: panelId ?? "conversation" })
    });
}
```

## 2. How a session view is mounted

Slot-only. `ui-conversation` exports **no React component**
(`conversation.client.js:23127-23139`): `Config, ConversationController,
ConversationDefinitionRegistry, ConversationEventRegistry, ConversationLocationIndex,
ConversationNodeAssembler, ConversationViewRegistry, EMPTY_CONVERSATION_SNAPSHOT,
UiConversation, UnsupportedImageMediaTypeError, apply, conversationPhase, inject,
inspectRequestPrompt`. `ConversationPanel` / `ConversationRoot` are module-internal.

Registration (`conversation.client.js:23102-23117`):

```js
slots.inject("main", function* () {
    yield slots.register({
        name: "main",
        key: "conversation",
        children: { "main.conversation": {
            kind: "single",
            scope: "session-maybe"
        } }
    }, ConversationPanel);
```

The panel takes **no session id** (`conversation.client.js:20618-20625`):

```js
/**
* Render the Conversation with optional current-Session binding.
* @param props - main-slot inputs and the declared Conversation renderer.
* @returns the Conversation subtree.
*/
function ConversationPanel({ renderSlot }) {
    return renderSlot("main.conversation", {});
}
```

The session arrives through **slot scope**, installed by `ui-session`
(`session.client.js:1118-1135`): `ctx.slots.installScope("session", service.adapter)` after
`ctx.slots.provideRoot({ hooks: { sessions, sessionStatus }, keyedHooks: { … } })`.

Standard binding a `session` / `session-maybe` entry receives (`session.client.js:755-764`):

```js
const BUILTIN_SOURCE = {
    hooks: ["session"],
    keyedHooks: ["projection"],
    props: ["sessionId"],
    resolve: (binding) => ({
        hooks: { session: binding.session },
        keyedHooks: { projection: (key) => binding.session.projections.faceOf(key) },
        props: { sessionId: binding.sessionId }
    })
};
```

So a session-scoped component is called with `sessionId` + hooks — e.g.
`ConversationHeader({ sessionId, useSession, useConversation, renderSlot })`
(`conversation.client.js:20634`).
### Minimal call site for our pane

A pane never receives `sessionId` as a mount argument — the scope injects it. Supported shape
for **one** pane (our own keyed `main` entry + a session-scoped child slot):

```js
// our plugin client.js
ctx.slots.inject("main", function* () {
    yield ctx.slots.register({
        name: "main",
        key: "panes",                         // our own keyed entry in `main`
        children: { "panes.view": { kind: "single", scope: "session-maybe" } }
    }, PanesView);
});

// what our pane component must render, given a sessionId
function Pane(props) {
    const { sessionId } = props;              // supplied by the session scope, not by us
    return props.renderSlot("panes.view", {}); // session-bound subtree
}
```

For N panes each bound to a **different** session, `scope: "session-maybe"` above is not
enough: the scope binds the *current* session, and there is no shipped API to bind a pane to
an arbitrary `sessionId`. See §3 and §5.
## 3. One page, N sessions?

**Not through the shipped shell — it assumes one active main panel.** Witnesses:

1. `MainPanel` paints a single `entryKey`: `activePanelId ?? "conversation"` (§1).
   Other `main` entries are retained, not painted (`layout.client.js:696-697`):
   `ctx.slots.entries("main").flatMap((entry) => entry.options.key === void 0 ? [] : [entry.options.key])`
2. The subtree is bound by scope, not by id (§2), so the session is decided by whoever
   supplies the scope binding.
3. The renderer refuses a scoped slot without a binding: `if (scopeBinding === void 0) throw
   new SlotAssemblyError('…')` (renderer `client.js`).

The only exposed per-pane hook is the adapter on the `uiSession` service
(`session.client.js:802-806`):

```js
this.adapter = {
    current: this.current,
    bindingSource: (target) => this.bindingSource(target),
    renderArea: renderSessionArea
};
```

`bindingSource` demands a live reference (`session.client.js:837-843`), and rejects a foreign
one — `if (this.sessions.binding(reference.sessionId) !== owner) throw new Error("ui-session:
Session reference is not active in this Controller")`.

So a per-pane wrapper must build one
`bindingSource({ sessionId, binding: ctx.sessions.binding(sessionId) })` per pane and get the
slot engine to use it for that pane's scope. **未证实** that the engine accepts an external
binding — that logic is in `dsh-client-ui-slots`,  which is not shipped.

## 4. `package.json` → `dsh.client.inject`

Holds **package names**, plus `"platform": "web"`. Verbatim `inject` arrays:

- `@deepseek-ai/dsh-client-ui-session`: @deepseek-ai/dsh-api-remote-access, @deepseek-ai/dsh-api-remotes, @deepseek-ai/dsh-api-session-controller, @deepseek-ai/dsh-client-ui-renderer
- `@deepseek-ai/dsh-client-ui-conversation`: @deepseek-ai/dsh-api-session-controller, @deepseek-ai/dsh-client-file-upload, @deepseek-ai/dsh-client-locale, @deepseek-ai/dsh-client-ui-layout, @deepseek-ai/dsh-client-ui-renderer, @deepseek-ai/dsh-client-ui-session, @deepseek-ai/dsh-client-ui-settings, @deepseek-ai/dsh-client-ui-workspace, @deepseek-ai/dsh-client-ui-context-menu
- `@deepseek-ai/dsh-client-ui-layout`: @deepseek-ai/dsh-client-locale, @deepseek-ai/dsh-client-ui-renderer, @deepseek-ai/dsh-client-ui-session, @deepseek-ai/dsh-client-ui-theme, @deepseek-ai/dsh-client-shortcuts
- `@deepseek-ai/dsh-client-ui-sidebar-right`: @deepseek-ai/dsh-api-session-controller, @deepseek-ai/dsh-client-resources, @deepseek-ai/dsh-client-ui-conversation, @deepseek-ai/dsh-client-ui-layout, @deepseek-ai/dsh-client-ui-session, @deepseek-ai/dsh-client-shortcuts, @deepseek-ai/dsh-client-ui-context-menu

Never declare `dsh-client-ui-slots` (dev-only external).

## 5. 未证实 (missing evidence)

- How to bind an arbitrary `sessionId` into a slot scope for N panes: needs the unshipped
  `dsh-client-ui-slots` engine (`scopeBinding` resolution) + the session-reference provider.
- Whether a plugin may render another package's slot (`main.conversation`) from its own
  subtree. The renderer enforces ownership (`SlotOwnershipError`,  `StaleAuthorizationError`);
  the re-render rule itself is in the unshipped engine.
- Whether `main` can paint more than the active entry (`kind: "keyed"` allows N
  registrations; painting is 1 per §1).
- All signatures are inferred from call shapes — no shipped types.
