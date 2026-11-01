import test from 'node:test';
import assert from 'node:assert/strict';
import { cropErrorDiffContext, cropAlignedErrorDiffContext, estimateErrorDiffClip, alignErrorDiffContext, segmentErrorDiffContext, ErrorDiffAlignmentMiss, ErrorDiffClipMiss, nextErrorDiffClip } from '../src/error-diff.mjs';
import { validErrorDiffAlignment } from '../src/error-task-state.mjs';

function makeDiff(human, humanSpan, machine = human, machineSpan = humanSpan) {
  const span = (text, value) => Array.isArray(value) ? value : [text.indexOf(value), text.indexOf(value) + value.length];
  const [humanStart, humanEnd] = span(human, humanSpan);
  const [machineStart, machineEnd] = span(machine, machineSpan);
  return {
    id: 'native-diff', humanNormalizedText: human,
    humanNormalizedSpanStart: humanStart, humanNormalizedSpanEnd: humanEnd,
    machineNormalizedText: machine,
    machineNormalizedSpanStart: machineStart, machineNormalizedSpanEnd: machineEnd,
    humanRawText: 'original raw human', humanRawSpanStart: 2, humanRawSpanEnd: 4,
    machineRawText: 'original raw machine', machineRawSpanStart: 3, machineRawSpanEnd: 5,
    priorLabels: Object.freeze(['manual'])
  };
}

const clip = Object.freeze({ startSeconds: 100, endSeconds: 110 });
const words = text => text.split(' ').map((text, index) =>
  Object.freeze({ text, startSeconds: index, endSeconds: index + 0.5 }));
const selected = (diff, side = 'human') => diff[`${side}NormalizedText`].slice(
  diff[`${side}NormalizedSpanStart`], diff[`${side}NormalizedSpanEnd`]);
const timing = ({ diffStartSeconds, diffEndSeconds, contextStartSeconds, contextEndSeconds }) =>
  ({ diffStartSeconds, diffEndSeconds, contextStartSeconds, contextEndSeconds });

test('crop defaults to ten whitespace words per flank, preserving raw fields and frozen input', () => {
  const tokens = Array.from({ length: 30 }, (_, index) => `w${index}`);
  const source = Object.freeze(makeDiff(tokens.join(' '), 'w15'));
  const result = cropErrorDiffContext(source);
  assert.notEqual(result, source);
  assert.equal(result.humanNormalizedText, `… ${tokens.slice(5, 26).join(' ')} …`);
  assert.equal(selected(result), 'w15');
  for (const key of Object.keys(source).filter(key => !key.includes('Normalized'))) {
    assert.equal(result[key], source[key]);
  }
  assert.equal(source.humanNormalizedText, tokens.join(' '));
});

test('crop includes whole partially overlapped words and rebases UTF-16 spans with ellipses', () => {
  const text = 'zero 😀ёжик two three four';
  const start = text.indexOf('ёжик') + 1;
  const result = cropErrorDiffContext(makeDiff(text, [start, text.indexOf('three') + 2]), 0);
  assert.equal(result.humanNormalizedText, '… 😀ёжик two three …');
  assert.equal(selected(result), text.slice(start, text.indexOf('three') + 2));
  assert.equal(result.humanNormalizedSpanStart, 5);
});

test('crop independently handles insertion, deletion, interior zero-width and boundary gaps', () => {
  const result = cropErrorDiffContext(makeDiff('a b extra c d', 'extra', 'a b c d', [4, 4]), 1);
  assert.equal(result.humanNormalizedText, '… b extra c …');
  assert.equal(result.machineNormalizedText, '… b c …');
  assert.equal(selected(result, 'machine'), '');
  assert.equal(result.machineNormalizedSpanStart, 4);
  const interior = cropErrorDiffContext(makeDiff('before word after', [9, 9]), 0);
  assert.equal(interior.humanNormalizedText, '… word …');
  assert.equal(interior.humanNormalizedSpanStart, 4);
  for (const at of [0, 7]) {
    const boundary = cropErrorDiffContext(makeDiff('one two', [at, at]), 1);
    assert.equal(selected(boundary), '');
  }
});

