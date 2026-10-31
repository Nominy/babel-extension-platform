const SIDES = ['human', 'machine'];

function readSide(diff, side) {
  const text = diff?.[`${side}NormalizedText`];
  const start = diff?.[`${side}NormalizedSpanStart`];
  const end = diff?.[`${side}NormalizedSpanEnd`];
  if (typeof text !== 'string' || !Number.isInteger(start) || !Number.isInteger(end) ||
      start < 0 || end < start || end > text.length) {
    throw new TypeError(`Invalid ${side} normalized diff span`);
  }
  return { side, text, start, end };
}

function validateWordCount(wordCount) {
  if (!Number.isSafeInteger(wordCount) || wordCount < 0) {
    throw new RangeError('wordCount must be a nonnegative safe integer');
  }
}

function validateClip(clip) {
  if (!clip || !Number.isFinite(clip.startSeconds) || !Number.isFinite(clip.endSeconds) ||
      clip.startSeconds < 0 || clip.endSeconds <= clip.startSeconds) {
    throw new RangeError('Audio interval must have finite increasing nonnegative times');
  }
}

function spanWords(words, start, end) {
  // At a boundary, a zero-width edit belongs to neither neighboring word.
  let first = words.findIndex(word => word.end > start);
  if (first < 0) first = words.length;
  let last = first;
  while (last < words.length && words[last].start < end) last++;
  if (start === end && first < words.length && words[first].start < start) last = first + 1;
  return { first, last };
}

function contextWindow({ text, start, end }, wordCount) {
  const words = Array.from(text.matchAll(/\S+/gu), match =>
    ({ start: match.index, end: match.index + match[0].length }));
  const { first, last } = spanWords(words, start, end);
  const from = Math.max(0, first - wordCount);
  const to = Math.min(words.length, last + wordCount);
  return {
    left: from === 0 ? 0 : Math.min(start, words[from]?.start ?? start),
    right: to === words.length ? text.length : Math.max(end, words[to - 1]?.end ?? end)
  };
}

/** Crop only normalized presentation fields; native raw fields and metadata stay untouched. */
export function cropErrorDiffContext(diff, wordCount = 10) {
  validateWordCount(wordCount);
  const result = { ...diff };
  for (const side of SIDES) {
    const { text, start, end } = readSide(diff, side);
    const { left, right } = contextWindow({ text, start, end }, wordCount);
    const prefix = left > 0 ? '… ' : '';
    const suffix = right < text.length ? ' …' : '';
    result[`${side}NormalizedText`] = prefix + text.slice(left, right) + suffix;
    result[`${side}NormalizedSpanStart`] = prefix.length + start - left;
    result[`${side}NormalizedSpanEnd`] = prefix.length + end - left;
  }
  return result;
}

/** Apply the jointly aligned text window without changing the native highlight. */
export function cropAlignedErrorDiffContext(diff, alignment) {
  const result = { ...diff }, window = alignment?.textWindow;
  for (const side of SIDES) {
    const { text, start, end } = readSide(diff, side);
    const left = window?.[`${side}Start`], right = window?.[`${side}End`];
    if (!Number.isInteger(left) || !Number.isInteger(right) || left < 0 ||
        left > start || right < end || right > text.length) {
      throw new Error('Invalid aligned text window: it must contain the original highlight');
    }
    const prefix = left > 0 ? '… ' : '', suffix = right < text.length ? ' …' : '';
    result[`${side}NormalizedText`] = prefix + text.slice(left, right) + suffix;
    result[`${side}NormalizedSpanStart`] = prefix.length + start - left;
    result[`${side}NormalizedSpanEnd`] = prefix.length + end - left;
  }
  return result;
}

