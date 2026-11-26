import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';
import { startScenarioServer } from '../src/server.mjs';
import { createHash } from 'node:crypto';
import { makeWav, transcriptionDiff } from '../src/scenarios.mjs';

function rawRequest(baseURL, target, body, origin) {
  const url = new URL(baseURL);
  const bytes = body === undefined ? null : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const req = request({
      hostname: url.hostname,
      port: url.port,
      method: bytes ? 'POST' : 'GET',
      // Pass the raw HTTP target: new URL(target, baseURL) would normalize away the attack.
      path: target,
      headers: {
        ...(bytes ? { 'Content-Type': 'application/json', 'Content-Length': bytes.length } : {}),
        ...(origin ? { Origin: origin } : {}),
      },
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => {
        resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Local control request timed out')));
    req.end(bytes ?? undefined);
  });
}

test('current diff metrics count actual tag and punctuation edits without counting tag interiors', () => {
  const action = (id, content) => ({
    actionId: id, actionLevel: 1,
    transcriptionChunkProcessedRecordings: [{ speaker: 1, processedRecordingId: 'speaker-1' }],
    annotations: [{ id: 'row', processedRecordingId: 'speaker-1', content, startTimeInSeconds: 0, endTimeInSeconds: 2 }]
  });
  const reference = action('reference', 'Привет, [смех?!] мир.');
  const current = action('current', 'Привет! [шум.] мир?');
  const original = structuredClone({ reference, current });
  const result = transcriptionDiff(reference, current);
  assert.equal(result.totalTagSubstitutions, 1);
  assert.equal(result.totalTagInsertions, 0);
  assert.equal(result.totalTagDeletions, 0);
  assert.equal(result.tagErrorRate, 1);
  assert.deepEqual(result.punctuation, {
    substitutions: 2, insertions: 0, deletions: 0, referenceCount: 2, rate: 1
  });
  const added = transcriptionDiff(action('reference', 'слово'), action('current', 'слово! [смех]'));
  assert.equal(added.totalTagInsertions, 1);
  assert.equal(added.tagErrorRate, null);
  assert.deepEqual(added.punctuation, {
    substitutions: 0, insertions: 1, deletions: 0, referenceCount: 0, rate: null
  });
  assert.deepEqual({ reference, current }, original);
});

test('normal Node control works while authority and backslash targets cannot mutate scenario state', async (t) => {
  const server = await startScenarioServer();
  t.after(() => server.close());

  const reset = await rawRequest(server.url, '/__e2e__/reset', { scenario: 'readonly' });
  assert.equal(reset.status, 200);
  assert.equal(JSON.parse(reset.body).scenario, 'readonly');
  const controls = { routes: { '/audio/speaker-1.wav': { delayMs: 25, times: 1 } } };
  const controlled = await rawRequest(server.url, '/__e2e__/control', controls);
  assert.equal(controlled.status, 200);
  assert.deepEqual(JSON.parse(controlled.body).controls.routes, controls.routes);
  const before = JSON.parse((await rawRequest(server.url, '/__e2e__/state')).body);

  const attacks = [
    ['//ignored/__e2e__/control', { routes: {} }],
    ['//ignored/__e2e__/reset', { scenario: 'empty' }],
    ['/\\ignored/__e2e__/control', { routes: {} }],
    ['\\\\ignored\\__e2e__\\reset', { scenario: 'empty' }],
    ['http://ignored/__e2e__/reset', { scenario: 'empty' }],
  ];
  for (const [target, body] of attacks) {
    const response = await rawRequest(server.url, target, body, 'http://127.0.0.1:5173');
    assert.equal(response.status, 400, `raw request target must be rejected: ${target}`);
    assert.deepEqual(JSON.parse((await rawRequest(server.url, '/__e2e__/state')).body), before, `rejected target must not alter state: ${target}`);
  }

  const cleared = await rawRequest(server.url, '/__e2e__/control', { routes: {} });
  assert.equal(cleared.status, 200);
  const clearedState = JSON.parse(cleared.body);
  assert.deepEqual(clearedState.controls.routes, {});
  assert.equal(clearedState.scenario, 'readonly');
});

test('chunk audio lookup returns playable scenario audio and rejects recordings outside the requested action', async (t) => {
  const server = await startScenarioServer();
  t.after(() => server.close());
  const reset = await rawRequest(server.url, '/__e2e__/reset', {
    scenario: 'baseline',
    overrides: { referenceAction: { transcriptionChunkProcessedRecordings: [] } },
  });
  const state = JSON.parse(reset.body);
  const query = (reviewActionId, chunkedProcessedRecordingIds) => rawRequest(server.url,
    '/api/trpc/transcriptions.getPresignedChunkUrls?input=' + encodeURIComponent(JSON.stringify({
      json: { reviewActionId, chunkedProcessedRecordingIds },
    })));
  const recording = state.action.transcriptionChunkProcessedRecordings[0];
  const resolved = await query(state.action.actionId, [recording.chunkedProcessedRecordingId]);
  assert.equal(resolved.status, 200);
  const urls = JSON.parse(resolved.body).result.data.json;
  assert.deepEqual(urls, { [recording.chunkedProcessedRecordingId]: recording.processedRecordingUrl });
  const audio = await fetch(urls[recording.chunkedProcessedRecordingId]);
  assert.equal(audio.status, 200);
  const bytes = Buffer.from(await audio.arrayBuffer());
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.toString('ascii', 8, 12), 'WAVE');
  assert.equal((await query(state.referenceAction.actionId, [recording.chunkedProcessedRecordingId])).status, 404);
  assert.equal((await query(state.action.actionId, ['missing-recording'])).status, 404);
  assert.equal((await query('missing-action', [recording.chunkedProcessedRecordingId])).status, 404);
  assert.equal((await query(state.action.actionId, 'not-an-array')).status, 400);
});