test('crop retains source whitespace when no words are omitted and supports empty sides', () => {
  const text = ' \tёж\n word  ';
  assert.equal(cropErrorDiffContext(makeDiff(text, 'ёж')).humanNormalizedText, text);
  assert.equal(cropErrorDiffContext(makeDiff('', [0, 0])).humanNormalizedText, '');
  const gap = cropErrorDiffContext(makeDiff('a   b', [2, 3]), 0);
  assert.equal(selected(gap), ' ');
});

test('invalid spans and context counts fail explicitly', () => {
  for (const span of [[-1, 1], [2, 1], [0, 4], [0.5, 1], [0, NaN]]) {
    assert.throws(() => cropErrorDiffContext(makeDiff('abc', span)), /normalized diff span/);
  }
  for (const count of [-1, 0.5, NaN, Infinity]) {
    assert.throws(() => cropErrorDiffContext(makeDiff('abc', 'abc'), count), /wordCount/);
  }
});

test('rough clip uses proportional offsets with four-second margins, not word timings', () => {
  assert.deepEqual(estimateErrorDiffClip(makeDiff('0123456789', [4, 6]), { startSeconds: 20, endSeconds: 40 }),
    { startSeconds: 25, endSeconds: 35 });
  assert.deepEqual(estimateErrorDiffClip(makeDiff('0123456789', [5, 5]), { startSeconds: 20, endSeconds: 40 }),
    { startSeconds: 26, endSeconds: 34 });
  assert.deepEqual(estimateErrorDiffClip(makeDiff('0123456789', [0, 0]), { startSeconds: 20, endSeconds: 40 }),
    { startSeconds: 20, endSeconds: 24 });
  assert.deepEqual(estimateErrorDiffClip(makeDiff('0123456789', [10, 10]), { startSeconds: 20, endSeconds: 40 }),
    { startSeconds: 36, endSeconds: 40 });
});

test('rough clip clamps short segments and requested caps, and tolerates one empty side', () => {
  const diff = makeDiff('word', 'word', '', [0, 0]);
  assert.deepEqual(estimateErrorDiffClip(diff, { startSeconds: 7, endSeconds: 9 }), { startSeconds: 7, endSeconds: 9 });
  assert.deepEqual(estimateErrorDiffClip(diff, clip, 2), { startSeconds: 104, endSeconds: 106 });
  assert.deepEqual(estimateErrorDiffClip(diff, clip, 30), clip);
  assert.throws(() => estimateErrorDiffClip(makeDiff('', [0, 0]), clip), /empty diff/);
  for (const cap of [0, -1, Infinity]) assert.throws(() => estimateErrorDiffClip(diff, clip, cap), /maxSeconds/);
  assert.throws(() => estimateErrorDiffClip(diff, { startSeconds: 2, endSeconds: 1 }), /Audio interval/);
});

test('alignment normalizes punctuation, case, composed/decomposed ё without altering source', () => {
  const diff = Object.freeze(makeDiff('Он сказал: «ЁЖ», потом ушёл.', 'ЁЖ'));
  const timed = Object.freeze(words('ОН сказал е\u0308ж потом УШЕЛ'));
  const result = alignErrorDiffContext(diff, timed, clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 102, diffEndSeconds: 102.5, contextStartSeconds: 100, contextEndSeconds: 104.5
  });
  assert.equal(selected(cropAlignedErrorDiffContext(diff, result)), 'ЁЖ');
  assert.equal(diff.humanNormalizedText, 'Он сказал: «ЁЖ», потом ушёл.');
  assert.equal(timed[2].text, 'е\u0308ж');
});

test('matching ignores punctuation and symbols without changing the displayed transcript', () => {
  const text = '[шум] «Тест_номер/42», — + €!';
  const diff = Object.freeze(makeDiff(text, 'Тест_номер/42'));
  assert.deepEqual(timing(alignErrorDiffContext(diff, words('тест номер 42'), clip)), {
    diffStartSeconds: 100, diffEndSeconds: 102.5, contextStartSeconds: 100, contextEndSeconds: 102.5
  });
  assert.equal(diff.humanNormalizedText, text);
  assert.equal(selected(diff), 'Тест_номер/42');
});

