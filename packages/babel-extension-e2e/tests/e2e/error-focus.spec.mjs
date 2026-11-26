import { test, expect } from '../../src/test.mjs';
import { ready, SAVE, waveformRegion } from './native-helpers.mjs';

const LABEL = 'transcriptions.submitTranscriptionErrorLabel';
const QUESTION = 'Does the highlight capture the whole error?';

test.use({ extensions: ['helper'], scenario: 'baseline' });

function focusedTask(segmentId, human, machine, start, humanEnd, machineEnd) {
  return { project: { category: 'error-categorization', language: 'ru' },
    action: { transcriptionError: { source: 'real', segmentId, language: 'ru', diffType: 'substitution',
      humanNormalizedText: human, machineNormalizedText: machine,
      humanNormalizedSpanStart: start, humanNormalizedSpanEnd: humanEnd,
      machineNormalizedSpanStart: start, machineNormalizedSpanEnd: machineEnd,
      priorLabels: [], submittedLabel: null } },
    controls: { procedures: { [LABEL]: { response: { success: true } } },
      routes: { '/audio/speaker-2.wav': { delayMs: 250 } } } };
}

for (const mode of ['native', 'tiling']) {
  test(`${mode} error focus shows only the target and preserves native audio, answers and submission`, async ({ page, babel }, testInfo) => {
    await ready(page);
    if (mode !== 'native') {
      const options = await babel.options('helper');
      await options.locator('[data-role="editor-mode"]').selectOption(mode);
      await expect(options.locator('[data-role="status"]')).toContainText('Layout applies after you reload the page');
      await options.close();
    }

    await test.step('Only the requested segment and speaker are visible; the full model and both audio owners survive', async () => {
      await babel.reset('baseline', focusedTask('row-3', 'Да я слышу тебя хорошо', 'Да я слышу тебя плохо', 16, 22, 21));
      await ready(page, 1);
      await expect(page.locator('section[data-annotation-id="row-3"]')).toBeVisible();
      await expect(page.locator('section[data-annotation-id]')).toHaveCount(1);
      await expect(page.locator('[data-babel-classic-row], [data-babel-tiling-pane]')).toHaveCount(0);
      await expect(page.locator('[data-babel-error-track="focused"]')).toHaveAttribute('data-babel-error-track-id', 'speaker-2');
      await expect(page.getByRole('heading', { name: 'Speaker 1', exact: true })).toBeHidden();
      await expect(page.getByRole('heading', { name: 'Speaker 2', exact: true })).toBeVisible();
      await expect(page.locator('[data-annotation-id="row-3"] mark')).toHaveText(['хорошо', 'плохо']);
      const native = await page.evaluate(() => window.__BABEL_E2E__.snapshot());
      expect(native.annotations.map(row => row.id)).toEqual(['row-1', 'row-2', 'row-3', 'row-4']);
      expect(native.audio.tracks.map(track => track.id).sort()).toEqual(['speaker-1', 'speaker-2']);
      expect(native.audio.tracks.every(track => track.decoded)).toBe(true);
      await expect(waveformRegion(page, 'row-3')).toBeInViewport({ ratio: 0.95 });
      await expect(waveformRegion(page, 'row-4')).not.toBeInViewport();
      const question = page.getByRole('group', { name: QUESTION, exact: true });
      await expect(question).toBeInViewport();
      await expect(page.getByRole('button', { name: /^Submit/ })).toBeDisabled();
      await page.screenshot({ path: testInfo.outputPath('focused-labeling.png'), fullPage: true });
      // Native toolbar replay (onReplaySegment: seek to the diff segment and play from its start).
      await page.getByRole('button', { name: 'Jump to edit (Alt+J)', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Pause all tracks', exact: true })).toBeVisible();
      await expect.poll(() => page.evaluate(() => window.__BABEL_E2E__.snapshot().audio.tracks.find(track => track.id === 'speaker-2').currentTime)).toBeGreaterThan(5.5);
      await page.getByRole('button', { name: 'Pause all tracks', exact: true }).click();
      expect((await babel.state()).calls.filter(call => call.procedure === SAVE)).toEqual([]);
    });

    await test.step('The next diff can target the other speaker without retaining the previous row', async () => {
      await babel.reset('baseline', focusedTask('row-1', 'Привет это тестовая запись', 'Привет это пробная запись', 11, 19, 18));
      await ready(page, 1);
      await expect(page.locator('section[data-annotation-id="row-1"]')).toBeVisible();
      await expect(page.locator('section[data-annotation-id="row-3"]')).toHaveCount(0);
      await expect(page.locator('[data-babel-error-track="focused"]')).toHaveAttribute('data-babel-error-track-id', 'speaker-1');
      await expect(page.getByRole('heading', { name: 'Speaker 2', exact: true })).toBeHidden();
      await expect(waveformRegion(page, 'row-1')).toBeInViewport({ ratio: 0.95 });
      await expect(waveformRegion(page, 'row-2')).not.toBeInViewport();
    });

    await test.step('Native questionnaire state survives removing focus, and native Submit sends the answer unchanged', async () => {
      await page.getByRole('group', { name: QUESTION, exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
      await page.getByRole('group', { name: 'Did this error change the meaning?', exact: true }).getByRole('button', { name: 'No', exact: true }).click();
      // Native asks the inverse question: "correct? Yes" is humanTranscriptWrong: false.
      await page.getByRole('group', { name: 'Is the human transcript correct?', exact: true }).getByRole('button', { name: 'Yes', exact: true }).click();
      await expect(page.getByRole('button', { name: /^Submit/ })).toBeDisabled();
      await page.screenshot({ path: testInfo.outputPath('focused-questionnaire.png'), fullPage: true });
      const no = page.getByRole('group', { name: QUESTION, exact: true }).getByRole('button', { name: 'No', exact: true });
      await no.click();
      await expect(no).toHaveAttribute('aria-pressed', 'true');
      await page.evaluate(() => window[Symbol.for('babel-helper/native-render-performance')]());
      await expect(page.locator('[data-babel-error-focus]')).toHaveCount(0);
      await expect(page.locator('section[data-annotation-id]')).toHaveCount(4);
      await expect(no).toHaveAttribute('aria-pressed', 'true');
      await expect(page.getByRole('heading', { name: 'Speaker 2', exact: true })).toBeVisible();
      await page.getByRole('button', { name: /^Submit/ }).click();
      await expect(page).toHaveURL(/\/projects$/);
      const submitted = (await babel.state()).calls.filter(call => call.procedure === LABEL);
      expect(submitted).toHaveLength(1);
      expect(submitted[0].body).toMatchObject({ reviewActionId: '22222222-2222-4222-8222-222222222222', capturesWholeError: false, categoryKeys: [] });
      expect(submitted[0].body.meaningChanged).toBeUndefined();
      expect(submitted[0].body.humanTranscriptWrong).toBeUndefined();
    });

    await test.step('Ordinary transcription retains its saved layout and all segments', async () => {
      await babel.reset('baseline');
      await expect(page.locator('[data-babel-error-focus]')).toHaveCount(0);
      await expect(page.locator(mode === 'native' ? 'section[data-annotation-id]' : '[data-babel-classic-row]')).toHaveCount(4);
      await expect(page.getByRole('heading', { name: 'Speaker 1', exact: true }).first()).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Speaker 2', exact: true }).first()).toBeVisible();
    });
  });
}