test('project style guide returns renderable local content, typed dates and owned media without changing task data', async (t) => {
  const server = await startScenarioServer();
  t.after(() => server.close());
  const state = JSON.parse((await rawRequest(server.url, '/__e2e__/reset', { scenario: 'baseline' })).body);
  const query = projectId => rawRequest(server.url, '/api/trpc/project.getProjectStyleGuide?input='
    + encodeURIComponent(JSON.stringify({ json: { projectId } })));
  const response = await query(state.project.projectId);
  assert.equal(response.status, 200);
  const { json: guide, meta } = JSON.parse(response.body).result.data;
  assert.match(guide.content, /## 1\. Turn boundaries/);
  assert.match(guide.content, /\| Spoken greeting \|/);
  assert.match(guide.content, /!\[.+\]\(asset:\/\/turn-boundaries\)/);
  assert.deepEqual(meta.values.createdAt, ['Date']);
  assert.equal(new Date(guide.createdAt).toISOString(), state.projectStyleGuide.createdAt);
  const mediaUrl = new URL(guide.mediaUrls['turn-boundaries']);
  assert.equal(mediaUrl.origin, server.url);
  const media = await fetch(mediaUrl);
  assert.equal(media.status, 200);
  assert.equal(media.headers.get('content-type'), 'image/svg+xml');
  assert.match(await media.text(), /<svg[\s\S]*Speaker turn[\s\S]*<\/svg>/);
  assert.equal((await query('another-project')).status, 404);
  assert.equal((await query(undefined)).status, 400);
  const after = JSON.parse((await rawRequest(server.url, '/__e2e__/state')).body);
  assert.deepEqual(after.action, state.action);
  assert.equal(after.revision, state.revision);
  assert.deepEqual(after.events, state.events);

  await rawRequest(server.url, '/__e2e__/reset', { scenario: 'baseline', overrides: { projectStyleGuide: null } });
  assert.equal(JSON.parse((await query(state.project.projectId)).body).result.data.json, null);
  await rawRequest(server.url, '/__e2e__/control', {
    procedures: { 'project.getProjectStyleGuide': { error: { status: 503, message: 'Guide unavailable' } } },
  });
  const failed = await query(state.project.projectId);
  assert.equal(failed.status, 503);
  assert.equal(JSON.parse(failed.body).error.json.message, 'Guide unavailable');
});

test('Helper diagnostics reports are accepted with 204 for Helper\'s extension origin and recorded for specs', async (t) => {
  const server = await startScenarioServer();
  t.after(() => server.close());
  const origin = 'chrome-extension://dldjgploldmldipplklepcpjdjhehald';
  const post = body => fetch(`${server.url}/api/helper/diagnostics`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, body: JSON.stringify(body)
  });
  const report = { schema: 'babel-helper-diagnostics-v1', helperVersion: '1.0.320', goldVersion: null, browserMajor: 142,
    checks: [{ id: 'timestamps', status: 'failed', reason: 'gold-missing' }] };
  const accepted = await post(report);
  assert.equal(accepted.status, 204);
  assert.equal(accepted.headers.get('access-control-allow-origin'), origin);
  assert.equal((await post({ ...report, schema: 'other' })).status, 400);
  const { calls } = JSON.parse((await rawRequest(server.url, '/__e2e__/state')).body);
  const recorded = calls.filter(call => call.path === '/api/helper/diagnostics');
  assert.deepEqual(recorded.map(({ body, outcome }) => ({ body, outcome })), [
    { body: report, outcome: 'success' }, { body: { ...report, schema: 'other' }, outcome: 'error' }]);
});

