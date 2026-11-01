export declare const L0_TIMING_STATUS_VERSION: 1;
export declare const GOLD_DRAFTING_VERSION_ATTRIBUTE: 'data-babel-gold-drafting-version';
export declare const L0_TIMING_STATUS_ATTRIBUTE: 'data-babel-gold-l0-timing';
export declare const L0_TIMING_UPDATE_MESSAGE: 'babel-gold-drafting:l0-timing-update';
export declare const L0_TIMING_REPLAY_REQUEST: 'babel-gold-drafting:l0-timing-replay-request';
export interface L0TimingStatusProgress {
  phase: string;
  completed?: number;
  total?: number;
  lane?: string;
  model?: string;
  unit?: string;
}
export interface L0TimingStatus {
  version: 1;
  /** Monotonic within one Gold page script. */
  revision: number;
  /** Babel review action identity, shared by Original and enhanced timing identities. */
  reviewActionId: string;
  /** Gold canonical L0 timing identity for the published availability. */
  taskId: string;
  status: 'preparing' | 'queued' | 'running' | 'retrying' | 'available' | 'unavailable';
  /** Gold processing mode; Simple never creates timestamps without an explicit request. */
  mode: 'local' | 'advanced' | 'simple';
  updatedAt: number;
  position?: number;
  progress?: L0TimingStatusProgress;
  /** User-actionable terminal reason, present only for unavailable. */
  error?: string;
}
export interface L0TimingReplayRequest {
  type: 'babel-gold-drafting:l0-timing-replay-request';
  version: 1;
  reviewActionId: string;
}
export declare function isL0TimingStatusProgress(value: unknown): value is L0TimingStatusProgress;
export declare function isL0TimingStatus(value: unknown): value is L0TimingStatus;
export declare function readL0TimingStatus(documentRef?: Document | null): L0TimingStatus | null;
export declare function readGoldDraftingVersion(documentRef?: Document | null): string | null;
