/** Stable delivery vocabulary shared by host adapters and workbench UI. */
export type BroadcastMode = 'queue' | 'steer'
export type PaneTurnStatus = 'sent' | 'queued' | 'steered' | 'timeout' | 'error' | 'pending' | 'skipped' | 'cancelled'