test('enhancement fixture verifies Original bytes, returns same-clock PCM and protects queue ownership', async (t) => {
  const server = await startScenarioServer();
  t.after(() => server.close());
  const audio = { duration: 1, sampleRate: 16000, voicedWindows: { 'speaker-1': [[0, 1]], 'speaker-2': [[0, 1]] } };
  const sources = [1, 2].map(speaker => makeWav(speaker, audio));
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');
  const payload = { taskId: 'synthetic-enhancement-task', model: { id: 'e2e-model', sha256: 'a'.repeat(64) },
    tracks: sources.map((bytes, index) => ({ trackId: `speaker-${index + 1}`, speakerKey: `speaker-${index + 1}`,
      trackLabel: `Speaker ${index + 1}`, fieldName: `audio:${index + 1}`, sourceSha256: hash(bytes),
      sampleRate: audio.sampleRate, frameCount: audio.sampleRate })) };
  const requestBody = (data = payload, lanes = sources) => {
    const form = new FormData();
    form.append('payload', JSON.stringify(data));
    lanes.forEach((bytes, index) => form.append(`audio:${index + 1}`, new Blob([bytes], { type: 'audio/wav' }), `${index + 1}.wav`));
    return form;
  };
  const owner = `Bearer ${'a'.repeat(43)}`;
  const endpoint = `${server.url}/v1/enhance`;
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { 'X-Babel-Request-Id': 'denied' }, body: requestBody() })).status, 401);
  const response = await fetch(endpoint, { method: 'POST', headers: { Authorization: owner, 'X-Babel-Request-Id': 'enhance' }, body: requestBody() });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-babel-e2e-inference'), 'placeholder');
  const form = await response.formData();
  const result = JSON.parse(form.get('result'));
  assert.equal(result.taskId, payload.taskId);
  for (const [index, track] of result.tracks.entries()) {
    const bytes = Buffer.from(await form.get(`audio:${index + 1}`).arrayBuffer());
    assert.equal(track.wavSha256, hash(bytes));
    assert.equal(track.sourceSha256, hash(sources[index]));
    assert.equal(track.sampleRate, audio.sampleRate);
    assert.equal(track.frameCount, audio.sampleRate);
    assert.equal(bytes.length, 44 + audio.sampleRate * 2);
    for (const frame of [101, 1001, 2001]) {
      assert.equal(bytes.readInt16LE(44 + frame * 2), Math.round(sources[index].readInt16LE(44 + frame * 2) / 2));
    }
  }
  assert.equal((await fetch(`${server.url}/v1/queue/enhance`)).status, 403);
  const status = await fetch(`${server.url}/v1/queue/enhance`, { headers: { Authorization: owner } });
  assert.equal((await status.json()).status, 'completed');
  // Every speaker lane, not a pair: audio:1 … audio:N in lane order, and the queue reports the last lane.
  const lanePayload = lanes => ({ ...payload, tracks: lanes.map((bytes, index) => ({ ...payload.tracks[0],
    trackId: `speaker-${index + 1}`, speakerKey: `speaker-${index + 1}`, trackLabel: `Speaker ${index + 1}`,
    fieldName: `audio:${index + 1}`, sourceSha256: hash(bytes) })) });
  const three = [1, 2, 3].map(speaker => makeWav(speaker, audio));
  const threeResponse = await fetch(endpoint, { method: 'POST', headers: { Authorization: owner, 'X-Babel-Request-Id': 'enhance-three' },
    body: requestBody(lanePayload(three), three) });
  assert.equal(threeResponse.status, 200);
  const threeForm = await threeResponse.formData();
  assert.deepEqual([...threeForm.keys()], ['result', 'audio:1', 'audio:2', 'audio:3']);
  assert.deepEqual(JSON.parse(threeForm.get('result')).tracks.map(track => track.trackId), ['speaker-1', 'speaker-2', 'speaker-3']);
  const threeStatus = await (await fetch(`${server.url}/v1/queue/enhance-three`, { headers: { Authorization: owner } })).json();
  assert.deepEqual([threeStatus.progress.trackId, threeStatus.progress.trackIndex, threeStatus.progress.trackCount], ['speaker-3', 2, 3]);
  // A missing lane or more than eight lanes are refused, never truncated.
  const nine = Array.from({ length: 9 }, (_, index) => makeWav(index + 1, audio));
  for (const [requestId, body] of [['missing-lane', requestBody(lanePayload(three), three.slice(0, 2))], ['nine-lanes', requestBody(lanePayload(nine), nine)]]) {
    assert.equal((await fetch(endpoint, { method: 'POST', headers: { Authorization: owner, 'X-Babel-Request-Id': requestId }, body })).status, 400);
  }
  const corrupt = structuredClone(payload);
  corrupt.tracks[0].sourceSha256 = '0'.repeat(64);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { Authorization: owner, 'X-Babel-Request-Id': 'corrupt' }, body: requestBody(corrupt) })).status, 400);
  const state = await (await fetch(`${server.url}/__e2e__/state`)).text();
  assert.equal(state.includes(owner), false);
});