test('punctuation-only and unattached-mark provider items do not become context words', () => {
  const result = alignErrorDiffContext(makeDiff('тест', 'тест'), [
    { text: '_', startSeconds: 0, endSeconds: 0.1 },
    { text: String.fromCodePoint(0x301), startSeconds: 0.2, endSeconds: 0.3 },
    { text: 'тест', startSeconds: 0.5, endSeconds: 1 },
    { text: '?!', startSeconds: 1.2, endSeconds: 1.3 }
  ], clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 100.5, diffEndSeconds: 101, contextStartSeconds: 100.5, contextEndSeconds: 101
  });
  assert.equal(result.asrText, 'тест');
});

test('a spoken machine replacement is enclosed by the closest shared anchors', () => {
  const diff = makeDiff('we saw a red car today', 'a red car', 'we saw two blue vans today', 'two blue vans');
  const result = alignErrorDiffContext(diff, words('we saw two blue vans today'), clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 102, diffEndSeconds: 104.5, contextStartSeconds: 100, contextEndSeconds: 105.5
  });
  const cropped = cropAlignedErrorDiffContext(diff, result);
  assert.equal(cropped.humanNormalizedText, 'we saw a red car today');
  assert.equal(cropped.machineNormalizedText, 'we saw two blue vans today');
});

test('spoken restarts retain a whole hyphenated ASR item and the nearest shared context', () => {
  const diff = makeDiff('это общий тест тест пример он подходит', 'тест тест',
    'это общий теста теста пример он подходит', 'теста теста');
  const timed = [
    { text: 'Это', startSeconds: 0, endSeconds: 0.2 },
    { text: 'общий', startSeconds: 0.3, endSeconds: 0.6 },
    { text: 'тест-', startSeconds: 0.8, endSeconds: 1.1 },
    { text: 'тест-пример,', startSeconds: 1.2, endSeconds: 1.8 },
    { text: 'он', startSeconds: 1.9, endSeconds: 2.1 },
    { text: 'подходит.', startSeconds: 2.2, endSeconds: 2.6 }
  ];
  const result = alignErrorDiffContext(diff, timed, clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 100.8, diffEndSeconds: 101.8, contextStartSeconds: 100, contextEndSeconds: 102.6
  });
  assert.equal(result.asrText, 'Это общий тест- тест-пример, он подходит.');
  assert.equal(cropAlignedErrorDiffContext(diff, result).humanNormalizedText, 'это общий тест тест пример он подходит');
});

test('hyphenated and separated compounds retain the actual unsplit provider interval', () => {
  for (const text of ['это тест пример дальше', 'это тест-пример дальше', 'это тест‑пример дальше']) {
    const diff = makeDiff(text, 'тест');
    const result = alignErrorDiffContext(diff, [
      { text: 'это', startSeconds: 0, endSeconds: 0.2 },
      { text: 'тест-пример', startSeconds: 0.5, endSeconds: 2 },
      { text: 'дальше', startSeconds: 2.3, endSeconds: 2.6 }
    ], clip);
    assert.equal(result.diffStartSeconds, 100.5);
    assert.equal(result.diffEndSeconds, 102, 'no fabricated subword endpoint');
    assert.equal(result.asrText, 'это тест-пример дальше');
    assert.equal(selected(cropAlignedErrorDiffContext(diff, result)), 'тест');
  }
});

test('a hyphen gap within one ASR item retains that word instead of a negative gap', () => {
  assert.deepEqual(timing(alignErrorDiffContext(makeDiff('по-новому', '-'),
    [{ text: 'по-новому', startSeconds: 1, endSeconds: 3 }], clip)), {
    diffStartSeconds: 101, diffEndSeconds: 103, contextStartSeconds: 101, contextEndSeconds: 103
  });
});

