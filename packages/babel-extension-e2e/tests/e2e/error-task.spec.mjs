import { test, expect } from '../../src/test.mjs';
import { E2E_LOCAL_ASR } from '../../src/providers.mjs';
import { ready, SAVE } from './native-helpers.mjs';

const LABEL = 'transcriptions.submitTranscriptionErrorLabel';
const WHOLE = 'Does the highlight capture the whole error?';
const MEANING = 'Did this error change the meaning?';
// Real Babel style guides number their points (Helper's appeal startup check reads them).
const GUIDE = '# Synthetic error-labeling policy\n## 1. Highlighted error\nJudge only the highlighted error. Independent context discrepancies do not make it incomplete.\nNotes are optional and remain manual.';
// Native 23859 asks the inverse question (value = !humanTranscriptWrong): "Yes" means humanTranscriptWrong: false.
const HUMAN = 'Is the human transcript correct?';
const initialFill = page => page.getByRole('button', { name: 'Initial fill', exact: true });
const prefix = 'сначала мы решили обсудить новый фильм после вечера потом он сказал что этот актёр всегда был'.split(' ');
const suffix = 'из-за своих проблем но при этом очень хорошо сыграл роль и нам всем понравилась эта история'.split(' ');
const human = [...prefix, 'недовольный', ...suffix].join(' ');
const machine = [...prefix, 'недовольны', ...suffix].join(' ');
const speech = ['что', 'этот', 'актёр', 'всегда', 'был', 'недовольный', 'из-за', 'своих', 'проблем', 'но', 'при'];
const words = speech.map((word, index) => ({ word, start: 0.3 + index * 0.55, end: 0.7 + index * 0.55 }));
const MODEL_STATUS = '[data-role="local-model-status"]';

test.use({ extensions: ['helper', 'gold'], scenario: 'empty' });

// Gold aligns error tasks with local GigaAM only (Gold df437c3: no cloud transcription fallback),
// which requires the installed bundle to have passed its Options audio test. The placeholder ASR then
// answers each alignment call with the next scripted word list (clip-relative seconds), as a provider mock would.
async function installTestedLocalAsr(babel, page, responses) {
  await babel.setExtensionSettings('gold', { executionLocation: 'local' });
  const options = await babel.options('gold');
  await options.locator('[data-role="local-model-download"]').click();
  await expect(options.locator(MODEL_STATUS)).toContainText('Download complete. Run a test before use.', { timeout: 120_000 });
  await options.locator('[data-role="local-model-supplied-test"]').click();
  await expect(options.locator(MODEL_STATUS)).toContainText('Test passed', { timeout: 120_000 });
  await options.evaluate(async ({ names, responses }) => {
    const cache = await caches.open(names.cache);
    await cache.put(names.script, new Response(JSON.stringify(responses.map(words =>
      words.map(({ word, start, end }) => ({ text: word, startSeconds: start, endSeconds: end }))))));
    await cache.delete(names.log);
  }, { names: E2E_LOCAL_ASR, responses });
  await options.close();
  await page.bringToFront();
}

async function localAsrCalls(babel, page) {
  const options = await babel.options('gold');
  try {
    return await options.evaluate(async (names) => {
      const log = await (await caches.open(names.cache)).match(names.log);
      return log ? log.json() : [];
    }, E2E_LOCAL_ASR);
  } finally {
    await options.close();
    await page.bringToFront();
  }
}

async function settledPhase(page, phase) {
  await expect.poll(() => page.evaluate(() => JSON.parse(document.documentElement.getAttribute('data-babel-error-task-state') || 'null')?.phase)).toBe(phase);
  await expect(initialFill(page).locator('.bgd-spinner')).toBeHidden();
}

async function loadError(page, babel, id, change = {}) {
  const state = await babel.state();
  const annotations = structuredClone(state.action.annotations);
  Object.assign(annotations[0], { startTimeInSeconds: 0.5, endTimeInSeconds: 11.5, content: change.humanNormalizedText ?? human });
  Object.assign(annotations[1], { startTimeInSeconds: 11.6, endTimeInSeconds: 11.9 });
  await babel.reset('baseline', {
    project: { category: 'error-categorization', language: 'ru' },
    projectStyleGuide: { content: GUIDE, version: 2 },
    action: { annotations, transcriptionError: { id, errorId: id, source: 'real', segmentId: 'row-1', language: 'ru', diffType: 'substitution',
      humanNormalizedText: human, humanNormalizedSpanStart: human.indexOf('недовольный'), humanNormalizedSpanEnd: human.indexOf('недовольный') + 11,
      machineNormalizedText: machine, machineNormalizedSpanStart: machine.indexOf('недовольны'), machineNormalizedSpanEnd: machine.indexOf('недовольны') + 10,
      ...change, priorLabels: [], submittedLabel: null } },
    controls: { procedures: { [LABEL]: { response: { success: true } } }, routes: { '/audio/speaker-2.wav': { delayMs: 250 } } }
  });
  await ready(page, 1);
  await settledPhase(page, 'aligned');
}