const hex = (digit) => digit.repeat(64);
const goldRelease = {
  id: 'e2e-test-release-r1',
  e2e: { checkpointSha256: hex('1'), graphSha256: hex('2'), sidecarSha256: hex('3'), frontendSha256: hex('4'), segmentationSha256: hex('5') },
  resources: { 'e2e/text-decoder.json': hex('6'), 'lfm3/decoder_q8f16.onnx': hex('7'), 'lfm3/decoder_q8f16.onnx_data': hex('8'),
    'lfm3/lfm3-text.json': hex('9'), 'lfm3/lfm3-vocab.bin': hex('a') }
};
async function sharedE2EServer(t) {
  const server = await startScenarioServer({ goldRelease });
  t.after(() => server.close());
  await rawRequest(server.url, '/__e2e__/control', { queue: { queuedMs: 1, runningMs: 1 } });
  const audio = { duration: 12, sampleRate: 16000, voicedWindows: { 'speaker-1': [[0.6, 4.9]], 'speaker-2': [[5.6, 9.9]] } };
  const wavs = [1, 2].map(speaker => makeWav(speaker, audio));
  const owner = `Bearer ${'o'.repeat(43)}`;
  const headers = (extra = {}) => ({ 'X-Babel-E2E-Release': goldRelease.id, Authorization: owner, ...extra });
  const form = (payload, audios = wavs) => {
    const body = new FormData();
    body.append('payload', JSON.stringify(payload));
    audios.forEach((bytes, index) => body.append(`audio:${index + 1}`, new Blob([bytes], { type: 'audio/wav' }), `audio-${index + 1}.wav`));
    return body;
  };
  const tracks = [1, 2].map(speaker => ({ lane: `speaker-${speaker}`, fieldName: `audio:${speaker}` }));
  const call = async (path, init = {}) => {
    const response = await fetch(`${server.url}${path}`, init);
    return { status: response.status, body: await response.json() };
  };
  return {
    server, wavs, owner, headers, form, tracks, call,
    transcribe: (requestId, init = {}) => call('/v1/e2e/transcribe', { method: 'POST', body: form({ taskId: 'task-1', tracks }),
      ...init, headers: { 'X-Babel-Request-Id': requestId, ...headers(), ...init.headers } }),
    draft: (body, init = {}) => call('/v1/e2e/draft', { method: 'POST', body: JSON.stringify(body), ...init,
      headers: { 'Content-Type': 'application/json', ...headers(), ...init.headers } })
  };
}