test('global monotonic context disambiguates repeated words without proportional timing', () => {
  const text = 'red cat then blue cat left';
  const diff = makeDiff(text, [text.lastIndexOf('cat'), text.lastIndexOf('cat') + 3]);
  assert.deepEqual(timing(alignErrorDiffContext(diff, words(text), clip)), {
    diffStartSeconds: 104, diffEndSeconds: 104.5, contextStartSeconds: 101, contextEndSeconds: 105.5
  });
  assert.throws(() => alignErrorDiffContext(makeDiff('cat then cat', [9, 12]), words('cat'), clip), /Ambiguous/);
});

test('equally supported repeated provider locations are rejected rather than picking the first', () => {
  assert.throws(() => alignErrorDiffContext(makeDiff('red cat left', 'cat'),
    words('red cat left red cat left'), clip), /Ambiguous/);
  assert.throws(() => alignErrorDiffContext(makeDiff('cat', 'cat', 'dog', 'dog'), words('cat dog'), clip), /Ambiguous/);
});

test('unique shared anchors enclose a different ASR phrase using only real intervals', () => {
  const diff = makeDiff('we saw red cars go home', 'red cars', 'we saw blue vans go home', 'blue vans');
  assert.deepEqual(timing(alignErrorDiffContext(diff, words('we saw green buses go home'), clip)), {
    diffStartSeconds: 102, diffEndSeconds: 103.5, contextStartSeconds: 100, contextEndSeconds: 105.5
  });
});

test('DP tolerates independent omissions and ASR insertions without requiring contiguous flanks', () => {
  const diff = makeDiff('we really saw red cars go straight home', 'red cars',
    'we really saw blue vans go straight home', 'blue vans');
  const result = alignErrorDiffContext(diff, words('we saw red um cars go home'), clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 102, diffEndSeconds: 104.5, contextStartSeconds: 100, contextEndSeconds: 106.5
  });
  assert.equal(result.asrText, 'we saw red um cars go home');
  assert.equal(cropAlignedErrorDiffContext(diff, result).humanNormalizedText, 'we really saw red cars go straight home');
});

test('deletions and insertions keep their precise difference inside the shared padded window', () => {
  const h = 'начало не буду меняться и подстраиваться и у нас с ней было потом';
  const m = 'не буду меняться подстраиваться и у нас было потом';
  const at = m.indexOf('подстраиваться');
  const diff = makeDiff(h, [h.indexOf(' и подстраиваться') + 1, h.indexOf(' и подстраиваться') + 2], m, [at, at]);
  const result = alignErrorDiffContext(diff, words('буду меняться подстраиваться и у нас было'), clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 101.5, diffEndSeconds: 102, contextStartSeconds: 100, contextEndSeconds: 105.5
  });
  const cropped = cropAlignedErrorDiffContext(diff, result);
  assert.equal(cropped.humanNormalizedText, '… буду меняться и подстраиваться и у нас …');
  assert.equal(cropped.machineNormalizedText, '… буду меняться подстраиваться и у нас …');
  assert.equal(selected(cropped), 'и');
  assert.equal(selected(cropped, 'machine'), '');
  assert.equal(result.asrText, 'буду меняться подстраиваться и у нас');
  assert.equal(cropped.humanRawText, diff.humanRawText);
  const spoken = alignErrorDiffContext(diff, words('буду меняться и подстраиваться'), clip);
  assert.equal(spoken.diffStartSeconds, 102);
  assert.equal(spoken.diffEndSeconds, 102.5);
  const reversed = makeDiff(m, [at, at], h, [diff.humanNormalizedSpanStart, diff.humanNormalizedSpanEnd]);
  assert.equal(alignErrorDiffContext(reversed, words('буду меняться и подстраиваться'), clip).diffStartSeconds, 102);
});

test('padding adds exactly three available words outside the resolved common container', () => {
  const h = 'w0 w1 w2 w3 left old right w7 w8 w9 w10';
  const m = h.replace('old', 'new');
  const diff = Object.freeze(makeDiff(h, 'old', m, 'new'));
  const timed = h.split(' ').map((text, index) => ({ text, startSeconds: index / 4, endSeconds: index / 4 + 0.2 }));
  const result = alignErrorDiffContext(diff, timed, clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 101.25, diffEndSeconds: 101.45, contextStartSeconds: 100.25, contextEndSeconds: 102.45
  });
  const cropped = cropAlignedErrorDiffContext(diff, result);
  assert.equal(cropped.humanNormalizedText, '… w1 w2 w3 left old right w7 w8 w9 …');
  assert.equal(cropped.machineNormalizedText, '… w1 w2 w3 left new right w7 w8 w9 …');
  assert.equal(selected(cropped), 'old');
  assert.equal(selected(cropped, 'machine'), 'new');
  assert.equal(result.asrText, 'w1 w2 w3 left old right w7 w8 w9');
});