/** Proportional timing is ONLY a rough provider crop, never a final alignment. */
export function estimateErrorDiffClip(diff, segment, maxSeconds = 10) {
  validateClip(segment);
  if (!Number.isFinite(maxSeconds) || maxSeconds <= 0) {
    throw new RangeError('maxSeconds must be positive and finite');
  }
  const sides = SIDES.map(side => readSide(diff, side)).filter(side => side.text.length > 0);
  if (!sides.length) throw new Error('Cannot estimate an empty diff');
  const duration = segment.endSeconds - segment.startSeconds;
  const startRatio = sides.reduce((sum, side) => sum + side.start / side.text.length, 0) / sides.length;
  const endRatio = sides.reduce((sum, side) => sum + side.end / side.text.length, 0) / sides.length;
  const estimatedStart = segment.startSeconds + duration * startRatio;
  const estimatedEnd = segment.startSeconds + duration * endRatio;
  const width = Math.min(10, maxSeconds, estimatedEnd - estimatedStart + 8);
  const center = (estimatedStart + estimatedEnd) / 2;
  return {
    startSeconds: Math.max(segment.startSeconds, center - width / 2),
    endSeconds: Math.min(segment.endSeconds, center + width / 2)
  };
}

function lexicalWords(text) {
  // Matching uses only letters/numbers and their attached combining marks.
  // Punctuation is a boundary, not speech; keep provider timing and display text.
  const words = [];
  const pattern = /<[^>]*>|\{[^}]*\}|\[[^\]]*\]|[\p{L}\p{N}][\p{L}\p{N}\p{M}]*/gu;
  for (const match of text.matchAll(pattern)) {
    if ('<{['.includes(match[0][0])) continue;
    words.push({ value: match[0].normalize('NFC').toLowerCase().replace(/ё/g, 'е'),
      start: match.index, end: match.index + match[0].length });
  }
  return words;
}

function prepareWords(words, duration) {
  if (!Array.isArray(words) || words.length === 0) throw new Error('Alignment requires actual ASR words');
  const result = [];
  let previousStart = -Infinity;
  for (let sourceIndex = 0; sourceIndex < words.length; sourceIndex++) {
    const word = words[sourceIndex];
    if (!word || typeof word.text !== 'string' || !Number.isFinite(word.startSeconds) ||
        !Number.isFinite(word.endSeconds) || word.startSeconds < 0 ||
        word.endSeconds <= word.startSeconds || word.endSeconds > duration ||
        word.startSeconds < previousStart) {
      throw new Error('Invalid ASR word timestamps: expected ordered, positive intervals inside the clip');
    }
    previousStart = word.startSeconds;
    // A provider item containing several lexical words retains its WHOLE real
    // interval for each word. Never manufacture internal word timestamps.
    for (const token of lexicalWords(word.text)) result.push({ ...token, sourceIndex,
      startSeconds: word.startSeconds, endSeconds: word.endSeconds });
  }
  if (!result.length) throw new Error('Alignment requires lexical ASR words');
  return result;
}

/**
 * A deliberately coarse fallback for a capture of the entire native segment.
 * This identifies no word timing and makes no claim that the cropped text
 * matches the ASR. Audio sample rounding may trim at most one 8 kHz sample.
 */
export function segmentErrorDiffContext(diff, words, clip, segment) {
  validateClip(clip); validateClip(segment);
  const sampleTolerance = 1 / 8000 + 1e-9;
  if (segment.endSeconds - segment.startSeconds > 10 ||
      clip.endSeconds - clip.startSeconds > 10 ||
      clip.startSeconds > segment.startSeconds + sampleTolerance ||
      clip.endSeconds < segment.endSeconds - sampleTolerance ||
      clip.startSeconds < segment.startSeconds - sampleTolerance ||
      clip.endSeconds > segment.endSeconds + sampleTolerance) {
    throw new Error('Segment fallback requires a full bounded native segment capture');
  }
  prepareWords(words, clip.endSeconds - clip.startSeconds);
  const asrText = words.map(word => word.text).join(' ');
  if (!asrText.trim() || asrText.length > 16_000) throw new Error('Invalid segment ASR text');
  const textWindow = {};
  for (const name of SIDES) {
    const side = readSide(diff, name);
    const { left, right } = contextWindow(side, 10);
    textWindow[`${name}Start`] = left;
    textWindow[`${name}End`] = right;
  }
  return { diffStartSeconds: clip.startSeconds, diffEndSeconds: clip.endSeconds,
    contextStartSeconds: clip.startSeconds, contextEndSeconds: clip.endSeconds,
    textWindow, asrText, boundaryNote: 'segment-only' };
}

/**
 * Only matches shared by EVERY maximum monotonic exact-word alignment are
 * evidence. Prefix/suffix LCS tables follow the native L0 cut-boundary reader;
 * unlike playback interpolation, this path never synthesizes a word clock.
 */