test('shared E2E discovery reports the served release with per-operation readiness and negotiates pins', async (t) => {
  const { server, call, headers } = await sharedE2EServer(t);
  const discovery = await call('/v1/e2e/capabilities', { headers: { 'X-Babel-E2E-Release': goldRelease.id } });
  assert.equal(discovery.status, 200);
  assert.deepEqual({ ...discovery.body, operations: undefined, releases: undefined }, {
    ready: true, protocol: 'babel-shared-e2e-webgpu-v1', release: goldRelease.id, provider: 'webgpu', audio: 'original',
    neuralCpuFallback: false, llm: false, e2e: goldRelease.e2e, operations: undefined, releases: undefined });
  assert.deepEqual(discovery.body.operations['e2e-transcribe'], { ready: true, llm: false });
  assert.equal(discovery.body.operations['e2e-draft'].ready, true);
  assert.equal(discovery.body.operations['e2e-draft'].llm, true);
  assert.equal(discovery.body.operations['e2e-draft'].textDecoder.textDecoderSha256, hex('6'));
  assert.equal((await call('/v1/e2e/capabilities')).status, 200);
  assert.equal((await call('/v1/e2e/capabilities', { headers: { 'X-Babel-E2E-Release': 'another-release' } })).status, 426);

  await rawRequest(server.url, '/__e2e__/control', { remoteGpu: { drafting: false } });
  assert.equal((await call('/v1/e2e/capabilities', { headers: headers() })).body.operations['e2e-draft'].ready, false);
  await rawRequest(server.url, '/__e2e__/control', { remoteGpu: { drafting: true, release: 'older-release-r0' } });
  const older = await call('/v1/e2e/capabilities', { headers: { 'X-Babel-E2E-Release': goldRelease.id } });
  assert.equal(older.status, 426);
  const unpinned = await call('/v1/e2e/capabilities');
  assert.equal(unpinned.body.release, 'older-release-r0');
  assert.deepEqual(unpinned.body.operations['e2e-draft'], { ready: false, llm: true });
  await rawRequest(server.url, '/__e2e__/control', { remoteGpu: { release: null, ready: false } });
  assert.equal((await call('/v1/e2e/capabilities', { headers: headers() })).status, 503);
  assert.equal((await rawRequest(server.url, '/__e2e__/control', { remoteGpu: { ready: 'no' } })).status, 400);
  const unconfigured = await startScenarioServer();
  t.after(() => unconfigured.close());
  assert.equal((await fetch(`${unconfigured.url}/v1/e2e/capabilities`)).status, 503);
});