test('a padding edge inside a multiword provider item retains its whole real interval', () => {
  const diff = makeDiff('aa bb cc dd ee ff target gg hh ii jj', 'target');
  const result = alignErrorDiffContext(diff, [
    { text: 'aa bb cc dd', startSeconds: 0.2, endSeconds: 1 },
    { text: 'ee', startSeconds: 1.1, endSeconds: 1.25 },
    { text: 'ff', startSeconds: 1.3, endSeconds: 1.45 },
    { text: 'target', startSeconds: 1.5, endSeconds: 1.7 },
    { text: 'gg', startSeconds: 1.8, endSeconds: 2 },
    { text: 'hh', startSeconds: 2.1, endSeconds: 2.3 },
    { text: 'ii', startSeconds: 2.4, endSeconds: 2.6 },
    { text: 'jj', startSeconds: 2.7, endSeconds: 2.9 }
  ], clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 101.5, diffEndSeconds: 101.7, contextStartSeconds: 100.2, contextEndSeconds: 102.6
  });
  assert.equal(result.asrText, 'aa bb cc dd ee ff target gg hh ii');
  assert.equal(cropAlignedErrorDiffContext(diff, result).humanNormalizedText, 'aa bb cc dd ee ff target gg hh ii …');
});

test('punctuation-only changes use genuine two-sided boundaries', () => {
  assert.deepEqual(timing(alignErrorDiffContext(makeDiff('hello, world', ',', 'hello world', [5, 5]), words('hello world'), clip)), {
    diffStartSeconds: 100.5, diffEndSeconds: 101, contextStartSeconds: 100, contextEndSeconds: 101.5
  });
});

test('a uniquely recognized insertion can be bounded without a second flank', () => {
  const insertion = makeDiff('red car', 'red', 'car', [0, 0]);
  const result = alignErrorDiffContext(insertion, words('red'), clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 100, diffEndSeconds: 100.5, contextStartSeconds: 100, contextEndSeconds: 100.5
  });
  assert.equal(selected(cropAlignedErrorDiffContext(insertion, result)), 'red');
  const reversed = makeDiff('car', [0, 0], 'red car', 'red');
  assert.deepEqual(timing(alignErrorDiffContext(reversed, words('red'), clip)), timing(result));
  assert.deepEqual(timing(alignErrorDiffContext(makeDiff('red', 'red', '', [0, 0]), words('red'), clip)), timing(result));
  assert.throws(() => alignErrorDiffContext(insertion, words('red red'), clip), /Ambiguous/);
  assert.throws(() => alignErrorDiffContext(makeDiff('red car', 'red', 'car', [3, 3]),
    words('red car'), clip), /Ambiguous/);
});

test('an interior zero-width edit retains its word but source-edge gaps fail closed', () => {
  const interior = alignErrorDiffContext(makeDiff('hello world', [2, 2]), words('hello world'), clip);
  assert.equal(interior.diffStartSeconds, 100);
  assert.equal(interior.diffEndSeconds, 100.5);
  for (const at of [0, 11]) assert.throws(() => alignErrorDiffContext(makeDiff('hello world', [at, at]), words('hello world'), clip), /Unable to align/);
});

test('ambiguous or unsupported evidence cannot produce a guessed alignment', () => {
  const diff = makeDiff('we saw red cars go home', 'red cars');
  assert.throws(() => alignErrorDiffContext(diff, words('we saw green go home we saw green go home'), clip), /Ambiguous/);
  assert.throws(() => alignErrorDiffContext(diff, words('unrelated text'), clip), /Unable to align/);
});

