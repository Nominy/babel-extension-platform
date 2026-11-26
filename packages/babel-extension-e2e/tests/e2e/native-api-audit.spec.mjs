import { test, expect } from '../../src/test.mjs';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import {
  ready, audioReady, rows, rowMenu, text, readText, editText, saved, calls, SAVE,
  regionTimes, waveformRegion,
} from './native-helpers.mjs';

// Only the actual installed Helper and recovered native editor participate.
// The server transports synthetic annotations/audio; it does not mutate the editor.
test.use({ extensions: ['helper'], scenario: 'baseline' });

const ORIGINAL = 'Привет, это тестовая запись.';
const CREATED = 'Созданная синтетическая реплика.';
const FINAL = 'Проверенный синтетический текст [смех].';
const classicRow = (page, id) => page.locator(`[data-babel-classic-row][data-annotation-id="${id}"]`);
const undo = page => page.locator('button:has(svg.lucide-undo2)');

async function installReader(page) {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL('../../../babel-babel-runtime/src/index.mjs', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'NativeAuditReader',
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
}

// These are readers only. All writes below use real UI or the installed
// page.timestamp service, never an injected controller, mock, or fallback setter.
async function nativeState(page) {
  return page.evaluate(() => {
    const binding = window.NativeAuditReader.readBabelTranscriptBindings();
    if (!binding?.history) throw new Error('Current native transcript/history owner is unavailable');
    return {
      annotations: binding.annotations,
      undoDepth: binding.history.undoStack.length,
      pendingTextById: binding.pendingTextById,
    };
  });
}

async function guard(page) {
  const errors = [];
  page.on('pageerror', error => errors.push(error.stack ?? error.message));
  return async () => {
    // Let the native commit/layout effects report failures before inspecting
    // the document-level hosts (their alert content may live in shadow DOM).
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    await expect(page.locator('[id^="babel-helper-native-failure-"]')).toHaveCount(0);
    await expect(page.locator('[data-babel-classic-unavailable], main.recovered-error[role="alert"]')).toHaveCount(0);
    expect(errors, 'No native callback/runtime errors, including removed onClear calls').toEqual([]);
  };
}

async function expectRegions(page, annotations) {
  for (const annotation of annotations) {
    if (annotation.type !== 'transcription') continue;
    await expect.poll(() => regionTimes(page, annotation.id)).toMatchObject({
      start: annotation.startTimeInSeconds, end: annotation.endTimeInSeconds,
      trackId: annotation.processedRecordingId,
    });
  }
}

async function evidence(page, testInfo, name, value) {
  const json = testInfo.outputPath(`${name}.json`);
  await writeFile(json, JSON.stringify(value, null, 2));
  await testInfo.attach(name, { path: json, contentType: 'application/json' });
  const screenshot = testInfo.outputPath(`${name}.png`);
  await page.screenshot({ path: screenshot });
  await testInfo.attach(`${name}-ui`, { path: screenshot, contentType: 'image/png' });
}

test('native API audit: timestamp, split, create and >2s merge retain one-step native Undo and Save', async ({ page, babel }, testInfo) => {
  const healthy = await guard(page);
  await ready(page);
  await audioReady(page);
  await installReader(page);
  expect(babel.extensionIds.helper).toBeTruthy();
  // Load the real installed, web-accessible lazy bridge, exactly as Helper's
  // timestamp service does; do not bundle test replacement mutation code.
  if (!await page.evaluate(() => Boolean(window.__babelHelperTimestampBridge))) {
    await page.addScriptTag({ url: `chrome-extension://${babel.extensionIds.helper}/dist/content/timestamp-bridge.js` });
  }
  const invoke = (method, payload) => page.evaluate(({ method, payload }) =>
    window.BabelMods.unsafe.services.invoke('page.timestamp', method, payload), { method, payload });
  const snapshot = () => invoke('snapshotTranscript', {});
  const command = async (method, payload) => {
    const before = await snapshot();
    expect(before.ok).toBe(true);
    const result = await invoke(method, {
      expectedReviewActionId: before.reviewActionId,
      expectedHistoryRevision: before.historyRevision,
      expectedHistoryToken: before.historyToken,
      ...payload,
    });
    expect(result, `${method} must execute a verified current native command`).toMatchObject({
      ok: true, commandInvoked: true,
      previousHistoryRevision: before.historyRevision,
      historyRevision: before.historyRevision + 1,
    });
    expect(result.historyToken).not.toBe(before.historyToken);
    await healthy();
    return result;
  };
  const original = await nativeState(page);
  expect(original.annotations.map(({ id, processedRecordingId, startTimeInSeconds, endTimeInSeconds }) =>
    [id, processedRecordingId, startTimeInSeconds, endTimeInSeconds])).toEqual([
    ['row-1', 'speaker-1', 0.5, 2.5], ['row-2', 'speaker-1', 3.5, 5],
    ['row-3', 'speaker-2', 5.5, 7.5], ['row-4', 'speaker-2', 8.5, 10],
  ]);
  const untouched = original.annotations.filter(annotation => annotation.processedRecordingId === 'speaker-2');
  const restoreOnce = async expected => {
    await undo(page).click();
    await expect.poll(() => nativeState(page)).toMatchObject({ annotations: expected.annotations, undoDepth: expected.undoDepth });
    await expectRegions(page, expected.annotations);
    await healthy();
  };

  // Native split's fourth sourceText argument and returned IDs/bounds are real.
  const splitTexts = ['Привет,', 'это тестовая запись.'];
  const split = await command('splitSegmentAtTime', {
    annotationId: 'row-1', processedRecordingId: 'speaker-1', startSeconds: 0.5, endSeconds: 2.5,
    splitSeconds: 1.5, sourceText: ORIGINAL, texts: splitTexts,
  });
  await expect(rows(page)).toHaveCount(5);
  const splitState = await nativeState(page);
  const parts = [split.leftAnnotationId, split.rightAnnotationId].map(id => splitState.annotations.find(annotation => annotation.id === id));
  expect(parts.map(annotation => annotation.content)).toEqual(splitTexts);
  expect(parts.map(annotation => annotation.processedRecordingId)).toEqual(['speaker-1', 'speaker-1']);
  expect(parts[0].startTimeInSeconds).toBe(0.5);
  expect(parts[1].endTimeInSeconds).toBe(2.5);
  expect(parts[0].endTimeInSeconds).toBeLessThanOrEqual(1.5);
  expect(parts[1].startTimeInSeconds).toBeGreaterThanOrEqual(1.5);
  expect(splitState.annotations.filter(annotation => annotation.processedRecordingId === 'speaker-2')).toEqual(untouched);
  await expectRegions(page, splitState.annotations);
  await expect(waveformRegion(page, 'row-1')).toHaveCount(0);
  await restoreOnce(original);
  for (const part of parts) await expect(waveformRegion(page, part.id)).toHaveCount(0);

  const created = await command('createSegment', {
    processedRecordingId: 'speaker-1', startSeconds: 2.6, endSeconds: 2.9, text: CREATED,
  });
  await expect(rows(page)).toHaveCount(5);
  await expect.poll(() => readText(text(page, 1))).toBe(CREATED);
  const createdState = await nativeState(page);
  expect(createdState.annotations.find(annotation => annotation.id === created.annotationId)).toMatchObject({
    content: CREATED, processedRecordingId: 'speaker-1', startTimeInSeconds: 2.6, endTimeInSeconds: 2.9,
  });
  expect(createdState.annotations.filter(annotation => annotation.processedRecordingId === 'speaker-2')).toEqual(untouched);
  await expectRegions(page, createdState.annotations);
  const createdSave = await saved(page, babel);
  expect(calls(createdSave, SAVE).at(-1).body.annotations.find(annotation => annotation.id === created.annotationId).content).toBe(CREATED);
  expect(createdSave.action.annotations.find(annotation => annotation.id === created.annotationId).content).toBe(CREATED);
  await healthy();
  await restoreOnce(original);
  await expect(waveformRegion(page, created.annotationId)).toHaveCount(0);

  await command('setBoundaryTime', { annotationId: 'row-1', side: 'right', targetSeconds: 1 });
  const shortened = await nativeState(page);
  expect(shortened.annotations.find(annotation => annotation.id === 'row-1')).toMatchObject({ startTimeInSeconds: 0.5, endTimeInSeconds: 1 });
  expect(shortened.annotations.find(annotation => annotation.id === 'row-2').startTimeInSeconds - 1).toBeGreaterThan(2);
  await expectRegions(page, shortened.annotations);
  // Native normally disables this menu item for a >2s gap. Helper must expose
  // its real same-lane transaction without temporary timestamp edits.
  await rowMenu(page, 0, 'Merge With Below');
  await expect(rows(page)).toHaveCount(3);
  const merged = await nativeState(page);
  expect(merged.undoDepth).toBe(shortened.undoDepth + 1);
  const joined = merged.annotations.find(annotation => annotation.id === 'row-1');
  expect(joined).toMatchObject({
    content: `${ORIGINAL} Сегодня мы проверяем редактор.`,
    processedRecordingId: 'speaker-1', startTimeInSeconds: 0.5, endTimeInSeconds: 5,
  });
  expect(merged.annotations.some(annotation => annotation.id === 'row-2')).toBe(false);
  expect(merged.annotations.filter(annotation => annotation.processedRecordingId === 'speaker-2')).toEqual(untouched);
  await expectRegions(page, merged.annotations);
  await expect(waveformRegion(page, 'row-2')).toHaveCount(0);
  await healthy();
  const mergeSave = await saved(page, babel);
  expect(mergeSave.action.annotations.find(annotation => annotation.id === 'row-1').content).toBe(joined.content);
  await healthy();
  await restoreOnce(shortened);
  await restoreOnce(original);

  await editText(page, 0, FINAL);
  await healthy();
  const finalSave = await saved(page, babel);
  expect(calls(finalSave, SAVE).at(-1).body.annotations.find(annotation => annotation.id === 'row-1').content).toBe(FINAL);
  expect(finalSave.action.annotations.find(annotation => annotation.id === 'row-1')).toMatchObject({
    content: FINAL, processedRecordingId: 'speaker-1', startTimeInSeconds: 0.5, endTimeInSeconds: 2.5,
  });
  expect(finalSave.action.annotations.filter(annotation => annotation.processedRecordingId === 'speaker-2')).toEqual(untouched);
  await healthy();
  await evidence(page, testInfo, 'native-core-api-audit', { original, split, created, shortened, merged, saved: finalSave.action.annotations });
});

test('native API audit: Tiling partial typing, native-vocabulary autocomplete, Undo, Save and controls', async ({ page, babel }, testInfo) => {
  let healthy = await guard(page);
  await ready(page);
  const options = await babel.options('helper');
  await options.locator('[data-role="editor-mode"]').selectOption('tiling');
  await expect(options.locator('[data-role="status"]')).toContainText('Layout applies after you reload the page');
  await options.close();
  await healthy();
  await page.reload();
  await expect(page.locator('[data-babel-tiling]')).toHaveAttribute('data-babel-tiling-visibility', 'all');
  await expect(page.locator('[data-babel-tiling-pane="speaker-1"]')).toBeVisible();
  await expect(page.locator('[data-babel-tiling-pane="speaker-2"]')).toBeVisible();
  await audioReady(page);
  await installReader(page);
  const original = await nativeState(page);
  const editor = classicRow(page, 'row-1').locator('textarea');
  await expect(editor).toHaveValue(ORIGINAL);
  await healthy();

  // Replace only the first word, keeping the rest of the native text intact.
  await editor.focus();
  await editor.press('Home');
  for (let index = 0; index < 'Привет'.length; index++) await editor.press('Shift+ArrowRight');
  await page.keyboard.insertText('Здравствуйте');
  await editor.press('Tab');
  const partial = 'Здравствуйте, это тестовая запись.';
  await expect(editor).toHaveValue(partial);
  await expect.poll(() => nativeState(page)).toMatchObject({ undoDepth: original.undoDepth + 1 });
  await expect.poll(async () => (await nativeState(page)).annotations.find(annotation => annotation.id === 'row-1').content).toBe(partial);
  await healthy();
  await undo(page).click();
  await expect(editor).toHaveValue(ORIGINAL);
  await expect.poll(() => nativeState(page)).toMatchObject({ annotations: original.annotations, undoDepth: original.undoDepth });
  await healthy();

  // Choose an actual current native vocabulary entry and its actual delimiter.
  // A missing vocabulary is a failure, never synthetic suggestions or aliases.
  const vocabulary = await page.evaluate(() => {
    const { transcript } = window.NativeAuditReader.readBabelTranscriptBindings();
    const tag = transcript.tagOptions.bracket.find(option => transcript.vocabulary.tags.has(option.name));
    const bracket = transcript.vocabulary.bracketTypes[0];
    if (!tag || !bracket?.open || !bracket?.close) throw new Error('Current native bracket vocabulary is empty');
    return { name: tag.name, open: bracket.open, close: bracket.close };
  });
  await editor.focus();
  await editor.press('End');
  await page.keyboard.insertText(` ${vocabulary.open}${vocabulary.name.slice(0, 1)}`);
  const suggestion = page.locator('[data-babel-classic-tag-panel]').getByRole('option', { name: vocabulary.name, exact: true });
  await expect(suggestion).toBeVisible();
  await suggestion.click();
  const withTag = `${ORIGINAL} ${vocabulary.open}${vocabulary.name}${vocabulary.close}`;
  await expect(editor).toHaveValue(withTag);
  await healthy();
  // Save consumes the current input even before its debounce/blur tail settles.
  const tagSave = await saved(page, babel);
  expect(calls(tagSave, SAVE).at(-1).body.annotations.find(annotation => annotation.id === 'row-1').content).toBe(withTag);
  expect(tagSave.action.annotations.find(annotation => annotation.id === 'row-1').content).toBe(withTag);
  await healthy();

  // Helper 87dd505: a Tiling row carries no speaker select (its pane is the speaker); the select stays in
  // Classic and Babel's layout, so the native speaker change is audited in Classic below.
  await expect(page.locator('[data-babel-tiling-pane] [data-babel-classic-speaker]')).toHaveCount(0);
  const beforeZoomState = await nativeState(page);

  const beforeZoom = await page.evaluate(() => window.NativeAuditReader.readBabelPlaybackBindings().zoomValue);
  expect(typeof beforeZoom).toBe('number');
  const region = waveformRegion(page, 'row-1');
  await region.scrollIntoViewIfNeeded();
  const beforeWidth = (await region.boundingBox()).width;
  // The genuine toolbar horizontal slider precedes both track vertical sliders.
  await page.getByRole('slider').first().focus();
  await page.keyboard.press('Home');
  await page.keyboard.press('PageUp');
  await expect.poll(() => page.evaluate(() => window.NativeAuditReader.readBabelPlaybackBindings().zoomValue)).not.toBe(beforeZoom);
  await expect.poll(async () => (await region.boundingBox()).width).not.toBeCloseTo(beforeWidth, 0);
  await expectRegions(page, beforeZoomState.annotations);
  await expect.poll(() => nativeState(page)).toMatchObject({ annotations: beforeZoomState.annotations, undoDepth: beforeZoomState.undoDepth });
  await healthy();
  const finalSave = await saved(page, babel);
  expect(finalSave.action.annotations.find(annotation => annotation.id === 'row-1').content).toBe(withTag);
  expect(finalSave.action.annotations.filter(annotation => annotation.processedRecordingId === 'speaker-2'))
    .toEqual(original.annotations.filter(annotation => annotation.processedRecordingId === 'speaker-2'));
  await healthy();

  // Classic keeps the row speaker select: one native speaker change is one Undo step that moves row and region.
  const classic = await babel.options('helper');
  await classic.locator('[data-role="editor-mode"]').selectOption('classic');
  await expect(classic.locator('[data-role="status"]')).toContainText('Layout applies after you reload the page');
  await classic.close();
  await page.reload();
  await expect(classicRow(page, 'row-1').locator('textarea')).toHaveValue(withTag);
  await expect(page.locator('[data-babel-tiling]')).toHaveCount(0);
  await audioReady(page);
  await installReader(page);
  await healthy();
  const beforeSpeaker = await nativeState(page);
  await classicRow(page, 'row-1').locator('[data-babel-classic-speaker]').dblclick();
  await page.getByRole('option', { name: 'Speaker 2', exact: true }).click();
  await expect.poll(() => regionTimes(page, 'row-1')).toMatchObject({ start: 0.5, end: 2.5, trackId: 'speaker-2' });
  await expect.poll(async () => (await nativeState(page)).annotations.find(annotation => annotation.id === 'row-1').processedRecordingId)
    .toBe('speaker-2');
  expect((await nativeState(page)).undoDepth).toBe(beforeSpeaker.undoDepth + 1);
  await healthy();
  await undo(page).click();
  await expect.poll(() => nativeState(page)).toMatchObject({ annotations: beforeSpeaker.annotations, undoDepth: beforeSpeaker.undoDepth });
  await expectRegions(page, beforeSpeaker.annotations);
  await healthy();
  await evidence(page, testInfo, 'native-tiling-api-audit', { vocabulary, original, saved: finalSave.action.annotations });
});
