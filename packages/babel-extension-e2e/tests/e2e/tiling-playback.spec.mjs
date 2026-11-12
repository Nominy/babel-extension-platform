import { test, expect } from '../../src/test.mjs';
import { ready, audioReady } from './native-helpers.mjs';
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

test.use({ extensions: ['helper'], scenario: 'baseline' });

test('Tiling transitions preserve native input ownership and single-speaker caret position', async ({ page, babel }, testInfo) => {
  await ready(page);
  const options = await babel.options('helper');
  await options.locator('[data-role="editor-mode"]').selectOption('tiling');
  await expect(options.locator('[data-role="status"]')).toContainText('Layout applies after you reload the page');
  await options.close();
  await page.reload();
  await expect(page.locator('[data-babel-tiling]')).toBeVisible();
  await audioReady(page);
  const bundle = await build({ entryPoints: [fileURLToPath(new URL('../../../babel-babel-runtime/src/index.mjs', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'BabelRuntimeTest' });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  const session = await page.context().newCDPSession(page);
  await session.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await page.evaluate(async () => {
    for (const time of [0.2, 2.2, 3.2, 4.2, 7.2, 0.2]) {
      window.BabelRuntimeTest.readBabelPlaybackBindings().seekToTime(time);
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    }
  });
  // An unchanged row must still authorize editing through current native handlers.
  const input = page.locator('[data-babel-classic-row][data-annotation-id="row-1"] textarea');
  const originalText = await input.inputValue();
  await input.focus();
  await input.press('ControlOrMeta+A');
  await page.keyboard.insertText('Transition callback remains current.');
  await input.press('Tab');
  await expect.poll(() => page.evaluate(() => window.BabelRuntimeTest.readBabelTranscriptBindings().annotations.find(row => row.id === 'row-1').content))
    .toBe('Transition callback remains current.');
  await page.locator('button:has(svg.lucide-undo2)').click();
  await expect(input).toHaveValue(originalText);

  await page.evaluate(() => window.BabelRuntimeTest.readBabelPlaybackBindings().seekToTime(9.2));
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-babel-helper-ghost-cursor]')).toBeVisible();
  await page.keyboard.press('Alt+1');
  await expect(page.locator('html')).toHaveAttribute('data-babel-helper-speaker-workflow', /"stage":"switch-ok","targetLabel":"Speaker 1"/);
  await page.keyboard.press('Alt+2');
  await expect(page.locator('html')).toHaveAttribute('data-babel-helper-speaker-workflow', /"stage":"switch-ok","targetLabel":"Speaker 2"/);
  await expect(page.locator('[data-babel-tiling]')).toHaveAttribute('data-babel-tiling-visibility', 'speaker-2');
  await expect(page.locator('[data-babel-helper-ghost-cursor]')).toBeVisible();
  await page.keyboard.press('Escape');
  const laterInput = page.locator('[data-annotation-id="row-4"] textarea');
  await expect(laterInput).toBeFocused();
  expect(await laterInput.evaluate(input => input.selectionStart)).toBeGreaterThan(0);
  const screenshot = testInfo.outputPath('tiling-playback.png');
  await page.screenshot({ path: screenshot });
  await testInfo.attach('tiling-playback', { path: screenshot, contentType: 'image/png' });
  await session.detach();
});

test('Tiling arranges three native speaker tracks, docks a dragged pane and restores the arrangement after solo', async ({ page, babel }, testInfo) => {
  await ready(page);
  const options = await babel.options('helper');
  await options.locator('[data-role="editor-mode"]').selectOption('tiling');
  await expect(options.locator('[data-role="status"]')).toContainText('Layout applies after you reload the page');
  await options.close();
  await babel.reset('baseline', { speakerCount: 3 });
  const pane = id => page.locator(`[data-babel-tiling-pane="${id}"]`);
  const box = async id => (await pane(id).boundingBox());
  for (const id of ['speaker-1', 'speaker-2', 'speaker-3']) await expect(pane(id)).toBeVisible();
  await expect(pane('speaker-3').locator('[data-annotation-id="row-5"]')).toBeVisible();
  await audioReady(page, 3);
  const [first, second, third] = await Promise.all(['speaker-1', 'speaker-2', 'speaker-3'].map(box));
  expect([first.y, second.y]).toEqual([third.y, third.y]);
  expect(first.x).toBeLessThan(second.x);
  expect(second.x).toBeLessThan(third.x);
  await expect(page.locator('[data-babel-tiling] [role="separator"]')).toHaveCount(2);

  // Drag speaker 3's title onto the bottom edge of speaker 1: speaker 3 docks below speaker 1.
  const heading = pane('speaker-3').locator('.babel-tiling-heading');
  const handle = await heading.boundingBox();
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + first.width / 2, first.y + first.height - 8, { steps: 8 });
  await expect(page.locator('.babel-tiling-drop')).toHaveAttribute('data-babel-tiling-drop-edge', 'bottom');
  await page.mouse.up();
  await expect(page.locator('.babel-tiling-drop')).toHaveCount(0);
  await expect.poll(async () => {
    const [top, bottom] = await Promise.all(['speaker-1', 'speaker-3'].map(box));
    return Math.abs(top.x - bottom.x) < 1 && bottom.y > top.y + top.height;
  }).toBe(true);
  const docked = await Promise.all(['speaker-1', 'speaker-2', 'speaker-3'].map(box));
  expect(JSON.parse(await page.evaluate(() => localStorage.getItem('babel-helper:tiling-layout:3'))))
    .toMatchObject({ direction: 'row', children: [{ direction: 'column', children: [{ slot: 0 }, { slot: 2 }] }, { slot: 1 }] });

  const runtime = await build({ entryPoints: [fileURLToPath(new URL('../../../babel-babel-runtime/src/index.mjs', import.meta.url))],
    bundle: true, write: false, format: 'iife', globalName: 'BabelRuntimeTest' });
  await page.addScriptTag({ content: runtime.outputFiles[0].text });
  // Babel's own Alt+1–6 "Hear only that speaker" listens for keydown on window (bubble phase);
  // Helper's speaker shortcut must consume the key before it gets there.
  await page.evaluate(() => {
    window.nativeAltDigitKeys = [];
    window.addEventListener('keydown', event => {
      if (event.altKey && /^Digit\d$/.test(event.code)) window.nativeAltDigitKeys.push(event.code);
    });
  });
  const laneStates = () => page.evaluate(() => Object.fromEntries(window.BabelRuntimeTest.readBabelTrackBindings().tracks
    .map(track => [track.id, { muted: track.muted, collapsed: track.collapsed }])));
  await page.keyboard.press('Alt+3');
  await expect(page.locator('[data-babel-tiling]')).toHaveAttribute('data-babel-tiling-visibility', 'speaker-3');
  await expect(pane('speaker-1')).toBeHidden();
  await expect.poll(laneStates).toEqual({
    'speaker-1': { muted: true, collapsed: true },
    'speaker-2': { muted: true, collapsed: true },
    'speaker-3': { muted: false, collapsed: false }
  });
  expect(await page.evaluate(() => window.nativeAltDigitKeys), 'native hear-only never received Alt+3').toEqual([]);
  await page.keyboard.press('Alt+Backquote');
  await expect(page.locator('[data-babel-tiling]')).toHaveAttribute('data-babel-tiling-visibility', 'all');
  await expect.poll(laneStates).toEqual({
    'speaker-1': { muted: false, collapsed: false },
    'speaker-2': { muted: false, collapsed: false },
    'speaker-3': { muted: false, collapsed: false }
  });
  expect(await Promise.all(['speaker-1', 'speaker-2', 'speaker-3'].map(box))).toEqual(docked);
  const screenshot = testInfo.outputPath('tiling-three-speakers.png');
  await page.screenshot({ path: screenshot });
  await testInfo.attach('tiling-three-speakers', { path: screenshot, contentType: 'image/png' });
});
