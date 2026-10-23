import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { test, expect } from '../../src/test.mjs';
import { ready, audioReady } from './native-helpers.mjs';

// Controlled model-output boundary, NOT an inference/model-quality test. Only
// synthetic PCM16 output is supplied; Helper owns capture, validation, mix worker,
// source replacement, HTMLAudioElement decode and native transport throughout.
test.use({ extensions: ['helper'], scenario: 'baseline' });

async function inspect(page) {
  return page.evaluate(() => {
    const bindings = window.EnhancementHandoffRuntime.readBabelPlaybackBindings();
    if (!bindings?.isCurrent() || bindings.waves.length !== 2) throw new Error('Current native pair unavailable');
    const snapshot = window.__BABEL_E2E__.snapshot();
    return {
      state: window.__babelHelperAudioEnhancementBridge.getState(),
      annotations: snapshot.annotations,
      regions: snapshot.audio.tracks.map(track => ({ id: track.id, regions: track.regions })),
      tracks: bindings.waves.map(wave => {
        const media = wave.getMediaElement();
        return { time: wave.getCurrentTime(), mediaTime: media.currentTime,
          paused: media.paused, rate: media.playbackRate, volume: media.volume,
          muted: media.muted, readyState: media.readyState,
          frames: wave.getDecodedData()?.length, sampleRate: wave.getDecodedData()?.sampleRate };
      }),
    };
  });
}

function selection(snapshot) {
  return snapshot.tracks.map(({ rate, volume, muted }) => ({ rate, volume, muted }));
}

function expectPreserved(before, after) {
  expect(after.annotations).toEqual(before.annotations);
  expect(after.regions).toEqual(before.regions);
  expect(selection(after)).toEqual(selection(before));
  expect(after.tracks.map(({ frames, sampleRate }) => ({ frames, sampleRate })))
    .toEqual(before.tracks.map(({ frames, sampleRate }) => ({ frames, sampleRate })));
}

