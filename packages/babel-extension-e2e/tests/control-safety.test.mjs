import assert from 'node:assert/strict';
import { request } from 'node:http';
import test from 'node:test';
import { startScenarioServer } from '../src/server.mjs';
import { createHash } from 'node:crypto';
import { makeWav, transcriptionDiff } from '../src/scenarios.mjs';
import { wavInfo } from '../fixture-data/speech-fixtures.mjs';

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
  assert.match(guide.content, /## Turn boundaries/);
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
  const requestBody = (data = payload) => {
    const form = new FormData();
    form.append('payload', JSON.stringify(data));
    sources.forEach((bytes, index) => form.append(`audio:${index + 1}`, new Blob([bytes], { type: 'audio/wav' }), `${index + 1}.wav`));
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
  const corrupt = structuredClone(payload);
  corrupt.tracks[0].sourceSha256 = '0'.repeat(64);
  assert.equal((await fetch(endpoint, { method: 'POST', headers: { Authorization: owner, 'X-Babel-Request-Id': 'corrupt' }, body: requestBody(corrupt) })).status, 400);
  const state = await (await fetch(`${server.url}/__e2e__/state`)).text();
  assert.equal(state.includes(owner), false);
});

test('cached L0 transcriptions never regress or forge queue state', async (t) => {
  const server = await startScenarioServer();
  t.after(() => server.close());
  await rawRequest(server.url, '/__e2e__/control', { queue: { queuedMs: 1, runningMs: 1 } });
  const audio = { duration: 1, sampleRate: 16000, voicedWindows: { 'speaker-1': [[0, 1]], 'speaker-2': [[0, 1]] } };
  const owner = `Bearer ${'t'.repeat(32)}`;
  const transcribe = (requestId, authorization = owner) => {
    const form = new FormData();
    form.append('payload', JSON.stringify({ taskId: 'cached-task', tracks: [1, 2].map(speaker => ({ lane: `speaker-${speaker}`, fieldName: `audio:${speaker}` })) }));
    for (const speaker of [1, 2]) form.append(`audio:${speaker}`, new Blob([makeWav(speaker, audio)], { type: 'audio/wav' }), `${speaker}.wav`);
    return fetch(`${server.url}/v1/transcribe`, { method: 'POST', body: form,
      headers: { Authorization: authorization, 'X-Babel-Local-Engine': '1', 'X-Babel-Request-Id': requestId } });
  };
  const queue = async requestId => {
    const response = await fetch(`${server.url}/v1/queue/${requestId}`);
    return response.ok ? (await response.json()).status : response.status;
  };
  assert.equal((await transcribe('first')).status, 200);
  assert.equal(await queue('first'), 'completed');
  assert.equal((await transcribe('first')).status, 200);
  assert.equal(await queue('first'), 'completed');
  assert.equal((await transcribe('second')).status, 200);
  assert.equal(await queue('second'), 'completed');
  // Gold's L0 client drops queue responses whose requestId differs from the polled one.
  assert.equal((await (await fetch(`${server.url}/v1/queue/second`)).json()).requestId, 'second');
  assert.equal((await transcribe('first', `Bearer ${'x'.repeat(32)}`)).status, 403);
  assert.equal((await transcribe('forged', `Bearer ${'x'.repeat(32)}`)).status, 403);
  assert.equal(await queue('first'), 'completed');
  assert.equal(await queue('forged'), 404);
});

test('L0 accepts any mono WAV the speech fixtures accept, including chunks before fmt', async (t) => {
  const server = await startScenarioServer();
  t.after(() => server.close());
  await rawRequest(server.url, '/__e2e__/control', { queue: { queuedMs: 1, runningMs: 1 } });
  const audio = { duration: 1, sampleRate: 16000, voicedWindows: { 'speaker-1': [[0, 1]], 'speaker-2': [[0, 1]] } };
  // A spec-valid RIFF: a JUNK chunk precedes fmt, so the channel count is not at byte 22.
  const withLeadingChunk = (bytes) => {
    const junk = Buffer.alloc(12);
    junk.write('JUNK', 0); junk.writeUInt32LE(4, 4);
    const wav = Buffer.concat([bytes.subarray(0, 12), junk, bytes.subarray(12)]);
    wav.writeUInt32LE(wav.length - 8, 4);
    return wav;
  };
  const transcribe = (wavs) => {
    const form = new FormData();
    form.append('payload', JSON.stringify({ taskId: 'junk-task', tracks: [1, 2].map(speaker => ({ lane: `speaker-${speaker}`, fieldName: `audio:${speaker}` })) }));
    wavs.forEach((bytes, index) => form.append(`audio:${index + 1}`, new Blob([bytes], { type: 'audio/wav' }), `${index + 1}.wav`));
    return fetch(`${server.url}/v1/transcribe`, { method: 'POST', body: form,
      headers: { Authorization: `Bearer ${'j'.repeat(32)}`, 'X-Babel-Local-Engine': '1', 'X-Babel-Request-Id': 'junk' } });
  };
  const mono = [1, 2].map(speaker => withLeadingChunk(makeWav(speaker, audio)));
  assert.equal(wavInfo(mono[0]).sampleRate, audio.sampleRate);
  assert.equal((await transcribe(mono)).status, 200);
  const stereo = mono.map(bytes => Buffer.from(bytes));
  for (const bytes of stereo) bytes.writeUInt16LE(2, 12 + 12 + 8 + 2);
  assert.equal((await transcribe(stereo)).status, 400);
});