test('segment fallback discloses coarse audio and uses only actual full-capture ASR', () => {
  const diff = makeDiff('we saw red cars go home', 'red cars');
  const result = segmentErrorDiffContext(diff, words('unrelated text'), clip, clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 100, diffEndSeconds: 110, contextStartSeconds: 100, contextEndSeconds: 110
  });
  assert.equal(result.boundaryNote, 'segment-only');
  assert.equal(result.asrText, 'unrelated text');
  assert.equal(selected(cropAlignedErrorDiffContext(diff, result)), 'red cars');
  assert.equal(validErrorDiffAlignment(result), true);
  assert.throws(() => segmentErrorDiffContext(diff, words('unrelated'), { startSeconds: 101, endSeconds: 110 }, clip), /full bounded/);
  assert.throws(() => segmentErrorDiffContext(diff, words('unrelated'), clip, { startSeconds: 100, endSeconds: 111 }), /full bounded/);
  assert.throws(() => segmentErrorDiffContext(diff, [], clip, clip), /actual ASR words/);
  assert.throws(() => segmentErrorDiffContext(diff, [{ text: 'x', startSeconds: 1, endSeconds: 0 }], clip, clip), /timestamps/);
  assert.throws(() => alignErrorDiffContext(diff, words('unrelated text'), clip), ErrorDiffAlignmentMiss);
});

test('a proven clip miss continues from observed anchors rather than replaying the same crop', () => {
  const diff = makeDiff('first words before the target after final words', 'target',
    'first words before the changed after final words', 'changed');
  let later;
  try { alignErrorDiffContext(diff, words('first words before the'), { startSeconds: 100, endSeconds: 108 }); }
  catch (error) { later = error; }
  assert.ok(later instanceof ErrorDiffClipMiss);
  assert.equal(later.direction, 'after');
  assert.deepEqual(nextErrorDiffClip(later, { startSeconds: 100, endSeconds: 108 }, { startSeconds: 90, endSeconds: 130 }),
    { startSeconds: 102, endSeconds: 112 });
  let earlier;
  try { alignErrorDiffContext(diff, words('after final words'), clip); }
  catch (error) { earlier = error; }
  assert.ok(earlier instanceof ErrorDiffClipMiss);
  assert.equal(earlier.direction, 'before');
  assert.deepEqual(nextErrorDiffClip(earlier, clip, { startSeconds: 90, endSeconds: 130 }),
    { startSeconds: 91.5, endSeconds: 101.5 });
  assert.throws(() => nextErrorDiffClip(later, { startSeconds: 100, endSeconds: 108 }, { startSeconds: 90, endSeconds: 108 }), /extend/);
  assert.throws(() => nextErrorDiffClip(new ErrorDiffClipMiss('after', 99, 101), clip, clip), /anchor/);
});

test('provider multiword items enlarge text and audio together without internal timestamps', () => {
  const diff = makeDiff('two blue vans', 'blue');
  const result = alignErrorDiffContext(diff, [{ text: 'two blue vans', startSeconds: 1, endSeconds: 3 }], clip);
  assert.deepEqual(timing(result), { diffStartSeconds: 101, diffEndSeconds: 103, contextStartSeconds: 101, contextEndSeconds: 103 });
  assert.equal(cropAlignedErrorDiffContext(diff, result).humanNormalizedText, 'two blue vans');
  assert.equal(result.asrText, 'two blue vans');
  const timed = [{ text: 'one', startSeconds: 0, endSeconds: 4 }, { text: 'two', startSeconds: 1, endSeconds: 2 }];
  assert.equal(alignErrorDiffContext(makeDiff('one two', 'one two'), timed, clip).diffEndSeconds, 104);
});

test('cropped presentation spans still align and markup never becomes spoken context', () => {
  const source = makeDiff('outside <noise> before blue-green after outside', 'blue-green');
  const cropped = cropErrorDiffContext(source, 1);
  assert.equal(selected(cropped), 'blue-green');
  const result = alignErrorDiffContext(cropped, words('before BLUE-GREEN after'), clip);
  assert.equal(result.diffStartSeconds, 101);
  assert.equal(result.diffEndSeconds, 101.5);
  assert.equal(alignErrorDiffContext(source, words('before BLUE-GREEN after'), clip).diffStartSeconds, 101);
});