function stableWordMatches(tokens, timed, blocked) {
  const n = tokens.length, m = timed.length, stride = m + 1;
  const cells = (n + 1) * stride;
  if (cells > 4_000_000) throw new Error('Alignment exceeds the bounded word-matching capacity');
  const before = new Uint32Array(cells), after = new Uint32Array(cells);
  for (let i = 0; i < n; i++) for (let j = 0; j < m; j++) {
    before[(i + 1) * stride + j + 1] = !blocked?.[j] && tokens[i].value === timed[j].value
      ? before[i * stride + j] + 1
      : Math.max(before[i * stride + j + 1], before[(i + 1) * stride + j]);
  }
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
    after[i * stride + j] = !blocked?.[j] && tokens[i].value === timed[j].value
      ? after[(i + 1) * stride + j + 1] + 1
      : Math.max(after[(i + 1) * stride + j], after[i * stride + j + 1]);
  }
  const best = before[n * stride + m], map = new Int32Array(m).fill(-1);
  let count = 0;
  for (let j = 0; j < m; j++) {
    if (blocked?.[j]) continue;
    let match = -1, uncertain = false;
    for (let i = 0; i <= n; i++) {
      if (before[i * stride + j] + after[i * stride + j + 1] === best) {
        uncertain = true; break;
      }
      if (i < n && tokens[i].value === timed[j].value &&
          before[i * stride + j] + 1 + after[(i + 1) * stride + j + 1] === best) {
        if (match !== -1) { uncertain = true; break; }
        match = i;
      }
    }
    if (!uncertain && match !== -1) { map[j] = match; count++; }
  }
  return { map, count, best };
}

export class ErrorDiffAlignmentMiss extends Error {
  constructor(message) {
    super(message);
    this.name = 'ErrorDiffAlignmentMiss';
  }
}

export class ErrorDiffClipMiss extends ErrorDiffAlignmentMiss {
  constructor(direction, anchorStartSeconds, anchorEndSeconds) {
    super(`Unable to align diff: ASR evidence needs ${direction === 'after' ? 'later' : 'earlier'} context`);
    this.name = 'ErrorDiffClipMiss';
    this.direction = direction;
    this.anchorStartSeconds = anchorStartSeconds;
    this.anchorEndSeconds = anchorEndSeconds;
  }
}

/** A bounded search continuation from observed words, never a final alignment. */
export function nextErrorDiffClip(miss, clip, segment) {
  validateClip(clip); validateClip(segment);
  if (!(miss instanceof ErrorDiffClipMiss) || !['before', 'after'].includes(miss.direction) ||
      !Number.isFinite(miss.anchorStartSeconds) || !Number.isFinite(miss.anchorEndSeconds) ||
      miss.anchorStartSeconds < clip.startSeconds || miss.anchorEndSeconds > clip.endSeconds ||
      miss.anchorEndSeconds <= miss.anchorStartSeconds) throw new Error('Invalid observed continuation anchor');
  const next = miss.direction === 'after'
    ? { startSeconds: Math.max(segment.startSeconds, miss.anchorStartSeconds),
      endSeconds: Math.min(segment.endSeconds, miss.anchorStartSeconds + 10) }
    : { startSeconds: Math.max(segment.startSeconds, miss.anchorEndSeconds - 10),
      endSeconds: Math.min(segment.endSeconds, miss.anchorEndSeconds) };
  if (next.endSeconds <= next.startSeconds ||
      (miss.direction === 'after' ? next.endSeconds <= clip.endSeconds + 0.001 : next.startSeconds >= clip.startSeconds - 0.001)) {
    throw new Error('Unable to extend the ASR window within the native segment');
  }
  return next;
}

function fullTargetMatch(side) {
  if (side.first === side.last) return null;
  const reverse = new Int32Array(side.tokens.length).fill(-1);
  for (let j = 0; j < side.matches.map.length; j++) {
    if (side.matches.map[j] >= 0) reverse[side.matches.map[j]] = j;
  }
  for (let i = side.first; i < side.last; i++) if (reverse[i] < 0) return null;
  return { from: reverse[side.first], to: reverse[side.last - 1] + 1 };
}

