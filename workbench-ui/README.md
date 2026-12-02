# Shared workbench UI

The layout, broadcasts, settings, comparison cards and web chat views live here.
Hosts inject their conversation renderer, request transport, attachment services
and browser bridge. This package does not import a host implementation.

Build the six shared stylesheets in this order, then include the host theme:

- `src/workbench.css`
- `src/broadcast.css`
- `src/pane-worktree.css`
- `src/comparison.css`
- `src/workbench-groups.css`
- `src/web-chat.css`

DSH supplies `dsh-plugin/src/theme.css`; Pi supplies `pi-plugin/theme.css`.
Shared styles use `--qask-*` semantic properties. Native DSH conversation sizing
and DSH theme token mapping belong only to its theme file. CSS class names and
browser storage identities retain their historic names to preserve existing
saved layouts, site settings and attachment caches; they are not imports of DSH.

`createWebChatWorkbench` accepts a fourth argument returning the host browser
bridge. Without a bridge it cannot embed websites. Native chat is provided by
the host through the existing conversation dependency; its permissions, models
and lifecycle remain host-owned.