test('real clip-edge word boundaries remain valid and text windows cannot escape the original diff', () => {
  const diff = Object.freeze(makeDiff('target', 'target'));
  const result = alignErrorDiffContext(diff, [{ text: 'target', startSeconds: 0, endSeconds: 10 }], clip);
  assert.deepEqual(timing(result), { diffStartSeconds: 100, diffEndSeconds: 110, contextStartSeconds: 100, contextEndSeconds: 110 });
  assert.throws(() => cropAlignedErrorDiffContext(diff, { ...result, textWindow: { ...result.textWindow, humanStart: 1 } }), /original highlight/);
  assert.throws(() => cropAlignedErrorDiffContext(diff, { ...result, textWindow: { ...result.textWindow, machineEnd: 99 } }), /original highlight/);
});

test('a word ending exactly at an absolute clip end survives float subtraction, clamped to the clip', () => {
  const diff = makeDiff('target', 'target');
  const absolute = { startSeconds: 20.1, endSeconds: 20.2 };
  assert.ok(absolute.endSeconds - absolute.startSeconds < 0.1, 'the subtraction under-represents the clip');
  const result = alignErrorDiffContext(diff, [{ text: 'target', startSeconds: 0, endSeconds: 0.1 }], absolute);
  assert.equal(result.diffEndSeconds, absolute.endSeconds);
  assert.equal(result.contextEndSeconds, absolute.endSeconds);
  assert.equal(validErrorDiffAlignment(result), true);
  // One 8 kHz sample of capture rounding is the whole tolerance, as in the segment fallback.
  assert.throws(() => alignErrorDiffContext(diff, [{ text: 'target', startSeconds: 0, endSeconds: 0.1002 }], absolute),
    /Invalid ASR word timestamps/);
});

test('missing, synthetic, out-of-range, reversed and unordered timestamps are rejected', () => {
  const diff = makeDiff('target', 'target');
  assert.throws(() => alignErrorDiffContext(diff, [], clip), /actual ASR words/);
  for (const timed of [
    [{ text: 'target' }],
    [{ text: 'target', startSeconds: 0, endSeconds: NaN }],
    [{ text: 'target', startSeconds: -1, endSeconds: 0.5 }],
    [{ text: 'target', startSeconds: 0, endSeconds: 11 }],
    [{ text: 'target', startSeconds: 2, endSeconds: 1 }],
    [{ text: 'target', startSeconds: 1, endSeconds: 1 }],
    [{ text: 'target', startSeconds: 2, endSeconds: 3 }, { text: 'next', startSeconds: 1, endSeconds: 2 }]
  ]) assert.throws(() => alignErrorDiffContext(diff, timed, clip), /Invalid ASR word timestamps/);
  assert.throws(() => alignErrorDiffContext(diff, words('...'), clip), /lexical ASR words/);
});

test('an overlapping gap is conservatively enclosed by its real neighboring word intervals', () => {
  const timed = [{ text: 'hello', startSeconds: 0, endSeconds: 2 }, { text: 'world', startSeconds: 1, endSeconds: 3 }];
  const diff = makeDiff('hello world', [5, 5]);
  const result = alignErrorDiffContext(diff, timed, clip);
  assert.deepEqual(timing(result), {
    diffStartSeconds: 100, diffEndSeconds: 103, contextStartSeconds: 100, contextEndSeconds: 103
  });
  assert.equal(selected(cropAlignedErrorDiffContext(diff, result)), '');
  assert.equal(result.boundaryNote, 'overlapping-asr-words');
  assert.equal(validErrorDiffAlignment(result), true);
  assert.equal(validErrorDiffAlignment({ ...result, boundaryNote: 'unknown' }), false);
  const contained = [{ text: 'hello', startSeconds: 0, endSeconds: 4 }, { text: 'world', startSeconds: 1, endSeconds: 2 }];
  assert.equal(alignErrorDiffContext(diff, contained, clip).diffEndSeconds, 104);
});
