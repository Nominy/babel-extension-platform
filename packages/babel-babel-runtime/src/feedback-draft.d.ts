export interface FeedbackDraftCommit {
  status: 'no-fiber' | 'no-draft-hook' | 'pending' | 'committed';
  detail?: string;
}
export interface FeedbackDraftGateDiagnostics {
  /** This lease's preference; another extension may still protect the draft. */
  enabled: boolean;
  effectiveEnabled: boolean;
  pendingHolds: number;
  last: { stepId: string; reason: string; heldMs: number; commit: FeedbackDraftCommit | null; releasedAt: number } | null;
  definitions: { stepId: string; status: string; elapsedMs: number } | null;
  lastError: { stage: string; error: string; at: number } | null;
}
export interface FeedbackDraftGate {
  setEnabled(enabled: boolean): void;
  dispose(): void;
  /** Stable live diagnostics object, compatible with the Helper feedback panel. */
  getDiagnostics(): FeedbackDraftGateDiagnostics;
}
export interface FeedbackDraftHooks {
  /** The editor's getOrCreateDraft mutation observer is mounted. */
  draftMutation: boolean;
  /** The editor's getFormInputsByStepId query observer is mounted. */
  definitionsQuery: boolean;
  definitions: Array<{ id: string; [key: string]: unknown }> | null;
  labels: Array<{ id: string; label: string }> | null;
}
/** MAIN world only. The editor hooks the gate reads, located exactly as the gate locates them. */
export declare function readFeedbackDraftHooks(stepId?: string, documentRef?: Document): FeedbackDraftHooks | null;
/** MAIN world only. Whether the draft's form labels have committed (the gate's release condition). */
export declare function inspectFeedbackDraftCommit(stepId?: string, documentRef?: Document): FeedbackDraftCommit;
/** MAIN world only. Disabling one lease never disables another active owner. */
export declare function acquireFeedbackDraftGate(owner: string, enabled?: boolean): FeedbackDraftGate;
