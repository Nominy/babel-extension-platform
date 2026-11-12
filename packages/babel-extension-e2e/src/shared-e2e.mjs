import { createHash, randomUUID } from 'node:crypto';
import { MAX_SPEAKER_LANES, SHARED_E2E_PROTOCOL } from './providers.mjs';

/** Lanes the learned segmentation head times as a pair; more need the request's multiPeer rule. */
const PAIR_LANES = 2;
import { parseWav } from './scenarios.mjs';

/**
 * Gold's Remote GPU: the shared E2E surface of the coordinator (drafting/l0-draft-engine/l0_draft_engine/e2e_swarm.py)
 * over the runner's inference outputs. Discovery reports per-operation readiness for the served release; timing is
 * Original-audio CTC timing owned by a bearer and polled through its queue record; drafting is LLM row text only
 * (`text: "llm"`), answering 428 until the task's Original audio was re-sent once, 503 without LLM capacity and 426 to
 * an unserved release. Results carry the provenance Gold validates (release, WebGPU without CPU fallback, Original
 * audio, `llm`). Scenario `remoteGpu` switches readiness (`ready`), LLM drafting capacity (`drafting`) and the served
 * release (`release`, default the built Gold's).
 */
const SWARM_MODEL_PROTOCOL = 'babel-e2e-swarm-model-v2';
const TIMING_PIPELINE = 'shared-encoder-learned-rows-v1';
const LLM_PIPELINE = 'shared-encoder-learned-rows-llm-v1';
const ACCESS_TOKEN = /^[A-Za-z0-9_-]{43,128}$/;
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const SAMPLE_RATE = 16000;
const LLM_FILES = Object.freeze({
  textDecoderSha256: 'e2e/text-decoder.json', graphSha256: 'lfm3/decoder_q8f16.onnx',
  externalDataSha256: 'lfm3/decoder_q8f16.onnx_data', textAssetsSha256: 'lfm3/lfm3-text.json', vocabSha256: 'lfm3/lfm3-vocab.bin'
});
const sha256 = value => createHash('sha256').update(value).digest('hex');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/** The release a Gold build times and drafts with: its acoustic identity and, when it ships one, its LLM decoder. */
export function sharedE2EModel(release) {
  if (!record(release?.e2e) || typeof release.id !== 'string') throw new Error('A Gold model release with an e2e closure is required.');
  const { checkpointSha256, graphSha256, sidecarSha256, frontendSha256, segmentationSha256 } = release.e2e;
  const resources = release.resources ?? {};
  const llm = Object.values(LLM_FILES).every(path => resources[path])
    ? Object.fromEntries(Object.entries(LLM_FILES).map(([key, path]) => [key, resources[path]])) : null;
  return Object.freeze({ release: release.id, identity: { checkpointSha256, graphSha256, sidecarSha256, frontendSha256, segmentationSha256 }, llm });
}

