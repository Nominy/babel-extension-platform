import { test, expect } from '../../src/test.mjs';
import { build } from 'esbuild';
import { writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { nativeCapture } from '../../../../../../babel-helper-extension-repo/tests/fixtures/native-render-capture.mjs';
import { nativeFactorySource, nativeEditorModuleId, nativeWaveModuleId, nativeRegionsModuleId } from '../../../../../../babel-helper-extension-repo/tests/fixtures/native-factory-source.mjs';

// Deliberately not a full Split UI test: actual captured browser player/region
// classes plus the exact current callback, with controlled recording observers.
// No fake media, emitter, region, adapter response, transcript edit or live page.
test.use({ extensions: [], scenario: 'baseline' });
const workspace = fileURLToPath(new URL('../../../../../../', import.meta.url));
const ts = createRequire(new URL('../../../../../../babel-helper-extension-repo/package.json', import.meta.url))('typescript');

test('current leadership callback preserves real native active query and side effects', async ({ page }, testInfo) => {
  page.on('console', message => { if (message.type() === 'log' && message.text().startsWith('{"at":')) console.log(message.text()); });
  const capture = nativeCapture();
  const callback = capture.one(node => ts.isArrowFunction(node) && ts.isPropertyAssignment(node.parent) && node.parent.name.text === 'onTimeUpdate' && capture.hasMembers(node, 'recordTime', 'getRegions'));
  const callbackSource = callback.getText(capture.ast);
  const record = capture.member(callback, 'recordTime').parent;
  const leader = capture.one(node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'find' && capture.hasMembers(node, 'isPlaying'), callback);
  const table = capture.one(node => ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && ts.isIdentifier(node.argumentExpression), leader).expression;
  // The React Compiler hoists the region eligibility predicate (`.filter(uJ)`) to a module function (2026-12-09).
  const filter = capture.one(node => ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'filter' && node.arguments.length === 1 && ts.isIdentifier(node.arguments[0]), callback);
  const predicate = capture.one(node => ts.isFunctionDeclaration(node) && node.name?.text === filter.arguments[0].text && node.parameters.length === 1);
  const predicateSource = predicate.getText(capture.ast);
  const excluded = capture.one(node => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken && ts.isPropertyAccessExpression(node.left) && node.left.name.text === 'id', predicate);
  const exclusion = capture.one(node => ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.ExclamationToken && ts.isCallExpression(node.operand) && ts.isIdentifier(node.operand.expression), predicate).operand;
  const active = capture.one(node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 2 && ts.isPropertyAccessExpression(node.arguments[0]) && node.arguments[0].name.text === 'id', callback);
  const loop = capture.one(node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.arguments.length === 5 && ts.isPropertyAccessExpression(node.arguments[4]) && node.arguments[4].name.text === 'playFromTime', callback);
  const callbackBindings = Object.fromEntries([
    [record.arguments[0].expression, 'track'], [leader.expression.expression, 'trackIds'], [table, 'registry'],
    [capture.member(callback, 'update').expression, 'clock'], [record.expression.expression, 'coverage'],
    [excluded.right, 'loopId'], [exclusion.expression, 'exclude'], [active.expression, 'active'], [loop.expression, 'loop'],
    [loop.arguments[4].expression, 'transport'],
  ].map(([reference, role]) => [reference.getText(capture.ast), role]));
  const nativeIds = { wave: String(nativeWaveModuleId), regions: String(nativeRegionsModuleId) };
  const factories = Object.fromEntries(Object.values(nativeIds).map(id => [id, nativeFactorySource(Number(id))]));
  const bundled = await build({ entryPoints: [`${workspace}/babel-helper-extension-repo/src/content/native-render-wave.ts`], bundle: true, write: false, format: 'iife', globalName: 'WaveQueryProduct', platform: 'browser' });
  await page.addScriptTag({ content: bundled.outputFiles[0].text });
  await page.evaluate(({ factories, nativeIds, callbackSource, predicateSource, callbackBindings }) => {
    document.body.style.cssText = 'font:16px system-ui;background:#fafafa;color:#222;margin:24px';
    document.querySelector('#root').innerHTML = '<h1>Current native active-query browser smoke</h1><p>Real captured WaveSurfer + regions. Controlled observers, not the Split editor UI.</p><button id="run-native-smoke">Run native playback comparison</button><pre id="native-result">Ready</pre><section id="waves"></section>';
    const load = id => {
      const exports = {};
      const require = dependency => { throw new Error(`Unexpected native dependency ${dependency}`); };
      require.d = (target, entries) => { for (const [key, get] of Object.entries(entries)) Object.defineProperty(target, key, { get }); };
      new Function(`return (${factories[id]})`)()({}, exports, require);
      // Each captured module has exactly one (minified-name) export: the WaveSurfer / Regions class.
      const names = Object.getOwnPropertyNames(exports);
      if (names.length !== 1) throw new Error(`Native module ${id} exports ${names.join(', ')}; expected exactly one class`);
      return exports[names[0]];
    };
    const NativeWave = load(nativeIds.wave), NativeRegions = load(nativeIds.regions);
    const notices = [], adapters = WaveQueryProduct.createNativeWaveAdapters(value => notices.push(value));
    const worlds = [], errors = [];
    // Valid PCM16 media consumed by the real HTMLAudioElement decoder/player.
    const duration = 12, sampleRate = 8000, samples = duration * sampleRate;
    const pcm = new ArrayBuffer(44 + samples * 2), view = new DataView(pcm);
    const ascii = (offset, value) => [...value].forEach((character, index) => view.setUint8(offset + index, character.charCodeAt(0)));
    ascii(0, 'RIFF'); view.setUint32(4, pcm.byteLength - 8, true); ascii(8, 'WAVE'); ascii(12, 'fmt ');
    view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); ascii(36, 'data'); view.setUint32(40, samples * 2, true);
    const audioURL = URL.createObjectURL(new Blob([pcm], { type: 'audio/wav' }));
    const progress = (phase, detail = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), phase, ...detail }));
    const construct = async (label, adapter) => {
      const registry = {}, trackIDs = ['speaker-1', 'speaker-2'], effects = [], counters = { exclusions: 0 }, originals = [], handlersById = {};
      const Regions = adapter ? adapter.adaptImport({ Z: NativeRegions }).Z : NativeRegions;
      const Wave = adapter ? adapter.adaptImport({ Z: NativeWave }).Z : NativeWave;
      // Fixture glue only. All player/region construction and event dispatch are
      // native. As in Babel's compiled wave creation, ticks reach the handlers through
      // `e=>n?.onTimeUpdate?.(e)`; adaptCallback owns the track initializer that passes them.
      function createTrack(track, container, handlers) {
        handlersById[track.id] = handlers; originals.push(handlers.onTimeUpdate);
        const regions = Regions.create();
        const wavesurfer = Wave.create({ container, height: 76, waveColor: '#2680b5', progressColor: '#143e70', backend: 'MediaElement', url: audioURL, plugins: [regions] });
        wavesurfer.on('ready', () => handlers.onReady());
        wavesurfer.on('timeupdate', time=>handlers?.onTimeUpdate?.(time));
        wavesurfer.on('error', error => errors.push(error.message));
        return { wavesurfer: wavesurfer, plugins: { regions: regions } };
      }
      for (const id of trackIDs) {
        const host = document.createElement('div'); host.innerHTML = `<h3>${label}: ${id}</h3>`;
        document.querySelector('#waves').appendChild(host);
        const values = {
          track: { id }, trackIds: trackIDs, registry,
          clock: { update: time => effects.push(['clock', time]) },
          transport: { playFromTime: time => registry[id].wavesurfer.setTime(time) },
          coverage: { recordTime: (...args) => effects.push(['coverage', ...args]) }, loopId: 'loop',
          exclude: regionID => { counters.exclusions++; return regionID.startsWith('overlay-'); },
          active: (...args) => effects.push(['active', ...args]),
          loop: (...args) => effects.push(['loop', ...args.slice(0, 4), args[4] === values.transport.playFromTime])
        };
        const scope = Object.fromEntries(Object.entries(callbackBindings).map(([binding, role]) => [binding, values[role]]));
        let ready;
        const loaded = new Promise(resolve => { ready = resolve; });
        // Babel's track initializer passes `{ ..., onTimeUpdate: <captured callback> }` to its wave creation;
        // the captured module-level eligibility predicate shares the callback's free bindings.
        const nativeInit = new Function(...Object.keys(scope), 'createTrack', 'host', 'ready',
          `${predicateSource}\nreturn initTrack => createTrack(initTrack, host, { onReady: ready, onTimeUpdate: ${callbackSource} })`)(...Object.values(scope), createTrack, host, ready);
        const result = (adapter ? adapter.adaptCallback(nativeInit) : nativeInit)({ id }); registry[id] = result;
        await loaded;
        const add = (regionID, start, end) => result.plugins.regions.addRegion({ id: regionID, start, end, drag: false, resize: false, color: '#56a5b333' });
        add('first', 0, 1); add('overlap', 0.5, 1.5); add('next', 1, 2); add('zero', 2, 2);
        add('loop', 0, 12); add('overlay-cover', 0, 12);
        for (let index = 0; index < 80; index++) add(`far-${index}`, 3 + index / 100, 4 + index / 100);
        add('tail', 7, 8); add('overlay-after-tail', 9, 10);
        progress('native-track-ready', { world: label, track: id, regions: result.plugins.regions.getRegions().length });
      }
      const world = { label, registry, trackIDs, effects, counters, originals, handlersById };
      worlds.push(world); return world;
    };
    const sample = (world, phase, track, time) => {
      world.effects.length = 0; world.counters.exclusions = 0;
      world.registry[track].wavesurfer.setTime(time);
      return { phase, track, time, effects: world.effects.slice(), exclusions: world.counters.exclusions,
        filterRestored: !Object.hasOwn(world.registry[track].plugins.regions.regions, 'filter') };
    };
    document.querySelector('#run-native-smoke').addEventListener('click', async () => {
      try {
        progress('constructing-real-native-worlds');
        const native = await construct('Native control', null), adapted = await construct('AST adapter', adapters);
        const cases = [], collect = (phase, times) => {
          for (const track of native.trackIDs) for (const time of times) {
            const control = sample(native, phase, track, time), actual = sample(adapted, phase, track, time);
            cases.push({ control, actual });
          }
          progress('comparison-phase-complete', { phase, cases: cases.length });
        };
        collect('paused-first-track-leads', [0.25, 0.75, 1, 1.5, 2, 2.5, 7.5, 8, 8.01, 10]);
        // Still inside the trusted browser click activation: use real play/pause,
        // not an isPlaying stub or synthetic event to assert leadership behavior.
        await Promise.all(worlds.map(world => world.registry['speaker-2'].wavesurfer.play()));
        collect('second-track-playing', [0.75, 1.5, 8]);
        await Promise.all(worlds.map(world => world.registry['speaker-1'].wavesurfer.play()));
        collect('both-playing-first-track-leads', [0.25, 1, 8]);
        for (const world of worlds) for (const track of world.trackIDs) world.registry[track].wavesurfer.pause();
        adapters.release();
        const cleanup = adapted.trackIDs.map((id, index) => ({ track: id, callbackRestored: adapted.handlersById[id].onTimeUpdate === adapted.originals[index], filterRestored: !Object.hasOwn(adapted.registry[id].plugins.regions.regions, 'filter') }));
        const released = { control: sample(native, 'released-native-delegation', 'speaker-1', 8), actual: sample(adapted, 'released-native-delegation', 'speaker-1', 8) };
        window.nativeWaveEvidence = { state: 'observed', cases, released, cleanup, notices, errors, nativeMedia: worlds.flatMap(world => world.trackIDs.map(track => ({ world: world.label, track, htmlAudio: world.registry[track].wavesurfer.getMediaElement() instanceof HTMLAudioElement, duration: world.registry[track].wavesurfer.getDuration() }))) };
        document.querySelector('#native-result').textContent = JSON.stringify({ cases: cases.length, notices, cleanup, errors }, null, 2);
        progress('native-comparison-observed', { cases: cases.length });
      } catch (error) {
        window.nativeWaveEvidence = { state: 'failed', error: error.stack || error.message, notices, errors };
        document.querySelector('#native-result').textContent = window.nativeWaveEvidence.error;
      } finally {
        // Keep real rendered waves for the screenshot, but stop every real timer.
        for (const world of worlds) for (const track of world.trackIDs) world.registry[track].wavesurfer.pause();
      }
    }, { once: true });
    window.disposeNativeWaveSmoke = () => { adapters.release(); for (const world of worlds) for (const track of world.trackIDs) world.registry[track].wavesurfer.destroy(); URL.revokeObjectURL(audioURL); };
  }, { factories, nativeIds, callbackSource, predicateSource, callbackBindings });
  let evidence;
  try {
    await test.step('real media, region queries, leadership and callback side effects', async () => {
      await page.locator('#run-native-smoke').click();
      await expect.poll(() => page.evaluate(() => window.nativeWaveEvidence?.state), { timeout: 35_000 }).toMatch(/observed|failed/);
      evidence = await page.evaluate(() => window.nativeWaveEvidence);
      expect(evidence.state, evidence.error).toBe('observed');
      expect(evidence.errors).toEqual([]);
      expect(evidence.notices).toContainEqual({ boundary: 'wave-active-query', state: 'installed' });
      expect(evidence.notices.some(notice => notice.boundary === 'wave-active-query' && notice.state === 'unsupported')).toBe(false);
      expect(evidence.nativeMedia).toHaveLength(4);
      for (const media of evidence.nativeMedia) { expect(media.htmlAudio).toBe(true); expect(media.duration).toBe(12); }
      expect(evidence.cases).toHaveLength(32);
      const expected = new Map([[0.25, 'first'], [0.75, 'first'], [1, 'overlap'], [1.5, 'next'], [2, null], [2.5, null], [7.5, 'tail'], [8, 'tail'], [8.01, null], [10, null]]);
      for (const { control, actual } of evidence.cases) {
        expect(actual.effects, `${actual.phase}/${actual.track}/${actual.time}`).toEqual(control.effects);
        expect(actual.filterRestored).toBe(true);
        expect(actual.effects.filter(effect => effect[0] === 'active').every(effect => effect[2] === expected.get(actual.time))).toBe(true);
        expect(actual.effects.some(effect => effect[0] === 'active')).toBe(true);
        const leader = actual.phase === 'second-track-playing' ? 'speaker-2' : 'speaker-1';
        expect(actual.effects.some(effect => effect[0] === 'clock')).toBe(actual.track === leader);
        expect(actual.effects.some(effect => effect[0] === 'coverage')).toBe(true);
        expect(actual.effects.some(effect => effect[0] === 'loop' && effect[5] === true)).toBe(true);
        expect(actual.exclusions).toBeLessThan(control.exclusions);
      }
      expect(evidence.cleanup.every(item => item.callbackRestored && item.filterRestored)).toBe(true);
      expect(evidence.released.actual.effects).toEqual(evidence.released.control.effects);
      expect(evidence.released.actual.exclusions).toBe(evidence.released.control.exclusions);
      evidence.state = 'passed';
    });
  } finally {
    const screenshot = testInfo.outputPath('current-native-active-query.png');
    await page.screenshot({ path: screenshot, fullPage: true });
    await testInfo.attach('current-native-active-query', { path: screenshot, contentType: 'image/png' });
    evidence ||= await page.evaluate(() => window.nativeWaveEvidence || { state: 'incomplete' });
    const artifact = testInfo.outputPath('current-native-active-query.json');
    await writeFile(artifact, JSON.stringify({ ...evidence, editorModuleId: nativeEditorModuleId, callbackSHA256: createHash('sha256').update(callbackSource).digest('hex'), predicateSHA256: createHash('sha256').update(predicateSource).digest('hex'), factorySHA256: Object.fromEntries(Object.entries(factories).map(([id, source]) => [id, createHash('sha256').update(source).digest('hex')])), limitations: ['Controlled native track-construction glue and side-effect observers, not the complete current React hook or Split UI.', 'Real HTMLAudioElement, captured player and regions execute in provisioned isolated Chromium; no borrowed page or transcript mutation.', 'Product adapter is bundled from current source; unpacked-extension injection and live feature acceptance are not covered.'] }, null, 2));
    await testInfo.attach('current-native-active-query-evidence', { path: artifact, contentType: 'application/json' });
    await page.evaluate(() => window.disposeNativeWaveSmoke());
  }
});