test('shared E2E timing is owner-bound CTC timing with queue polling, caching and Gold provenance', async (t) => {
  const { transcribe, call, headers, form, tracks, wavs } = await sharedE2EServer(t);
  const pin = { 'X-Babel-E2E-Release': goldRelease.id };
  assert.equal((await transcribe('denied', { headers: { Authorization: `Bearer ${'s'.repeat(32)}` } })).status, 401);
  assert.equal((await transcribe('unpinned', { headers: { 'X-Babel-E2E-Release': 'other' } })).status, 426);
  const timed = await transcribe('first');
  assert.equal(timed.status, 200);
  assert.equal(timed.body.accessToken, 'o'.repeat(43));
  assert.deepEqual(timed.body.tracks.map(track => track.lane), ['speaker-1', 'speaker-2']);
  for (const track of timed.body.tracks) {
    assert.match(track.pcmSha256, /^[0-9a-f]{64}$/);
    assert.equal(track.sampleRate, 16000);
    assert.ok(track.segments.length > 0 && track.tokens.length > 0);
    for (const segment of track.segments) assert.equal(segment.startSeconds, segment.startSample / segment.sampleRate);
  }
  assert.equal(timed.body.models.release, goldRelease.id);
  assert.deepEqual(timed.body.models.execution.provider, 'webgpu');
  assert.equal(timed.body.models.execution.observedNeuralCpuFallback, false);
  assert.deepEqual([timed.body.models.e2e.audio, timed.body.models.e2e.llm], ['original', false]);
  const queue = (id, authorization = headers().Authorization) => call(`/v1/e2e/queue/${id}`, { headers: { ...pin, Authorization: authorization } });
  assert.deepEqual((await queue('first')).body, { requestId: 'first', status: 'completed', position: 0, queuedCount: 0 });
  assert.equal((await queue('first', `Bearer ${'x'.repeat(43)}`)).status, 404);
  assert.equal((await call('/v1/e2e/queue/first', { headers: { Authorization: headers().Authorization } })).status, 426);
  assert.equal((await queue('first', 'Bearer short')).status, 401);
  // The same Original input is answered from the owner's cache; different Original input of the task is refused.
  assert.deepEqual((await transcribe('again')).body, timed.body);
  assert.equal((await transcribe('changed', { body: form({ taskId: 'task-1', tracks }, [wavs[1], wavs[0]]) })).status, 409);
  const lookup = await call('/v1/e2e/timing/lookup', { method: 'POST', body: JSON.stringify({ taskId: 'task-1' }), headers: { 'Content-Type': 'application/json', ...headers() } });
  assert.equal(lookup.status, 200);
  assert.equal(lookup.body.accessToken, undefined);
  assert.deepEqual(lookup.body.tracks, timed.body.tracks);
  assert.equal((await call('/v1/e2e/timing/lookup', { method: 'POST', body: JSON.stringify({ taskId: 'task-1' }),
    headers: { 'Content-Type': 'application/json', ...headers(), Authorization: `Bearer ${'x'.repeat(43)}` } })).status, 404);
  // One Original lane is a timing input too (the missing peer is never fabricated).
  const single = await transcribe('single', { body: form({ taskId: 'task-2', tracks: tracks.slice(0, 1) }, wavs.slice(0, 1)) });
  assert.equal(single.status, 200);
  assert.deepEqual(single.body.tracks.map(track => track.lane), ['speaker-1']);
  assert.equal((await transcribe('undeclared', { body: form({ taskId: 'task-3', tracks: tracks.slice(0, 1) }) })).status, 422);
  const stereo = Buffer.from(wavs[0]); stereo.writeUInt16LE(2, 22);
  assert.equal((await transcribe('stereo', { body: form({ taskId: 'task-4', tracks }, [stereo, wavs[1]]) })).status, 422);
});

