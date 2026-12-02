# Shared workbench core

This package owns workbench state, layout/model preferences, broadcast batches and
retry identity, Git snapshots/diffs/application, test evidence, and safe worktree
recovery. It does not import either plugin, their UI components, or their themes.

`ComparisonService(host, options)` requires an explicit `ComparisonNative` adapter
and a `WorkbenchHostPort` from `src/host.ts`. Adapters normalize native events to the
stable event shape before passing them to the service. The service never looks up
Cordis services or creates host sessions itself. Native session handles stay in
the adapters; working-directory operations cross the boundary by session ID.

The event vocabulary is a compatibility contract for previously stored results,
including `dsh-turn` provenance. Its spelling does not imply a runtime dependency
on DSH. New adapters must preserve sequence/turn boundaries and distinguish an
accepted delivery from a completed turn. A capability must reflect actual host
enforcement, especially read-only execution and queue cancellation.

## Existing histories

No migration is required. Schema version 1, `plugin-data/dsh-multipane`, snapshot
paths, run/session/request IDs and continuation references retain their existing
values. Adapters must wrap asynchronous request/event callbacks in
`withWorkbenchDataHome(hostDataDirectory, callback)`. Pi keeps its own existing
root; the legacy DSH default remains for old package entry points. No adapter may
point at the other host's native session store.

The DSH `src/*.ts` compatibility entry points re-export this implementation. Those
wrappers are intentional: existing packaged imports and consumers can continue
to address the same module filenames while all domain changes happen here.
