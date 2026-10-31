export declare function isEditable(element: unknown): boolean;
export declare function isVisible(element: unknown): boolean;
export declare function normalizeText(element: unknown): string;
export declare function setEditableValue(element: unknown, value: unknown): boolean;
export declare function dispatchClick(element: unknown): void;
export declare function sleep(milliseconds: number): Promise<void>;
export declare function waitFor<T>(getValue: () => T | null, timeoutMs?: number, intervalMs?: number): Promise<T | null>;
export declare function registerDomLifecycle(
  ensureMounted: () => void,
  options?: {
    root?: Node;
  }
): () => void;
export declare function getReactInternalValue(element: unknown, prefix: string): unknown;
export declare function getReactFiber(element: unknown): unknown;
export declare function findBabelEditorFiber(documentRef?: Document): unknown;
export type BabelEditorCommitListener = () => void;
export type BabelEditorCommitUnsubscribe = () => void;
/** MAIN only. Throws if the current native root cannot be safely observed. */
export declare function subscribeBabelEditorCommits(
  listener: BabelEditorCommitListener, documentRef?: Document
): BabelEditorCommitUnsubscribe;
export interface BabelNativeAnnotationMetadata {
  lowConfidenceResolved?: boolean;
  assertedWarnings?: string[];
  assertedWarningInstances?: Record<string, string>;
  [key: string]: unknown;
}
export interface BabelNativeAnnotation {
  id: string;
  type: string;
  content: string | null;
  processedRecordingId: string | null;
  startTimeInSeconds: number | null;
  endTimeInSeconds: number | null;
  reviewActionId?: string;
  intensity?: number | null;
  createdAt?: string;
  updatedAt?: string;
  metadata?: BabelNativeAnnotationMetadata | null;
  [key: string]: unknown;
}
export interface BabelNativeSessionState {
  reviewActionId: string;
  readOnly: boolean;
}
/** MAIN world only; live permissions without reading transcript text or history. */
export declare function readBabelSessionState(documentRef?: Document): BabelNativeSessionState | null;
export interface BabelNativeTurnIdentity extends BabelNativeSessionState {
  annotationId: string;
  processedRecordingId: string | null;
  trackLabel: string;
  startSeconds: number | null;
  endSeconds: number | null;
  isActive: boolean;
  /** Editing ownership is independent of playback/selected active rows. */
  isEditing: boolean;
}
/** MAIN world only; current annotation metadata without Slate text or selection. */
export declare function readBabelTurnIdentity(annotationId: string, documentRef?: Document): BabelNativeTurnIdentity | null;
/** Presentation-only data; never authorizes native edits or input ownership. */
export interface BabelRowIdentityIndexState extends BabelNativeSessionState {
  revision: number;
  identities: Omit<BabelNativeTurnIdentity, 'readOnly' | 'isActive' | 'isEditing'>[];
  activeIds: string[];
  editingId: string | null;
}
export declare function createBabelRowIdentityIndex(documentRef?: Document): {
  reconcile(committed?: boolean): BabelRowIdentityIndexState | null;
  dispose(): void;
};
/** Genuine September input state; operations remain owned by the live native task. */
export interface BabelClassicInput {
  readonly annotation: BabelNativeAnnotation;
  readonly reviewActionId: string;
  readonly handlers: BabelNativeTranscriptBindings['transcript']['handlers'];
  readonly readOnly: boolean;
  readonly element: HTMLElement | null;
  readonly autocomplete: {
    state: { isOpen: boolean; suggestions: { type?: string }[]; highlightedIndex: number };
    setHighlightedIndex(index: number): void;
    selectSuggestion(index: number): void;
    dismiss(): void;
  } | null;
  read(): { text: string; start: number; end: number; direction: 'none' | 'forward' | 'backward'; composing: boolean; editor: unknown };
  flush(): boolean;
  batchNative(callback: () => void): void;
  replace(text: string, options?: { start?: number; end?: number; direction?: string; focus?: boolean }): boolean;
  select(start: number, end?: number, direction?: string, focus?: boolean): boolean;
  page(direction: 'up' | 'down', extend: boolean): boolean;
  rects(start: number, end?: number): DOMRect[];
  offsetAtPoint(x: number, y: number): number | null;
}
export declare function registerBabelClassicInput(row: HTMLElement, input: BabelClassicInput): () => void;
export declare function readBabelClassicInput(annotationId: string, documentRef?: Document): {
  row: HTMLElement; input: BabelClassicInput; annotation: BabelNativeAnnotation; readOnly: boolean;
} | null;
/** Validates every pending native draft before flushing any; false blocks the action. */
export declare function flushBabelClassicInputs(documentRef?: Document): boolean;
export interface BabelNativeTranscriptBindings {
  reviewActionId: string;
  readOnly: boolean;
  annotations: readonly BabelNativeAnnotation[];
  /** Live native Slate or captured Classic input text pending its owned debounce. */
  pendingTextById: Readonly<Record<string, string>>;
  tracks: readonly { id: string; label: string; [key: string]: unknown }[];
  panel: {
    readOnly?: boolean;
    mode?: string;
    lockSegments?: boolean;
    onSave(): unknown;
    onChangeAnnotationContent(id: string, text: string): unknown;
    onChangeAnnotationTrack(id: string, trackId: string): unknown;
    onChangeAnnotationTime(id: string, time: { start?: number; end?: number }): unknown;
    onDeleteAnnotation(id: string): unknown;
    onMergeAnnotations(id: string, direction: 'above' | 'below'): unknown;
    onCreateAnnotation(annotation: {
      id?: string; type?: string; content?: string | null; processedRecordingId: string;
      startTimeInSeconds: number; endTimeInSeconds: number; intensity?: number | null;
    }): unknown;
    [key: string]: unknown;
  };
  transcript: {
    turns: readonly BabelNativeAnnotation[];
    editingId: string | null;
    activeIds: ReadonlySet<string>;
    readOnly: boolean;
    lockSegments: boolean;
    lowConfidence: {
      acknowledgeWord(id: string, position: number): void;
      getAcknowledgedIndices(id: string): number[];
      getLowConfidenceIndices(id: string): number[];
      getUnresolvedAnnotationIds(): string[];
    };
    localEdits: boolean;
    handlers: {
      onActivate(id: string): unknown;
      onDeactivate(id: string): unknown;
      onSelect(annotation: BabelNativeAnnotation): unknown;
      onChangeText(id: string, text: string): unknown;
      onChangeTime(id: string, time: { start?: number; end?: number }): void;
      onChangeSpeaker(id: string, trackId: string): void;
      onDelete(id: string): void;
      onMergeUp(id: string): void;
      onSplit(annotation: BabelNativeAnnotation, cursorOffset: number, sourceText: string): boolean;
      onSeek(annotation: BabelNativeAnnotation): void;
      onPlay(annotation: BabelNativeAnnotation): void;
      onPlayFrom(annotation: BabelNativeAnnotation, seconds: number): void;
      onJumpTo(id: string): void;
      onSegmentsLocked(): void;
      onConfirmWarnings(id: string, reason?: string): void;
      onAnswerPrompt(id: string, prompt: unknown, answer: string): void;
      onKeepWord(id: string, position: number): void;
      [key: string]: unknown;
    };
    [key: string]: unknown;
  };
  controller: {
    editTurn(id: string): unknown;
    leaveTurn(id: string): unknown;
    selectTurn(annotation: BabelNativeAnnotation): unknown;
    seekTurn(annotation: BabelNativeAnnotation): unknown;
    updateText(id: string, text: string): unknown;
    updateTime(id: string, time: { start?: number; end?: number }): unknown;
    updateTrack(id: string, trackId: string): unknown;
    /** Native returns the two new IDs, or null when absent/out of range.
     * sourceText overrides the split/Undo source; omitted uses committed content. */
    split(id: string, seconds: number, texts?: [string, string], sourceText?: string): [string, string] | null;
    remove(id: string): unknown;
    toggleWarningAssertion(id: string, reason?: string): unknown;
    mergeUp(id: string): void;
    acknowledgeWord(id: string, position: number): void;
    answerSignalPrompt(id: string, prompt: unknown, answer: string): void;
    jumpTo(id: string): void;
    notifySegmentsLocked(): void;
    playTurn(annotation: BabelNativeAnnotation): void;
    playFrom(annotation: BabelNativeAnnotation, seconds: number): void;
    [key: string]: unknown;
  } | null;
  history: {
    undoStack: readonly { do(): void; undo(): void }[];
    redoStack: readonly { do(): void; undo(): void }[];
    canUndo: boolean;
    canRedo: boolean;
    undo(): void;
    redo(): void;
    executeAndPush(command: { do(): void; undo(): void }): void;
  } | null;
}
/** MAIN world only; current committed state and native callbacks, never DOM approximations. */
export declare function readBabelTranscriptBindings(documentRef?: Document): BabelNativeTranscriptBindings | null;
/** Lightweight committed annotation access; no pending Slate text or history. */
export declare function readBabelAnnotationBindings(documentRef?: Document): {
  reviewActionId: string;
  annotations: BabelNativeTranscriptBindings['annotations'];
} | null;
export interface BabelNativePlaybackBindings {
  reviewActionId: string;
  recordingTracks: ReadonlyArray<{ id: string; label: string }>;
  /** Live current-root, task, waveform membership and recording-metadata validation. */
  isCurrent(): boolean;
  waves: Array<{
    getCurrentTime(): number;
    getDuration(): number;
    getPlaybackRate(): number;
    isPlaying(): boolean;
    on(event: string, listener: (...args: unknown[]) => void): () => void;
    un(event: string, listener: (...args: unknown[]) => void): void;
    getMediaElement(): Pick<EventTarget, 'addEventListener' | 'removeEventListener'>;
  }>;
  /** Registry-key identity, independent of filtered lane or recording-array order. */
  waveTracks: ReadonlyArray<{ trackId: string; wave: BabelNativePlaybackBindings['waves'][number] }>;
  seekToTime: ((seconds: number) => void) | null;
  togglePlayPause: (() => void) | null;
  setSpeed: ((speed: string) => void) | null;
  zoomValue: number | null;
  setZoom: ((value: number[]) => void) | null;
}
export declare function readBabelPlaybackBindings(documentRef?: Document): BabelNativePlaybackBindings | null;
export declare function readBabelEditorState(documentRef?: Document): {
  reviewActionId: string;
  tracks: Array<{ id: string; label: string; audioUrl: string }>;
} | null;
export declare function readBabelTrackBindings(documentRef?: Document): {
  reviewActionId: string;
  isCurrent(): boolean;
  tracks: Array<{
    id: string; label: string; collapsed: boolean; muted: boolean;
    toggleCollapsed(): void; toggleMuted(): void;
    verticalZoom: number;
    adjustVerticalZoom(value: number): void;
  }>;
  filterValue: string | null;
  setFilter: ((trackId: string) => void) | null;
} | null;
export declare function parseBabelRoute(input?: string | URL): {
  pathname: string;
  searchParams: URLSearchParams;
  reviewActionId: string;
  isTranscriptionRoute: boolean;
};
export declare function createPageBridge(config: {
  commandSource: string;
  eventSource: string;
  injectScriptPath?: string;
  injectScriptDataset?: Record<string, string>;
  postTarget?: string;
}): {
  inject(): void;
  post(type: string, payload?: Record<string, unknown>): void;
  subscribe<T>(type: string, listener: (payload: T) => void): () => void;
};
export { GRADER_PROTOCOL, GRADE_CATEGORIES, GRADE_PREFIXES, validGradeScores, gradingSnapshotKey, type GradeScore } from './review-grading';
export { AUDIO_ENHANCEMENT_PROTOCOL_VERSION, AUDIO_ENHANCEMENT_STATE_ATTRIBUTE, AUDIO_ENHANCEMENT_STATE_EVENT, AUDIO_ENHANCEMENT_ACTIVE_REQUEST, AUDIO_ENHANCEMENT_ACTIVE_RESPONSE, readAudioEnhancementState, isAudioEnhancementProgress, isAudioEnhancementStrength, type AudioEnhancementProgress, type AudioEnhancementCacheStatus, type AudioEnhancementState, type AudioEnhancementTrackMetadata, type AudioEnhancementChunk, type AudioEnhancementResult, type ActiveAudioRequest, type ActiveAudioTrack, type ActiveAudioResponse } from './audio-enhancement';
export { L0_TIMING_STATUS_VERSION, GOLD_DRAFTING_VERSION_ATTRIBUTE, L0_TIMING_STATUS_ATTRIBUTE, L0_TIMING_UPDATE_MESSAGE, L0_TIMING_REPLAY_REQUEST, isL0TimingStatusProgress, isL0TimingStatus, readL0TimingStatus, readGoldDraftingVersion, type L0TimingStatus, type L0TimingStatusProgress, type L0TimingReplayRequest } from './l0-timing-status';
export { acquireFeedbackDraftGate, readFeedbackDraftHooks, inspectFeedbackDraftCommit } from './feedback-draft';
export type { FeedbackDraftGate, FeedbackDraftGateDiagnostics, FeedbackDraftCommit, FeedbackDraftHooks } from './feedback-draft';
export * from './error-diff.mjs';
export * from './error-task-state.mjs';