test('native enhancement handoff retains paused position and latest metadata-empty playing seek (controlled output, no inference)', async ({ page, babel }, testInfo) => {
  await babel.setExtensionSettings('helper', { zipEnhancer: { autoGenerate: false } });
  await page.reload();
  await ready(page);
  await audioReady(page);
  await page.waitForFunction(() => Boolean(window.__babelHelperAudioEnhancementBridge));
  const bundle = await build({
    entryPoints: [fileURLToPath(import.meta.resolve('@nominy/babel-babel-runtime'))],
    bundle: true, write: false, format: 'iife', globalName: 'EnhancementHandoffRuntime',
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  // These are production patches on actual native waves, not replacements made
  // by this spec. Own media descriptors distinguish Helper from native defaults.
  const ownership = await page.evaluate(() => {
    const bindings = window.EnhancementHandoffRuntime.readBabelPlaybackBindings();
    if (!bindings?.seekToTime || !bindings.setSpeed) throw new Error('Native transport APIs unavailable');
    return bindings.waves.map(wave => {
      const media = wave.getMediaElement();
      return {
        htmlAudio: media instanceof HTMLAudioElement,
        setSrc: Object.hasOwn(wave, 'setSrc'), setTime: Object.hasOwn(wave, 'setTime'),
        currentTime: Boolean(Object.getOwnPropertyDescriptor(media, 'currentTime')?.set),
        src: Boolean(Object.getOwnPropertyDescriptor(media, 'src')?.set),
        volumeApi: typeof wave.setVolume, muteApi: typeof wave.setMuted,
      };
    });
  });
  expect(ownership).toEqual(Array.from({ length: 2 }, () => ({
    htmlAudio: true, setSrc: true, setTime: true, currentTime: true, src: true,
    volumeApi: 'function', muteApi: 'function',
  })));
  await page.evaluate(() => {
    const bindings = window.EnhancementHandoffRuntime.readBabelPlaybackBindings();
    bindings.waves.forEach((wave, index) => {
      wave.pause(); wave.setVolume(index ? 0.65 : 0.45); wave.setMuted(index === 1);
    });
    bindings.setSpeed('1.25');
    bindings.seekToTime(4.5);
  });
  await expect.poll(async () => (await inspect(page)).tracks.every(track =>
    track.paused && Math.abs(track.time - 4.5) < 0.05 && track.rate === 1.25)).toBe(true);
  const before = await inspect(page);
  expect(before.annotations.map(annotation => annotation.id).sort()).toEqual(['row-1', 'row-2', 'row-3', 'row-4']);
  await page.evaluate(async () => {
    const bridge = window.__babelHelperAudioEnhancementBridge;
    // Listen BEFORE generate: it posts descriptors asynchronously. Direct generate
    // deliberately bypasses isolated-world UI generationRequested / Gold broker.
    const sources = new Promise(resolve => {
      const listener = event => {
        if (event.source !== window || event.data?.source !== 'babel-helper-audio-enhancement-event' ||
            event.data.type !== 'sources-ready') return;
        window.removeEventListener('message', listener);
        resolve(event.data);
      };
      window.addEventListener('message', listener);
    });
    await bridge.generate();
    const { sessionId, taskId, tracks } = await sources;
    const hash = async bytes => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)),
      byte => byte.toString(16).padStart(2, '0')).join('');
    const outputs = await Promise.all(tracks.map(async (track, lane) => {
      const bytes = new ArrayBuffer(44 + track.frameCount * 2);
      const view = new DataView(bytes);
      const tag = (offset, value) => [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));
      tag(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); tag(8, 'WAVE');
      tag(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
      view.setUint16(22, 1, true); view.setUint32(24, track.sampleRate, true);
      view.setUint32(28, track.sampleRate * 2, true); view.setUint16(32, 2, true);
      view.setUint16(34, 16, true); tag(36, 'data'); view.setUint32(40, track.frameCount * 2, true);
      for (let frame = 0; frame < track.frameCount; frame++) {
        view.setInt16(44 + frame * 2, Math.round(0.025 * 32767 * Math.sin(2 * Math.PI * (220 + lane * 110) * frame / track.sampleRate)), true);
      }
      return { ...track, mimeType: 'audio/wav', wavSha256: await hash(bytes),
        totalBytes: bytes.byteLength, chunkCount: Math.ceil(bytes.byteLength / (512 * 1024)), bytes };
    }));
    window.postMessage({ source: 'babel-helper-audio-enhancement-command', type: 'install', sessionId, taskId,
      variantKey: await hash(new TextEncoder().encode('native-handoff-controlled-pcm16-v1')),
      model: 'isolated-output-fixture', cacheStatus: 'unavailable', tracks: outputs }, window.location.origin);
  });
  await expect.poll(async () => {
    const { state } = await inspect(page);
    return { status: state.status, strength: state.strength };
  }).toEqual({ status: 'ready', strength: 90 });
  const mixed = await inspect(page);
  expectPreserved(before, mixed);
  for (const track of mixed.tracks) {
    expect(track.paused).toBe(true);
    expect(track.time).toBeCloseTo(4.5, 1);
    expect(track.mediaTime).toBeCloseTo(4.5, 1);
    expect(track.readyState).toBeGreaterThanOrEqual(2);
  }
  await page.getByRole('button', { name: 'Play all tracks', exact: true }).click();
  await expect.poll(async () => (await inspect(page)).tracks.every(track => !track.paused && track.time > 4.5)).toBe(true);
  await page.evaluate(async () => {
    const bindings = window.EnhancementHandoffRuntime.readBabelPlaybackBindings();
    window.enhancementHandoffEmptySeek = { fired: false, readyState: null };
    bindings.waves[0].getMediaElement().addEventListener('emptied', () => {
      window.enhancementHandoffEmptySeek = {
        fired: true, readyState: bindings.waves[0].getMediaElement().readyState,
      };
      window.EnhancementHandoffRuntime.readBabelPlaybackBindings().seekToTime(6.25);
    }, { once: true });
    await window.__babelHelperAudioEnhancementBridge.selectStrength(0);
  });
  expect(await page.evaluate(() => window.enhancementHandoffEmptySeek)).toEqual({ fired: true, readyState: 0 });
  await expect.poll(async () => {
    const current = await inspect(page);
    return current.state.status === 'ready' && current.state.strength === 0 &&
      current.tracks.every(track => !track.paused && track.time >= 6.2 && track.mediaTime >= 6.2);
  }).toBe(true);
  await page.evaluate(() => window.EnhancementHandoffRuntime.readBabelPlaybackBindings().waves.forEach(wave => wave.pause()));
  const restored = await inspect(page);
  expectPreserved(before, restored);
  for (const track of restored.tracks) {
    expect(track.time).toBeGreaterThanOrEqual(6.2);
    expect(track.time).toBeLessThan(9);
    expect(track.paused).toBe(true);
  }
  await expect(page.locator('[data-babel-helper-audio-enhancement]')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('[role="alert"]').filter({ hasText: /ZipEnhancer|enhancement|audio source/i })).toHaveCount(0);
  const calls = (await babel.state()).calls;
  expect(calls.filter(call => /\/v1\/enhance|\/api\/draft|\/v1\/transcribe|openrouter|chat\/completions/.test(call.path || ''))).toEqual([]);
  const evidencePath = testInfo.outputPath('native-enhancement-handoff-evidence.json');
  await writeFile(evidencePath, JSON.stringify({
    boundary: 'synthetic PCM16 mono output; not model quality or inference',
    ownership, before, mixed, restored,
  }, null, 2));
  await testInfo.attach('native-enhancement-handoff-evidence', { path: evidencePath, contentType: 'application/json' });
  await page.screenshot({ path: testInfo.outputPath('native-enhancement-handoff.png') });
});