function wavDuration(base64) {
  const bytes = Buffer.from(base64, 'base64');
  expect(bytes.toString('ascii', 0, 4)).toBe('RIFF');
  expect(bytes.readUInt16LE(22)).toBe(1);
  return bytes.readUInt32LE(40) / bytes.readUInt32LE(28);
}

function decisions(body) {
  const selected = { errorOutsideHighlight: 'no', onlyNonSemanticDifference: 'yes', humanTranscriptWrong: 'no',
    primaryCategory: 'affix', hasSecondaryCategory: 'no', secondaryCategory: 'none' };
  return { id: 'gen-dec-isolated-error-task', model: body.model,
    answers: Object.fromEntries(Object.entries(selected).map(([key, choice]) => [key, { type: 'choice', choice }])),
    usage: { input_tokens: 100, output_tokens: 0, cost: 0.000015 } };
}

test('error-task Gold Draft crops, solos, aligns real word boundaries and fills choices without notes or stale overwrites', async ({ page, context, babel }, testInfo) => {
  const requests = { draft: [], unexpected: [] };
  let holdDraft = null;
  await context.route('https://openrouter.ai/**', async route => {
    const request = route.request(), url = request.url();
    if (url.endsWith('/api/alpha/decisions')) {
      const body = request.postDataJSON();
      requests.draft.push(body);
      const pending = holdDraft;
      if (pending) await pending.promise;
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(decisions(body)) });
      return;
    }
    requests.unexpected.push(new URL(url).pathname);
    await route.abort();
  });
  await installTestedLocalAsr(babel, page, [words, words]);
  await babel.setExtensionSettings('gold', { openRouterApiKey: 'e2e-placeholder-not-a-secret' });
  try {
    await loadError(page, babel, 'error-one');
    const firstAlign = await localAsrCalls(babel, page);
    expect(firstAlign).toHaveLength(1);
    expect(firstAlign[0].durationSeconds).toBeLessThanOrEqual(10);
    const excerpts = await page.locator('[data-annotation-id="row-1"] dd').allTextContents();
    expect(excerpts).toHaveLength(2);
    expect(excerpts.map(excerpt => excerpt.replaceAll('…', '').trim())).toEqual([
      'этот актёр всегда был недовольный из-за своих проблем но',
      'этот актёр всегда был недовольны из-за своих проблем но'
    ]);
    await expect(page.locator('[data-annotation-id="row-1"] mark')).toHaveText(['недовольный', 'недовольны']);
    const alignment = await page.evaluate(() => JSON.parse(document.documentElement.getAttribute('data-babel-error-task-state')).alignment);
    expect(alignment.diffStartSeconds).toBeGreaterThan(3);
    expect(alignment.diffEndSeconds - alignment.diffStartSeconds).toBeCloseTo(0.4, 5);
    await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks.map(track => [track.id, track.volume]))).toEqual([['speaker-1', 1], ['speaker-2', 0]]);
    await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks[0].currentTime)).toBeCloseTo(alignment.contextStartSeconds, 2);
    await page.getByRole('button', { name: 'Jump to edit (Alt+J)', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Pause all tracks', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Pause all tracks', exact: true }).click();

    await babel.control({ procedures: { [LABEL]: { response: { success: true } },
      'project.listProjectDocuments': { error: { status: 503, message: 'Synthetic guide unavailable' }, times: 1 } } });
    await initialFill(page).click();
    await settledPhase(page, 'error');
    expect(requests.draft).toHaveLength(0);
    await expect(page.getByRole('group', { name: WHOLE, exact: true }).getByRole('button', { name: 'No', exact: true })).toHaveAttribute('aria-pressed', 'false');
    await initialFill(page).click();
    await settledPhase(page, 'filled');
    await expect(page.getByRole('group', { name: WHOLE, exact: true }).getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('group', { name: MEANING, exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    await page.locator('input[name="notes"]').fill('Keep my manual notes');
    await page.locator('input[name="otherIssues"]').fill('Keep my manual issue');
    await initialFill(page).click();
    await settledPhase(page, 'filled');
    await expect(page.getByRole('group', { name: MEANING, exact: true }).getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('group', { name: HUMAN, exact: true }).getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.locator('input[name="notes"]')).toHaveValue('Keep my manual notes');
    await expect(page.locator('input[name="otherIssues"]')).toHaveValue('Keep my manual issue');
    expect(requests.draft).toHaveLength(1);
    const body = requests.draft[0];
    expect(body.model).toBe('cloudflare/clef-omni');
    expect(Object.keys(body.questions).some(key => /notes|otherIssues/i.test(key))).toBe(false);
    expect(JSON.stringify(body)).not.toContain('Keep my manual');
    expect(body.state.some(part => typeof part === 'string' && part.includes(GUIDE))).toBe(true);
    const promptContext = body.state.find(part => part?.selectedComparison);
    expect(promptContext.selectedComparison.human).toBe('недовольный');
    expect(promptContext.selectedComparison.machine).toBe('недовольны');
    expect(promptContext.asrTranscript).toBe('этот актёр всегда был недовольный из-за своих проблем но');
    const clip = body.state.find(part => part?.type === 'input_audio');
    expect(wavDuration(clip.input_audio.data)).toBeLessThanOrEqual(firstAlign[0].durationSeconds);
    expect(wavDuration(clip.input_audio.data)).toBeLessThanOrEqual(10);
    expect(wavDuration(clip.input_audio.data)).toBeCloseTo(alignment.contextEndSeconds - alignment.contextStartSeconds, 3);
    const stateBeforeSubmit = await babel.state();
    expect(stateBeforeSubmit.calls.filter(call => call.procedure === LABEL || call.procedure === SAVE)).toHaveLength(0);
    expect(await page.evaluate(() => window.__BABEL_E2E__.snapshot().annotations[0].content)).toBe(human);
    await page.screenshot({ path: testInfo.outputPath('choices-only-initial-fill.png'), fullPage: true });
    await page.getByRole('button', { name: /^Submit/ }).click();
    await expect(page).toHaveURL(/\/projects$/);
    expect((await babel.state()).calls.find(call => call.procedure === LABEL).body).toMatchObject({ capturesWholeError: true,
      meaningChanged: true, humanTranscriptWrong: false, categoryKeys: ['affix'], notes: 'Keep my manual notes', otherIssues: 'Keep my manual issue' });

    await loadError(page, babel, 'error-two');
    await page.getByRole('group', { name: WHOLE, exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
    holdDraft = Promise.withResolvers();
    await initialFill(page).click();
    await expect.poll(() => requests.draft.length).toBe(2);
    await page.locator('input[name="notes"]').fill('Edited during provider request');
    holdDraft.resolve(); holdDraft = null;
    await settledPhase(page, 'error');
    await expect(page.locator('input[name="notes"]')).toHaveValue('Edited during provider request');
    await expect(page.getByRole('group', { name: HUMAN, exact: true }).getByRole('button', { name: 'Yes', exact: true })).toHaveAttribute('aria-pressed', 'false');
    expect((await babel.state()).calls.filter(call => call.procedure === LABEL)).toHaveLength(0);
    await initialFill(page).click();
    await settledPhase(page, 'filled');
    expect(requests.draft).toHaveLength(2); // Reuse the paid result after the manual edit; no second dispatch.
    await expect(page.locator('input[name="notes"]')).toHaveValue('Edited during provider request');
    await page.getByRole('button', { name: /^Submit/ }).click();
    await expect(page).toHaveURL(/\/projects$/);

    await babel.reset('baseline');
    await ready(page);
    await expect(page.getByRole('button', { name: 'Gold Draft', exact: true })).toBeVisible();
    await expect(page.locator('[data-babel-error-focus]')).toHaveCount(0);
    // A normal task's automatic local timestamps decode whole lanes; error-task alignment clips stay at most 10 s.
    expect((await localAsrCalls(babel, page)).filter(call => call.durationSeconds <= 10)).toHaveLength(2);
    expect(requests.draft).toHaveLength(2);
    expect(requests.unexpected).toEqual([]);
  } finally { holdDraft?.resolve(); }
});

test('error-task deletion shares three-word-padded text, model audio, playback and loop boundaries', async ({ page, context, babel }, testInfo) => {
  const h = 'до старта я не буду меняться и подстраиваться и потом продолжу обсуждение сегодня';
  const at = h.indexOf(' и подстраиваться') + 1;
  const m = h.slice(0, at) + h.slice(at + 2);
  const requests = { draft: [], unexpected: [] };
  const before = ['до', 'старта', 'я', 'не', 'буду'].map((word, index) =>
    ({ word, start: 0.1 + index * 0.35, end: 0.3 + index * 0.35 }));
  const containing = [
    { word: 'буду', start: 0.2, end: 0.45 }, { word: 'меняться', start: 0.7, end: 1.1 },
    { word: 'подстраиваться', start: 1.4, end: 1.8 }, { word: 'и', start: 2, end: 2.15 },
    { word: 'потом', start: 2.3, end: 2.6 }
  ];
  await context.route('https://openrouter.ai/**', async route => {
    const request = route.request(), url = request.url();
    if (url.endsWith('/api/alpha/decisions')) {
      const body = request.postDataJSON(); requests.draft.push(body);
      const result = decisions(body); result.answers.primaryCategory.choice = 'word_added_or_dropped';
      await route.fulfill({ contentType: 'application/json', body: JSON.stringify(result) });
      return;
    }
    requests.unexpected.push(new URL(url).pathname);
    await route.abort();
  });
  await installTestedLocalAsr(babel, page, [before, containing]);
  await babel.setExtensionSettings('gold', { openRouterApiKey: 'e2e-placeholder-not-a-secret' });
  await loadError(page, babel, 'minimal-deletion', { diffType: 'deletion',
    humanNormalizedText: h, humanNormalizedSpanStart: at, humanNormalizedSpanEnd: at + 1,
    machineNormalizedText: m, machineNormalizedSpanStart: at, machineNormalizedSpanEnd: at });
  const align = await localAsrCalls(babel, page);
  expect(align).toHaveLength(2);
  for (const call of align) expect(call.durationSeconds).toBeLessThanOrEqual(10);
  const alignment = await page.evaluate(() => JSON.parse(document.documentElement.getAttribute('data-babel-error-task-state')).alignment);
  expect(alignment.contextEndSeconds - alignment.contextStartSeconds).toBeCloseTo(2.4, 5);
  expect(alignment.asrText).toBe('буду меняться подстраиваться и потом');
  const excerpts = await page.locator('[data-annotation-id="row-1"] dd').allTextContents();
  expect(excerpts.map(text => text.replaceAll('…', '').replaceAll('∅', '').trim())).toEqual([
    'буду меняться и подстраиваться и потом', 'буду меняться подстраиваться и потом'
  ]);
  await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks[0].currentTime)).toBeCloseTo(alignment.contextStartSeconds, 2);
  await expect(page.locator('[data-handle="start"]')).toBeVisible();
  await expect(page.locator('[data-handle="end"]')).toBeVisible();
  const centeringError = () => page.locator('div.cursor-crosshair').evaluate(bar => {
    // Babel synchronizes this overflow-hidden loop viewport with its waveform.
    const view = bar.getBoundingClientRect();
    const left = document.querySelector('[data-handle="start"]').getBoundingClientRect();
    const right = document.querySelector('[data-handle="end"]').getBoundingClientRect();
    return Math.abs((left.left + left.width / 2 + right.left + right.width / 2) / 2 - (view.left + view.width / 2));
  });
  await expect.poll(centeringError).toBeLessThan(3);
  await page.getByRole('button', { name: 'Jump to edit (Alt+J)', exact: true }).click();
  let previous = -1;
  await expect.poll(async () => {
    const track = await page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks[0]);
    const wrapped = previous > track.currentTime + 0.1; previous = track.currentTime;
    return track.playing && wrapped && track.currentTime >= alignment.contextStartSeconds - 0.05 && track.currentTime <= alignment.contextEndSeconds + 0.05;
  }, { timeout: 6_000, intervals: [50, 50, 100] }).toBe(true);
  await expect.poll(centeringError).toBeLessThan(3);
  await page.getByRole('button', { name: 'Pause all tracks', exact: true }).click();
  await initialFill(page).click();
  await settledPhase(page, 'filled');
  await expect.poll(centeringError).toBeLessThan(3);
  expect(requests.draft).toHaveLength(1);
  const body = requests.draft[0], prompt = body.state.find(part => part?.selectedComparison);
  expect(prompt.selectedComparison).toEqual({ human: 'и', machine: '' });
  expect(prompt.surroundingContext).toEqual({ before: '… буду меняться ', after: ' подстраиваться и потом …' });
  expect(prompt.asrTranscript).toBe('буду меняться подстраиваться и потом');
  const audio = body.state.find(part => part?.type === 'input_audio');
  expect(wavDuration(audio.input_audio.data)).toBeCloseTo(alignment.contextEndSeconds - alignment.contextStartSeconds, 3);
  expect(await localAsrCalls(babel, page)).toHaveLength(2);
  expect(requests.unexpected).toEqual([]);
  expect((await babel.state()).calls.filter(call => call.procedure === LABEL || call.procedure === SAVE)).toHaveLength(0);
  expect(await page.evaluate(() => window.__BABEL_E2E__.snapshot().annotations[0].content)).toBe(h);
  await page.screenshot({ path: testInfo.outputPath('padded-deletion-window.png'), fullPage: true });
});