// A spoken insertion may have no lexical target on the other side. Its
// independently matched context must not place the insertion elsewhere.
function targetAgreesWithGap(target, side) {
  for (let j = 0; j < side.matches.map.length; j++) {
    const index = side.matches.map[j];
    if (index < 0) continue;
    if ((index < side.first && j >= target.from) ||
        (index >= side.last && j < target.to)) return false;
  }
  return true;
}

function canShareContext(human, machine, direction) {
  const from = direction === 'after' ? machine.last : 0;
  const to = direction === 'after' ? machine.tokens.length : machine.first;
  const values = new Set();
  for (let i = from; i < to; i++) values.add(machine.tokens[i].value);
  const humanFrom = direction === 'after' ? human.last : 0;
  const humanTo = direction === 'after' ? human.tokens.length : human.first;
  for (let i = humanFrom; i < humanTo; i++) if (values.has(human.tokens[i].value)) return true;
  return false;
}
function sharedAnchors(sides, count) {
  const [human, machine] = sides, common = [];
  let left = -1, right = -1;
  for (let j = 0; j < count; j++) {
    if (human.matches.map[j] < 0 || machine.matches.map[j] < 0) continue;
    common.push(j);
    if (sides.every(side => side.matches.map[j] <= side.first - (side.first === side.last ? 1 : 0))) left = j;
    if (right < 0 && sides.every(side => side.matches.map[j] >= side.last - (side.first === side.last ? 0 : 1))) right = j;
  }
  return { common, left, right };
}


