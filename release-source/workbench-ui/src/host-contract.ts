/** Host-owned rendering and transport boundaries. No host runtime is imported here. */
export type { BroadcastMode, PaneTurnStatus } from '../../workbench-core/src/broadcast-types.js'
export interface ApiError { code: string; message: string }
export type Reply = { ok: true; value: any } | { ok: false; error: ApiError }
export interface NativeConversationKit {
  SessionProvider?: (props: any) => any
  renderFactorySlot?: (name: string, props: object, options?: { fallback: any }) => any
}
