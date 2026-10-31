export interface ErrorDiffNormalizedFields {
  humanNormalizedText: string;
  humanNormalizedSpanStart: number;
  humanNormalizedSpanEnd: number;
  machineNormalizedText: string;
  machineNormalizedSpanStart: number;
  machineNormalizedSpanEnd: number;
}

export interface ErrorDiffAudioInterval {
  startSeconds: number;
  endSeconds: number;
}

/** Timestamps relative to the supplied audio clip, not the recording. */
export interface ErrorDiffTimedWord extends ErrorDiffAudioInterval {
  text: string;
}

export interface ErrorDiffTextWindow {
  humanStart: number; humanEnd: number;
  machineStart: number; machineEnd: number;
}

/** Absolute recording timestamps. Segment-only fallback endpoints are capture boundaries, not ASR word boundaries. */
export interface ErrorDiffAlignment {
  diffStartSeconds: number;
  diffEndSeconds: number;
  contextStartSeconds: number;
  contextEndSeconds: number;
  textWindow: ErrorDiffTextWindow;
  /** Describes an enclosing fallback rather than a precisely located gap or diff. */
  boundaryNote?: 'overlapping-asr-words' | 'segment-only';
  asrText: string;
}

/**
 * Returns a new object, cropping only normalized text and rebasing UTF-16 spans.
 * Includes partially selected whitespace-delimited words and optional ellipses.
 * Throws on invalid spans or wordCount. All other fields retain their values.
 */
export function cropErrorDiffContext<T extends ErrorDiffNormalizedFields>(
  diff: T,
  wordCount?: number
): Omit<T, keyof ErrorDiffNormalizedFields> & ErrorDiffNormalizedFields;

/** Crop to the jointly aligned window; preserve and rebase the native highlight. */
export function cropAlignedErrorDiffContext<T extends ErrorDiffNormalizedFields>(
  diff: T,
  alignment: ErrorDiffAlignment
): Omit<T, keyof ErrorDiffNormalizedFields> & ErrorDiffNormalizedFields;

export class ErrorDiffAlignmentMiss extends Error {
  constructor(message: string);
}

export class ErrorDiffClipMiss extends ErrorDiffAlignmentMiss {
  readonly direction: 'before' | 'after';
  readonly anchorStartSeconds: number;
  readonly anchorEndSeconds: number;
  constructor(direction: 'before' | 'after', anchorStartSeconds: number, anchorEndSeconds: number);
}

/** Continue from observed word evidence, inside the segment and at most ten seconds. */
export function nextErrorDiffClip(
  miss: ErrorDiffClipMiss,
  clip: ErrorDiffAudioInterval,
  segment: ErrorDiffAudioInterval
): ErrorDiffAudioInterval;

/**
 * Rough proportional provider crop with approximately four seconds per flank.
 * Averages the nonempty sides' normalized offset ratios; clamps to the segment
 * and caps duration at min(maxSeconds, 10). This is NOT an aligned interval.
 */
export function estimateErrorDiffClip(
  diff: ErrorDiffNormalizedFields,
  segment: ErrorDiffAudioInterval,
  maxSeconds?: number
): ErrorDiffAudioInterval;

/**
 * Coarse fallback using a capture of the entire native segment (at most ten
 * seconds), with valid ASR words from that same capture. The diff interval is
 * the capture, not a localized word span; text is cropped around the highlight
 * and is not claimed to align with the ASR. Sample rounding may omit up to one
 * 8 kHz sample at either edge.
 */
export function segmentErrorDiffContext(
  diff: ErrorDiffNormalizedFields,
  words: readonly ErrorDiffTimedWord[],
  clip: ErrorDiffAudioInterval,
  segment: ErrorDiffAudioInterval
): ErrorDiffAlignment;

/**
 * DP-align normalized lexical words (case/NFC/ё tolerant) against timestamped
 * ASR. Only locally unambiguous matches shared by maximum alignments are evidence.
 * Find the smallest common container, then pad by up to three lexical ASR words
 * per side, clamped to the observed clip and retaining whole provider items.
 * Punctuation/symbols are boundaries; nonspoken tags and standalone marks do not
 * count as spoken words. Whole provider items retain their real time intervals.
 *
 * A uniquely matched spoken target can also locate an insertion opposite a gap,
 * provided the other transcript's matched context does not contradict it.
 * Throws for missing, invalid/out-of-clip, unordered or ambiguous ASR evidence.
 * ErrorDiffClipMiss identifies an evidence-anchored search continuation when the
 * necessary context is outside the sample. Empty gaps need two real boundaries;
 * if their word intervals overlap, the enclosing word intervals are returned.
 * No phonetic/fuzzy matching or final timestamp interpolation is performed.
 */
export function alignErrorDiffContext(
  diff: ErrorDiffNormalizedFields,
  words: readonly ErrorDiffTimedWord[],
  clip: ErrorDiffAudioInterval
): ErrorDiffAlignment;