test('shared E2E drafting is LLM-only: 428 until Original audio is re-sent, then render-only rows from cached LLM text', async (t) => {
  const { server, transcribe, draft, call, headers, form, tracks, wavs } = await sharedE2EServer(t);
  assert.equal((await draft({ taskId: 'task-1', text: 'llm' })).status, 404);
  assert.equal((await transcribe('timing')).status, 200);
  const ctc = await draft({ taskId: 'task-1' });
  assert.deepEqual([ctc.status, ctc.body.code], [426, 'llm-drafting-required']);
  const first = await draft({ taskId: 'task-1', text: 'llm' });
  assert.deepEqual([first.status, first.body.code], [428, 'original-audio-required']);
  const multipart = (payload, audios = wavs) => call('/v1/e2e/draft', { method: 'POST', body: form(payload, audios), headers: headers() });
  assert.equal((await multipart({ taskId: 'task-1', text: 'llm', tracks: [...tracks].reverse() }, [...wavs].reverse())).status, 409);
  const drafted = await multipart({ taskId: 'task-1', text: 'llm', tracks });
  assert.equal(drafted.status, 200);
  assert.equal(drafted.body.rows.length, 4);
  assert.ok(drafted.body.rows.every(row => row.text.includes('[E2E placeholder]') && row.endSeconds > row.startSeconds));
  assert.deepEqual([drafted.body.models.release, drafted.body.models.e2e.llm, drafted.body.models.e2e.audio], [goldRelease.id, true, 'original']);
  assert.equal(drafted.body.models.execution.observedNeuralCpuFallback, false);
  assert.ok(drafted.body.models.execution.textDecoder.runs > 0);
  // Later drafts of the task render its LLM row text without audio; a preserved interval renders its LLM words.
  const again = await draft({ taskId: 'task-1', text: 'llm' });
  assert.deepEqual(again.body.rows, drafted.body.rows);
  assert.equal(again.body.models.execution.textDecoder.runs, 0);
  const row = drafted.body.rows[0];
  const segment = await draft({ taskId: 'task-1', text: 'llm', options: { preserveRows: [{ rowId: 'native-row', speakerKey: row.lane,
    startSeconds: row.startSeconds - 0.1, endSeconds: row.endSeconds + 0.1, text: '', index: 0 }] } });
  assert.deepEqual(segment.body.rows, [{ id: 'native-row', lane: row.lane, startSeconds: row.startSeconds - 0.1, endSeconds: row.endSeconds + 0.1, text: row.text }]);
  assert.equal((await draft({ taskId: 'task-1', text: 'llm', options: { preserveRows: [{ rowId: 'x', speakerKey: 'speaker-9', startSeconds: 0, endSeconds: 1 }] } })).status, 422);
  assert.equal((await draft({ taskId: 'task-1', text: 'llm', tracks })).status, 422);
  await rawRequest(server.url, '/__e2e__/control', { remoteGpu: { drafting: false } });
  const busy = await draft({ taskId: 'task-1', text: 'llm' });
  assert.deepEqual([busy.status, busy.body.code], [503, 'no-llm-drafting-capacity']);
  const state = JSON.parse((await rawRequest(server.url, '/__e2e__/state')).body);
  assert.equal(state.calls.at(-1).error.code, 'no-llm-drafting-capacity');
  assert.equal(JSON.stringify(state).includes('o'.repeat(43)), false);
});

test('shared E2E holds release only the selected inference response', async (t) => {
  const { server, transcribe } = await sharedE2EServer(t);
  await rawRequest(server.url, '/__e2e__/control', { routes: { '/v1/e2e/transcribe': { holdResponse: 'timing-hold', times: 1 } } });
  const pending = transcribe('held');
  for (let attempt = 0; attempt < 100; attempt++) {
    const state = JSON.parse((await rawRequest(server.url, '/__e2e__/state')).body);
    if (state.events.some(event => event.type === 'response-held')) break;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  assert.equal((await rawRequest(server.url, '/__e2e__/control', { release: { 'timing-hold': true } })).status, 200);
  assert.equal((await pending).status, 200);
});

test('shared E2E placeholder times 3+ speaker lanes only with a multiPeer rule, keyed by it', async (t) => {
  const { call, headers, form, wavs } = await sharedE2EServer(t);
  const three = [...wavs, makeWav(3, { duration: 12, sampleRate: 16000, voicedWindows: { 'speaker-3': [[10.1, 11.5]] } })];
  const tracks = [1, 2, 3].map(speaker => ({ lane: `speaker-${speaker}`, fieldName: `audio:${speaker}` }));
  const upload = (requestId, extra = {}, taskId = 'task-3') => call('/v1/e2e/transcribe', { method: 'POST',
    body: form({ taskId, tracks, ...extra }, three), headers: { 'X-Babel-Request-Id': requestId, ...headers() } });
  for (const [requestId, extra] of [['bare', {}], ['unknown', { multiPeer: 'nearest' }]]) {
    const refused = await upload(requestId, extra);
    assert.equal(refused.status, 422);
    assert.match(JSON.stringify(refused.body), /This task has 3 speakers/);
  }
  const timed = await upload('loudest', { multiPeer: 'loudest' });
  assert.equal(timed.status, 200);
  assert.deepEqual(timed.body.tracks.map(track => track.lane), ['speaker-1', 'speaker-2', 'speaker-3']);
  assert.equal(timed.body.models.swarmMultiPeer, 'loudest');
  // The rule is part of the timing input: the same audio under another rule is not answered from that cached timing.
  assert.equal((await upload('silent-same-task', { multiPeer: 'silent' })).status, 409);
  const silent = await upload('silent', { multiPeer: 'silent' }, 'task-3-silent');
  assert.equal(silent.status, 200);
  assert.equal(silent.body.models.swarmMultiPeer, 'silent');
});
