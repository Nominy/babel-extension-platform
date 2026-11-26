import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import { test, expect } from '../../src/test.mjs';
import { ready, audioReady } from './native-helpers.mjs';

// Controlled model-output boundary, NOT an inference/model-quality test. Only
// synthetic PCM16 output is supplied; Helper owns capture, validation, mix worker,
// source replacement, native WebAudio decode and native transport throughout.
test.use({ extensions: ['helper'], scenario: 'baseline' });

async function inspect(page) {
  return page.evaluate(() => {
    const bindings = window.EnhancementHandoffRuntime.readBabelPlaybackBindings();
    if (!bindings?.isCurrent() || bindings.waves.length !== 2) throw new Error('Current native pair unavailable');
    const snapshot = window.__BABEL_E2E__.snapshot();
    return {
      state: window.__babelHelperAudioEnhancementBridge.getState(),
      annotations: snapshot.annotations,
      listening: snapshot.listening,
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
  await page.waitForFunction(() => Boolean(window.__babelHelperPlaybackBridge));
  const speedResult = await page.evaluate(() => new Promise((resolve, reject) => {
    const id = 'native-handoff-speed';
    const timeout = setTimeout(() => {
      window.removeEventListener('babel-helper-playback-response', response);
      reject(new Error('Helper speed acknowledgement timed out'));
    }, 12000);
    function response(event) {
      if (event.detail?.id !== id) return;
      clearTimeout(timeout);
      window.removeEventListener('babel-helper-playback-response', response);
      resolve(event.detail.result);
    }
    window.addEventListener('babel-helper-playback-response', response);
    window.dispatchEvent(new CustomEvent('babel-helper-playback-request', {
      detail: { id, operation: 'set-speed', payload: { speed: 1.25 } },
    }));
  }));
  expect(speedResult).toMatchObject({ ok: true, previousSpeed: 1, nextSpeed: 1.25 });
  await page.evaluate(() => {
    const bindings = window.EnhancementHandoffRuntime.readBabelPlaybackBindings();
    bindings.waves.forEach((wave, index) => {
      wave.pause(); wave.setVolume(index ? 0.65 : 0.45); wave.setMuted(index === 1);
    });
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
  }
  await page.getByRole('button', { name: 'Play all tracks', exact: true }).click();
  await expect.poll(async () => (await inspect(page)).tracks.every(track => !track.paused && track.time > 4.5)).toBe(true);
  await expect.poll(async () => (await inspect(page)).listening.percent).toBeGreaterThan(mixed.listening.percent);
  // Editor 23859's streaming player (nY) keeps one source: switching back to the original URL never releases it, so
  // there is no `emptied` phase any more. The latest seek is issued inside the switch instead: on the native pause
  // Helper's switch makes while playing, back to 2 s (behind the ~5 s pre-switch position it must not restore).
  await page.evaluate(async () => {
    const bindings = window.EnhancementHandoffRuntime.readBabelPlaybackBindings();
    window.enhancementHandoffSwitchSeek = false;
    bindings.waves[0].getMediaElement().addEventListener('pause', () => {
      window.enhancementHandoffSwitchSeek = true;
      window.EnhancementHandoffRuntime.readBabelPlaybackBindings().seekToTime(2);
    }, { once: true });
    await window.__babelHelperAudioEnhancementBridge.selectStrength(0);
  });
  expect(await page.evaluate(() => window.enhancementHandoffSwitchSeek)).toBe(true);
  await expect.poll(async () => {
    const current = await inspect(page);
    return current.state.status === 'ready' && current.state.strength === 0 &&
      current.tracks.every(track => !track.paused && track.time >= 2 && track.time < 4.4 && track.mediaTime >= 2 && track.mediaTime < 4.4);
  }).toBe(true);
  await page.evaluate(() => window.EnhancementHandoffRuntime.readBabelPlaybackBindings().waves.forEach(wave => wave.pause()));
  const restored = await inspect(page);
  expectPreserved(before, restored);
  for (const track of restored.tracks) {
    expect(track.time).toBeGreaterThanOrEqual(2);
    expect(track.time).toBeLessThan(4.5);
    expect(track.paused).toBe(true);
  }
  await expect(page.locator('[data-babel-helper-audio-enhancement]')).toHaveAttribute('aria-busy', 'false');
  await expect(page.locator('[role="alert"]').filter({ hasText: /ZipEnhancer|enhancement|audio source/i })).toHaveCount(0);
  const calls = (await babel.state()).calls;
  expect(calls.filter(call => /\/v1\/enhance|\/api\/draft|\/v1\/transcribe|openrouter|chat\/completions/.test(call.path || ''))).toEqual([]);
  const evidencePath = testInfo.outputPath('native-enhancement-handoff-evidence.json');
  await writeFile(evidencePath, JSON.stringify({
    boundary: 'synthetic PCM16 mono output; not model quality or inference',
    speedResult, before, mixed, restored,
  }, null, 2));
  await testInfo.attach('native-enhancement-handoff-evidence', { path: evidencePath, contentType: 'application/json' });
  await page.screenshot({ path: testInfo.outputPath('native-enhancement-handoff.png') });
});