export function createSharedE2E({ model, ai, HttpError, getState, getGeneration, generated, event, forward }) {
  const timings = new Map(); // `${taskId}\0${owner}` -> { identity, release, tracks, result }
  const flights = new Map(); // same key -> { identity, promise }
  const draftTexts = new Map(); // same key -> { identity, draftText }
  const owners = new Map(); // request ID -> owner digest
  const fail = (status, detail, code) => Object.assign(new HttpError(status, detail), { body: code ? { detail, code } : { detail } });

  /** The release this coordinator serves: Gold's own, or (scenario `remoteGpu.release`) another, timing-only release. */
  function served() {
    const { release } = getState().remoteGpu;
    return release && release !== model?.release ? { ...model, release, llm: null } : model;
  }
  /** The release a request negotiated (X-Babel-E2E-Release); null only for unpinned discovery. */
  function admitted(req, discovery = false) {
    if (!model) throw fail(503, 'shared E2E is not configured on this coordinator');
    const requested = req.headers['x-babel-e2e-release'];
    if (discovery && requested === undefined) return null;
    const release = served();
    if (requested === release.release) return release;
    throw fail(426, 'negotiate a served shared E2E release before upload');
  }
  function owner(req) {
    const authorization = req.headers.authorization ?? '';
    const token = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
    if (!ACCESS_TOKEN.test(token)) throw fail(401, 'timing bearer token is required');
    return { token, digest: sha256(token) };
  }
  function requestId(req) {
    const value = req.headers['x-babel-request-id'];
    if (value === undefined) return randomUUID();
    if (!value || value.length > 128 || !REQUEST_ID.test(value)) {
      throw fail(400, 'X-Babel-Request-Id must be a nonempty safe identifier of at most 128 characters');
    }
    return value;
  }
  function operations(release, { timing, drafting }) {
    return { 'e2e-transcribe': { ready: timing, llm: false },
      'e2e-draft': { ready: drafting && release.llm !== null, llm: true, ...release.llm ? { textDecoder: release.llm } : {} } };
  }
  function provenance(release, llm, runs = 0) {
    return {
      release: release.release,
      e2e: { name: llm ? 'GigaAM-v3 shared encoder (CTC alignment) + LFM3-Audio text' : 'GigaAM-v3 e2e-tag (CTC timing words, constrained best path)',
        graphSha256: release.identity.graphSha256, checkpointSha256: release.identity.checkpointSha256, sidecarSha256: release.identity.sidecarSha256,
        runtime: 'onnxruntime-web', executionProviders: ['webgpu'], audio: 'original', llm,
        ...llm ? { textDecoder: { declaration: LLM_FILES.textDecoderSha256, sha256: release.llm.textDecoderSha256 } } : {} },
      execution: { provider: 'webgpu', observedNeuralCpuFallback: false, model: { releaseId: release.release, ...release.identity },
        ...llm ? { textDecoder: { provider: 'webgpu', declarationSha256: release.llm.textDecoderSha256, runs } } : {},
        e2eFixture: true, inference: ai }
    };
  }
  const isMultipart = req => (req.headers['content-type'] ?? '').toLowerCase().startsWith('multipart/form-data');
  function taskId(value) {
    if (typeof value !== 'string' || !value.trim() || value.trim().length > 256) throw fail(422, 'invalid shared E2E request');
    return value.trim();
  }
  function trackSpecs(value) {
    const tracks = Array.isArray(value) ? value : [];
    if (tracks.length < 1 || tracks.length > MAX_SPEAKER_LANES || tracks.some(track => !record(track) ||
        Object.keys(track).some(key => !['lane', 'fieldName'].includes(key)) || typeof track.lane !== 'string' || !track.lane.trim() ||
        typeof track.fieldName !== 'string' || !/^audio:[1-8]$/.test(track.fieldName)) ||
        new Set(tracks.map(track => track.lane)).size !== tracks.length || new Set(tracks.map(track => track.fieldName)).size !== tracks.length) {
      throw fail(422, 'shared E2E requires distinct original lanes and audio fields');
    }
    return tracks.map(({ lane, fieldName }) => ({ lane, fieldName }));
  }
  /** The declared Original audio fields of a multipart request, identified (receive_originals). */
  async function originals(req, parsed, keys) {
    if (!isMultipart(req) || !record(parsed.body)) throw fail(422, 'one shared E2E payload is required');
    const body = parsed.body;
    if (Object.keys(body).some(key => !keys.includes(key))) throw fail(422, 'invalid shared E2E upload');
    const tracks = trackSpecs(body.tracks);
    // 3+ lanes need Gold's explicit peer rule (multiPeer); one or two lanes never carry one (coordinator e2e_swarm).
    if (tracks.length > PAIR_LANES && !['silent', 'loudest'].includes(body.multiPeer)) {
      throw fail(422, `This task has ${tracks.length} speakers. Gold’s timestamp model works with at most ${PAIR_LANES} speakers per task while “3+ speaker drafts” is off in Gold settings.`);
    }
    const fields = parsed.audioTracks.map(audio => audio.fieldName);
    if (fields.length !== tracks.length || tracks.some(track => !fields.includes(track.fieldName))) {
      throw fail(422, 'exactly the declared Original audio fields are required');
    }
    const uploaded = [];
    for (const track of tracks) {
      const bytes = Buffer.from(await parsed.audioTracks.find(audio => audio.fieldName === track.fieldName).blob.arrayBuffer());
      if (!bytes.length) throw fail(422, 'audio track is empty');
      const { format, data } = parseWav(bytes, () => { throw fail(422, 'each audio track must be a valid WAV file'); });
      if (format.channels !== 1) throw fail(422, 'each audio track must be mono');
      if (format.encoding !== 1 || !format.sampleRate || !data.length) throw fail(422, 'audio tracks must be uncompressed WAV with positive duration');
      uploaded.push({ ...track, sourceSha256: sha256(bytes), bytes: bytes.length, pcmSha256: sha256(data) });
    }
    const { multiPeer, ...rest } = body;
    return { body: { ...rest, taskId: taskId(body.taskId), ...(tracks.length > PAIR_LANES ? { multiPeer } : {}) }, tracks: uploaded };
  }
  const swarmInput = tracks => tracks.map(({ lane, fieldName, sourceSha256, bytes }) => ({ lane, fieldName, sourceSha256, bytes }));
  const inputIdentity = (task, tracks, release, multiPeer) => sha256(JSON.stringify({ taskId: task, tracks: swarmInput(tracks),
    release: release.release, ...(multiPeer ? { multiPeer } : {}) }));
  const stale = expected => { if (getGeneration() !== expected) throw fail(409, 'Stale shared E2E task: scenario was reset'); };
  /** A job's queue record, visible to its owner only (coordinator `state.status`). */
  function admitJob(id, digest, operation, task) {
    getState().queue[id] = { requestId: id, operation, taskId: task, status: 'queued', position: 1, queuedCount: 1 };
    owners.set(id, digest);
    return getState().queue[id];
  }

  function capabilities(req) {
    admitted(req, true);
    const release = served(), config = getState().remoteGpu;
    if (!config.ready) throw fail(503, 'no ready compatible official or swarm L0 replacement is available');
    const ops = operations(release, { timing: true, drafting: config.drafting });
    return { ready: true, protocol: SHARED_E2E_PROTOCOL, release: release.release, provider: 'webgpu', audio: 'original',
      neuralCpuFallback: false, llm: false, e2e: release.identity, operations: ops, releases: { [release.release]: ops } };
  }

  async function transcribe(req, parsed, control) {
    const release = admitted(req), { token, digest } = owner(req), id = requestId(req);
    const { body, tracks } = await originals(req, parsed, ['taskId', 'tracks', 'multiPeer']);
    const key = `${body.taskId}\0${digest}`, identity = inputIdentity(body.taskId, tracks, release, body.multiPeer);
    const withOwner = result => ({ ...result, accessToken: token });
    const cached = timings.get(key);
    if (cached?.identity === identity) return withOwner(cached.result);
    // Timing of an older model release is replaced by the current model's, never pinned forever.
    if (cached?.release === release.release) throw fail(409, 'task belongs to different Original input');
    const flight = flights.get(key);
    if (flight) {
      if (flight.identity !== identity) throw fail(409, 'task already has different in-flight Original input');
      const result = await flight.promise.catch(() => null);
      if (!result) throw fail(503, 'shared E2E request failed');
      return withOwner(result);
    }
    if (!getState().remoteGpu.ready) throw fail(503, 'no compatible swarm worker completed the L0 replacement request');
    const expected = getGeneration();
    const job = admitJob(id, digest, 'e2e-transcribe', body.taskId);
    const compute = async () => {
      try {
        if (ai === 'placeholder') {
          const queue = getState().controls.queue;
          await sleep(control.queuedMs ?? queue.queuedMs ?? 150);
          stale(expected);
          Object.assign(job, { status: 'running', position: 0, queuedCount: 0 });
          await sleep(control.runningMs ?? queue.runningMs ?? 300);
          stale(expected);
        }
        const output = await generated('e2e-transcribe', { taskId: body.taskId, tracks: tracks.map(({ lane, fieldName }) => ({ lane, fieldName })) }, parsed, req);
        stale(expected);
        const timed = tracks.map(spec => {
          const track = output.tracks.find(candidate => candidate.lane === spec.lane);
          if (!track) throw fail(503, 'shared E2E result lanes differ from the Original upload');
          const ids = [...new Set(track.tokens.map(word => word.id.replace(/:\d+$/, '')))];
          const segments = ids.map(segmentId => {
            const words = track.tokens.filter(word => word.id.startsWith(`${segmentId}:`));
            const startSample = Math.round(words[0].startSeconds * SAMPLE_RATE), endSample = Math.round(words.at(-1).endSeconds * SAMPLE_RATE);
            return { id: segmentId, startSeconds: startSample / SAMPLE_RATE, endSeconds: endSample / SAMPLE_RATE, startSample, endSample, sampleRate: SAMPLE_RATE };
          });
          return { lane: spec.lane, tokens: track.tokens, segments, pcmSha256: spec.pcmSha256, sampleRate: SAMPLE_RATE,
            e2e: { releaseId: release.release, graphSha256: release.identity.graphSha256, pipeline: TIMING_PIPELINE,
              decodeConfigSha256: release.identity.sidecarSha256, segments: segments.map(segment => ({ id: segment.id })) } };
        });
        const result = { taskId: body.taskId, tracks: timed,
          summary: { taskId: body.taskId, trackCount: timed.length, tokenCount: timed.reduce((count, track) => count + track.tokens.length, 0), provider: output.provider ?? ai },
          models: { ...provenance(release, false), swarmInput: swarmInput(tracks), ...(body.multiPeer ? { swarmMultiPeer: body.multiPeer } : {}) } };
        timings.set(key, { identity, release: release.release, tracks, result });
        Object.assign(job, { status: 'completed', position: 0, queuedCount: 0 });
        event('shared-e2e-timing', { taskId: body.taskId, requestId: id, release: release.release });
        return result;
      } catch (error) {
        // A failed job is retired: its owner's polls answer 404 (the record stays inspectable in scenario state).
        if (getGeneration() === expected) Object.assign(job, { status: 'error', position: 0, queuedCount: 0 });
        throw error;
      }
    };
    const promise = compute();
    flights.set(key, { identity, promise });
    try { return withOwner(await promise); }
    finally { if (flights.get(key)?.promise === promise) flights.delete(key); }
  }

  function ownedTiming(task, digest, release) {
    const cached = timings.get(`${task}\0${digest}`);
    if (!cached || cached.release !== release.release) throw fail(404, 'shared E2E timing not found; recapture Original audio');
    return cached;
  }

  function lookup(req, body) {
    const release = admitted(req), { digest } = owner(req);
    if (!record(body) || Object.keys(body).some(key => key !== 'taskId')) throw fail(422, 'invalid shared E2E request');
    return ownedTiming(taskId(body.taskId), digest, release).result;
  }

  function queue(req, id) {
    admitted(req);
    const { digest } = owner(req);
    const job = getState().queue[id];
    if (!job || job.status === 'error' || owners.get(id) !== digest) throw fail(404, 'request ID not found');
    return { requestId: id, status: job.status, position: job.position, queuedCount: job.queuedCount };
  }

  async function draft(req, parsed) {
    const release = admitted(req), { digest } = owner(req);
    if (release.release !== model.release) {
      throw fail(426, `Remote drafting uses only the LLM text model of release ${model.release}. Update Gold Drafting to draft remotely.`, 'llm-drafting-required');
    }
    const keys = ['taskId', 'text', 'tracks', 'options', 'multiPeer'];
    let body, uploaded = null;
    if (isMultipart(req)) ({ body, tracks: uploaded } = await originals(req, parsed, keys));
    else {
      body = parsed.body;
      if (!record(body) || Object.keys(body).some(key => !keys.includes(key))) throw fail(422, 'invalid shared E2E draft request');
      body = { ...body, taskId: taskId(body.taskId) };
      if (body.tracks !== undefined) throw fail(422, 'declared tracks require their Original audio fields');
    }
    if (body.text !== 'llm') throw fail(426, 'Remote drafting uses only the LLM text model. Update Gold Drafting to draft remotely.', 'llm-drafting-required');
    const config = getState().remoteGpu;
    if (!config.ready || !config.drafting || !release.llm) {
      throw fail(503, 'No volunteer with the LLM text model is available for remote drafting right now.', 'no-llm-drafting-capacity');
    }
    const timing = ownedTiming(body.taskId, digest, release);
    const options = body.options;
    if (options !== undefined && (!record(options) || Object.keys(options).some(key => !['preprocessing', 'preserveRows'].includes(key)))) {
      throw fail(422, 'invalid shared E2E draft request');
    }
    if (options?.preprocessing != null && options.preprocessing !== 'raw') throw fail(422, 'shared E2E only accepts Original audio');
    const preserved = options?.preserveRows;
    if (preserved !== undefined && preserved !== null) {
      const lanes = new Set(timing.tracks.map(track => track.lane));
      if (!Array.isArray(preserved) || !preserved.length || new Set(preserved.map(row => row?.rowId)).size !== preserved.length ||
          preserved.some(row => !record(row) || typeof row.rowId !== 'string' || !lanes.has(row.speakerKey) ||
            !Number.isFinite(row.startSeconds) || !Number.isFinite(row.endSeconds) || row.endSeconds <= row.startSeconds)) {
        throw fail(422, 'invalid shared E2E draft request');
      }
    }
    if (uploaded && JSON.stringify(uploaded.map(({ lane, fieldName }) => [lane, fieldName])) !==
        JSON.stringify(timing.tracks.map(({ lane, fieldName }) => [lane, fieldName]))) {
      throw fail(409, 'Original audio lanes differ from this task\'s timing');
    }
    const key = `${body.taskId}\0${digest}`, identity = inputIdentity(body.taskId, timing.tracks, release, timing.result.models.swarmMultiPeer);
    const cachedText = uploaded ? null : draftTexts.get(key);
    const draftText = cachedText?.identity === identity ? cachedText.draftText : null;
    if (!uploaded && !draftText) throw fail(428, 'Send this task\'s Original audio to generate its LLM row text.', 'original-audio-required');
    // A donor's LLM row text must belong to the Original audio the timing decoded; otherwise no worker completes.
    if (uploaded && uploaded.some(track => timing.tracks.find(timed => timed.lane === track.lane)?.pcmSha256 !== track.pcmSha256)) {
      throw fail(503, 'no compatible swarm worker completed the L0 replacement request');
    }
    const expected = getGeneration(), id = requestId(req);
    const job = admitJob(id, digest, 'e2e-draft', body.taskId);
    Object.assign(job, { status: 'running', position: 0, queuedCount: 0 });
    let output;
    try {
      const { accessToken: _owner, ...ownerFree } = timing.result;
      output = await generated('e2e-draft', { taskId: body.taskId, timing: ownerFree, ...draftText ? { draftText } : {}, ...options ? { options } : {} },
        uploaded ? parsed : { ...parsed, audioTracks: [] }, req);
      stale(expected);
    } catch (error) {
      if (getGeneration() === expected) Object.assign(job, { status: 'error' });
      throw error;
    }
    Object.assign(job, { status: 'completed' });
    if (!draftText) draftTexts.set(key, { identity, draftText: output.draftText });
    const models = provenance(release, true, draftText ? 0 : output.draftText.rows.length);
    event('shared-e2e-draft', { taskId: body.taskId, requestId: id, renderOnly: Boolean(draftText), rows: output.rows.length });
    return { rows: output.rows, summary: { taskId: body.taskId, rowCount: output.rows.length, trackCount: timing.tracks.length, provider: output.provider ?? ai }, models };
  }

  return {
    reset() { timings.clear(); flights.clear(); draftTexts.clear(); owners.clear(); },
    /** One /v1/e2e/* request; local mode passes it verbatim to the configured coordinator. */
    async route(path, method, req, url, parsed, control) {
      if (ai === 'local') {
        const upstream = await forward({ path: `${path}${url.search}`, method, headers: req.headers, body: parsed.bytes });
        if (upstream.status >= 200 && upstream.status < 300) return upstream.body;
        const detail = record(upstream.body) ? upstream.body.detail ?? upstream.body.error : upstream.body;
        throw Object.assign(new HttpError(upstream.status, typeof detail === 'string' ? detail : `HTTP ${upstream.status}`),
          { body: upstream.body, headers: upstream.headers });
      }
      if (path === '/v1/e2e/capabilities' && method === 'GET') return capabilities(req);
      if (path === '/v1/e2e/transcribe' && method === 'POST') return transcribe(req, parsed, control);
      if (path === '/v1/e2e/timing/lookup' && method === 'POST') return lookup(req, parsed.body);
      if (path === '/v1/e2e/draft' && method === 'POST') return draft(req, parsed);
      const queueMatch = /^\/v1\/e2e\/queue\/([^/]+)$/.exec(path);
      if (queueMatch && method === 'GET') return queue(req, decodeURIComponent(queueMatch[1]));
      throw fail(404, `Unknown shared E2E endpoint: ${method} ${path}`);
    }
  };
}