/** Find the smallest jointly anchored window around the original paired spans. */
export function alignErrorDiffContext(diff, words, clip) {
  validateClip(clip);
  const timed = prepareWords(words, clip.endSeconds - clip.startSeconds);
  const sides = SIDES.map(name => {
    const side = readSide(diff, name), tokens = lexicalWords(side.text);
    return { ...side, tokens, ...spanWords(tokens, side.start, side.end), matches: stableWordMatches(tokens, timed) };
  });
  const [human, machine] = sides;
  let { common, left, right } = sharedAnchors(sides, timed.length);
  if (left < 0 || right < left) {
    // A recognized selected word has no counterpart in an explicit empty span.
    // Do not let it steal an equally good match to a later repeated context word.
    // Already-unambiguous outside matches are never overridden.
    for (let sideIndex = 0; sideIndex < sides.length; sideIndex++) {
      const side = sides[sideIndex], other = sides[1 - sideIndex];
      if (side.first !== side.last || other.first === other.last) continue;
      const blocked = new Uint8Array(timed.length);
      let changed = false;
      for (let j = 0; j < timed.length; j++) {
        const index = other.matches.map[j];
        if (side.matches.map[j] < 0 && index >= other.first && index < other.last) { blocked[j] = 1; changed = true; }
      }
      if (changed) side.matches = stableWordMatches(side.tokens, timed, blocked);
    }
    ({ common, left, right } = sharedAnchors(sides, timed.length));
  }
  let from, to, contextFrom, contextTo;
  if (left >= 0 && right >= left) {
    const inHighlight = j => sides.some(side => side.matches.map[j] >= side.first && side.matches.map[j] < side.last);
    from = left + (inHighlight(left) ? 0 : 1);
    to = right + (inHighlight(right) ? 1 : 0);
    contextFrom = left; contextTo = right + 1;
  } else {
    // A complete, uniquely mapped spoken target can be timed at a source or
    // crop boundary, including an insertion opposite an explicit empty span.
    const targets = sides.map(fullTargetMatch).filter(Boolean);
    if (targets.length && sides.some(side => side.first === side.last &&
        !targetAgreesWithGap(targets[0], side))) {
      throw new ErrorDiffAlignmentMiss('Ambiguous diff alignment: spoken target conflicts with the other transcript');
    }
    if (targets.length && targets.some(target => target.from !== targets[0].from || target.to !== targets[0].to)) {
      throw new ErrorDiffAlignmentMiss('Ambiguous diff alignment: transcript variants identify different spoken intervals');
    }
    if (targets.length) {
      ({ from, to } = targets[0]);
      contextFrom = left >= 0 ? Math.min(left, from) : from;
      contextTo = right >= 0 ? Math.max(right + 1, to) : to;
    } else {
      const supported = common.length >= 2 && sides.some(side => side.matches.count * 2 >= timed.length);
      if (supported) {
        const before = common.filter(j => sides.every(side => side.matches.map[j] < side.first));
        const after = common.filter(j => sides.every(side => side.matches.map[j] >= side.last));
        if (before.length === common.length && canShareContext(human, machine, 'after')) {
          throw new ErrorDiffClipMiss('after', clip.startSeconds + timed[before.at(-2)].startSeconds,
            clip.startSeconds + timed[before.at(-1)].endSeconds);
        }
        if (after.length === common.length && canShareContext(human, machine, 'before')) {
          throw new ErrorDiffClipMiss('before', clip.startSeconds + timed[after[0]].startSeconds,
            clip.startSeconds + timed[after[1]].endSeconds);
        }
      }
      if (sides.some(side => side.matches.best > side.matches.count)) {
        throw new ErrorDiffAlignmentMiss('Ambiguous diff alignment: maximum word alignments disagree');
      }
      throw new ErrorDiffAlignmentMiss('Unable to align diff: no trustworthy enclosing word window');
    }
  }
  const sharedItem = from === to && from > 0 && to < timed.length &&
    timed[from - 1].sourceIndex === timed[to].sourceIndex;
  let start, end, boundaryNote;
  if (from < to) {
    start = timed[from].startSeconds; end = timed[from].endSeconds;
    for (let j = from + 1; j < to; j++) end = Math.max(end, timed[j].endSeconds);
  } else if (sharedItem) {
    start = timed[to].startSeconds; end = timed[to].endSeconds;
  } else {
    if (from === 0 || to === timed.length) throw new ErrorDiffAlignmentMiss('Unable to align a gap without two real word boundaries');
    start = timed[from - 1].endSeconds; end = timed[to].startSeconds;
    if (end < start) {
      // Overlapping provider timings cannot define a gap. Return the enclosing
      // actual word intervals instead of inventing a precise boundary.
      start = timed[from - 1].startSeconds;
      end = Math.max(timed[from - 1].endSeconds, timed[to].endSeconds);
      boundaryNote = 'overlapping-asr-words';
    }
  }
  // Provider items may contain multiple lexical words. Keep the whole real item
  // in BOTH audio and text, rather than inventing an internal subword timestamp.
  while (contextFrom > 0 && timed[contextFrom - 1].sourceIndex === timed[contextFrom].sourceIndex) contextFrom--;
  while (contextTo < timed.length && timed[contextTo].sourceIndex === timed[contextTo - 1].sourceIndex) contextTo++;
  // Add comfort context around the resolved container, not around a guessed
  // timestamp. Clamp to existing ASR evidence; padding never requests more audio.
  contextFrom = Math.max(0, contextFrom - 3);
  contextTo = Math.min(timed.length, contextTo + 3);
  while (contextFrom > 0 && timed[contextFrom - 1].sourceIndex === timed[contextFrom].sourceIndex) contextFrom--;
  while (contextTo < timed.length && timed[contextTo].sourceIndex === timed[contextTo - 1].sourceIndex) contextTo++;
  let contextStart = start, contextEnd = end;
  const textWindow = {};
  for (const side of sides) {
    let first = side.first, last = side.last;
    for (let j = contextFrom; j < contextTo; j++) {
      const index = side.matches.map[j];
      if (index >= 0) { first = Math.min(first, index); last = Math.max(last, index + 1); }
    }
    textWindow[`${side.side}Start`] = Math.min(side.start, side.tokens[first]?.start ?? side.start);
    textWindow[`${side.side}End`] = Math.max(side.end, side.tokens[last - 1]?.end ?? side.end);
  }
  for (let j = contextFrom; j < contextTo; j++) {
    contextStart = Math.min(contextStart, timed[j].startSeconds);
    contextEnd = Math.max(contextEnd, timed[j].endSeconds);
  }
  const asrParts = [];
  for (let i = timed[contextFrom].sourceIndex; i <= timed[contextTo - 1].sourceIndex; i++) asrParts.push(words[i].text);
  return {
    diffStartSeconds: clip.startSeconds + start, diffEndSeconds: clip.startSeconds + end,
    contextStartSeconds: clip.startSeconds + contextStart, contextEndSeconds: clip.startSeconds + contextEnd,
    textWindow, asrText: asrParts.join(' '), ...(boundaryNote ? { boundaryNote } : {})
  };
}
