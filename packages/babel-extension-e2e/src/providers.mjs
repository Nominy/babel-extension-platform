import { createHash } from 'node:crypto';
import { feedbackCategories } from './scenarios.mjs';
import { E2E_INFERENCE_ERROR_MARKER } from './browser-model-fixture.mjs';

export const PLACEHOLDER_MODEL = 'e2e-placeholder-v1';
/**
 * Spec-scripted placeholder GigaAM output, the local analogue of a mocked provider response.
 * A spec writes `script` (an array of per-lane word arrays with lane-relative seconds, consumed in order) into this
 * Cache Storage of Gold's origin; each scripted lane appends `{ durationSeconds }` to `log`. No network.
 */
export const E2E_LOCAL_ASR = Object.freeze({
  cache: 'babel-e2e-local-asr-script',
  script: 'https://e2e-local-asr.invalid/script',
  log: 'https://e2e-local-asr.invalid/calls'
});
const OPENROUTER = 'https://openrouter.ai/api/v1';
const MAX_OUTPUT_BYTES = 1_048_576;
const MAX_TOKENS = 4096;
const KINDS = new Set(['draft', 'broker-transcribe', 'broker-redistribute', 'review', 'review-suggestions', 'e2e-transcribe', 'e2e-draft']);
export const SHARED_E2E_PROTOCOL = 'babel-shared-e2e-webgpu-v1';
/** Speaker lanes per task (@nominy/babel-inference-core/contracts MAX_SPEAKER_LANES); fields are audio:1 … audio:N. */
export const MAX_SPEAKER_LANES = 8;
const marker = '[E2E placeholder]';

function assert(value, message) {
  if (!value) throw new Error(message);
}
function identifier(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 12);
}
function response(body, mode = 'placeholder', status = 200, headers = {}) {
  return { status, headers: { 'content-type': 'application/json', 'x-babel-e2e-inference': mode, ...headers }, body };
}
function summary(rows) {
  return { totalRows: rows.length, rewrittenRows: rows.filter(r => r.status === 'rewritten').length, unchangedRows: rows.filter(r => r.status === 'unchanged').length, failedRows: rows.filter(r => r.status === 'failed').length, anomalyCounts: {} };
}
/** Placeholder learned rows of the declared Original lanes (1 to MAX_SPEAKER_LANES), inside the scenario's voiced windows. Each lane's
 * rows are anchored by its stable identity (rank of its lane key), never by upload order: capture order varies. */
function learnedRows(body) {
  assert(Array.isArray(body.tracks) && body.tracks.length >= 1 && body.tracks.length <= MAX_SPEAKER_LANES, `Shared E2E timing requires 1 to ${MAX_SPEAKER_LANES} Original tracks.`);
  const task = identifier(body.taskId), ranks = body.tracks.map(track => String(track.lane)).sort();
  return body.tracks.flatMap(track => {
    const lane = ranks.indexOf(String(track.lane));
    return [0, 1].map(index => ({ id: `e2e-${task}-${lane + 1}-${index + 1}`, lane: track.lane, startSeconds: lane * 5 + index * 3 + 0.6, endSeconds: lane * 5 + index * 2.5 + 2.4, text: `${marker} Тестовая запись ${lane + 1} ${index + 1}.` }));
  });
}
function tokensForRows(rows) {
  return rows.flatMap(row => {
    const words = row.text.split(/\s+/);
    const step = (row.endSeconds - row.startSeconds) / words.length;
    return words.map((text, index) => ({ id: `${row.id}:${index}`, text, startSeconds: row.startSeconds + index * step, endSeconds: row.startSeconds + (index + 1) * step }));
  });
}
/** LLM row text of each timed learned row: the words its timing segment owns. */
function llmRowText(timing) {
  return timing.tracks.flatMap(track => track.segments.map(segment => {
    const words = track.tokens.filter(token => token.id.startsWith(`${segment.id}:`));
    return { id: segment.id, lane: track.lane, startSeconds: segment.startSeconds, endSeconds: segment.endSeconds, text: words.map(word => word.text).join(' '), words };
  }));
}
/** Gold's rendering of a preserved interval: a learned row wholly inside renders its LLM text, a partial one the LLM
 * words whose midpoints fall in [start, end). */
function renderPreserved(learned, row) {
  const pieces = learned.filter(candidate => candidate.lane === row.speakerKey).flatMap(candidate => {
    const inside = candidate.words.filter(word => (word.startSeconds + word.endSeconds) / 2 >= row.startSeconds && (word.startSeconds + word.endSeconds) / 2 < row.endSeconds);
    if (!inside.length) return [];
    return [inside.length === candidate.words.length ? candidate.text : inside.map(word => word.text).join(' ')];
  });
  assert(pieces.length, `[E2E placeholder] No LLM words fall in preserved row ${row.rowId}.`);
  return { id: row.rowId, lane: row.speakerKey, startSeconds: row.startSeconds, endSeconds: row.endSeconds, text: pieces.join(' ') };
}

function placeholder(kind, body) {
  if (kind === 'draft') {
    assert(Array.isArray(body.rows), 'Draft inference requires rows.');
    const draftRows = body.rows.map(row => ({ rowId: row.rowId, rewrittenText: `${marker} ${String(row.text).trim()}`, status: 'rewritten', warnings: [PLACEHOLDER_MODEL] }));
    return { draftRows, summary: summary(draftRows), generationMeta: { model: PLACEHOLDER_MODEL, rulePackVersion: 'e2e-1', generatedAt: '2026-01-01T00:00:00.000Z' } };
  }
  if (kind === 'broker-transcribe') return { text: `${marker} Проверенная тестовая запись.`, model: PLACEHOLDER_MODEL };
  if (kind === 'broker-redistribute') {
    assert(Array.isArray(body.groups), 'Redistribution inference requires groups.');
    return { model: PLACEHOLDER_MODEL, results: body.groups.map(group => ({ groupId: group.groupId, ok: true, review: { acceptDraft: true, moves: [], notes: `${marker} Исходные слова сохранены.` }, model: PLACEHOLDER_MODEL })) };
  }
  if (kind === 'review') {
    const categories = feedbackCategories.map(([, label]) => label);
    const comments = body.session?.comments;
    const feedback = categories.map(category => {
      const cardNotes = (body.session?.cards ?? []).filter(card => card.categories?.includes(category)).map(card => comments?.cardComments?.[card.id ?? String(card.changeIndex)]).filter(Boolean);
      const notes = [comments?.sessionComment, ...cardNotes].filter(Boolean);
      return { category, note: `${marker} Проверьте категорию ${category}.${notes.length ? ` Комментарии рецензента: ${notes.join(' ')}` : ''}`, score: 3 };
    });
    return { llm: { feedback, classifications: [] }, model: PLACEHOLDER_MODEL };
  }
  if (kind === 'review-suggestions') {
    const cards = body.session?.cards ?? [];
    return { suggestions: cards.map(card => {
      const cardId = card.id ?? String(card.changeIndex);
      const comment = body.session?.comments?.cardComments?.[cardId] ?? body.session?.comments?.sessionComment ?? '';
      return { proposalId: `e2e-proposal-${identifier([cardId, comment])}`, operation: 'create_template', category: card.categories?.[0] ?? 'Word Accuracy', title: `${marker} Точность расшифровки ${card.changeIndex}`, description: `${marker} Сверяйте слова с аудио.`, reportTexts: [`${marker} Проверьте расшифровку.`], reason: `${marker} Детерминированная рекомендация.${comment ? ` ${comment}` : ''}`, sourceCardIds: [cardId], decision: 'pending' };
    }) };
  }
  if (kind === 'e2e-transcribe') {
    const rows = learnedRows(body);
    return { tracks: body.tracks.map(track => ({ lane: track.lane, tokens: tokensForRows(rows.filter(row => row.lane === track.lane)) })), provider: PLACEHOLDER_MODEL };
  }
  if (kind === 'e2e-draft') {
    // A render-only draft reuses the task's earlier LLM row text; otherwise the LLM writes it from the timed rows.
    const learned = body.draftText?.rows ?? llmRowText(body.timing);
    const preserved = body.options?.preserveRows;
    const rows = preserved?.length ? preserved.map(row => renderPreserved(learned, row))
      : learned.map(({ id, lane, startSeconds, endSeconds, text }) => ({ id, lane, startSeconds, endSeconds, text }));
    return { rows, draftText: { rows: learned }, provider: PLACEHOLDER_MODEL };
  }
  throw new Error(`Unsupported placeholder inference kind: ${kind}`);
}

function endpoint(value, label, loopbackOnly = false) {
  assert(typeof value === 'string' && value.trim(), `${label} is required.`);
  const url = new URL(value);
  assert(!url.username && !url.password && !url.search && !url.hash, `${label} must not contain credentials, query, or fragment.`);
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  assert(url.protocol === 'https:' || (url.protocol === 'http:' && loopback), `${label} requires HTTPS except on loopback.`);
  assert(!loopbackOnly || loopback, `${label} override is restricted to controlled loopback upstreams.`);
  return url.href.replace(/\/+$/, '');
}

/** Mode names only: reads no environment, so discovery-only runs can validate their flags. */
export function assertModes({ ai = 'placeholder', browserModels = 'placeholder', nano = 'placeholder' }) {
  assert(['placeholder', 'openrouter', 'local'].includes(ai), `Unknown --ai mode: ${ai}`);
  assert(['placeholder', 'real'].includes(browserModels), `Unknown --browser-models mode: ${browserModels}`);
  assert(['placeholder', 'real'].includes(nano), `Unknown --nano mode: ${nano}`);
}

/** The selected real provider's endpoint and credential, resolved without any network access. */
export function providerEndpoint({ ai = 'placeholder', openrouterModel, localEngineUrl, openrouterBaseURL, environment = process.env }) {
  if (ai === 'openrouter') {
    assert(typeof openrouterModel === 'string' && openrouterModel.trim(), '--ai=openrouter requires --openrouter-model.');
    const key = environment.OPENROUTER_API_KEY;
    assert(typeof key === 'string' && key.trim(), '--ai=openrouter requires OPENROUTER_API_KEY.');
    return { key, base: openrouterBaseURL ? endpoint(openrouterBaseURL, 'openrouterBaseURL', true) : OPENROUTER };
  }
  if (ai === 'local') return { base: endpoint(localEngineUrl, '--local-engine-url') };
  return {};
}
async function readBounded(res, limit = MAX_OUTPUT_BYTES) {
  assert(Number(res.headers.get('content-length') ?? 0) <= limit, 'Provider response exceeds output byte limit.');
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      assert(size <= limit, 'Provider response exceeds output byte limit.');
      chunks.push(Buffer.from(value));
    }
  } catch (error) { await reader.cancel().catch(() => {}); throw error; }
  finally { reader.releaseLock(); }
  return Buffer.concat(chunks).toString('utf8');
}
function parseChat(text, contentType) {
  let content = '';
  if (contentType.includes('text/event-stream') || /^\s*(?:data:|:)/.test(text)) {
    for (const line of text.split(/\r?\n/)) {
      if (!line.startsWith('data:')) continue;
      const data = line.slice(5).trim();
      if (!data || data === '[DONE]') continue;
      const event = JSON.parse(data);
      assert(!event.error, 'OpenRouter returned an error event.');
      const choice = event.choices?.[0];
      assert(choice?.finish_reason !== 'length', 'OpenRouter output reached the token limit.');
      content += choice?.delta?.content ?? '';
    }
  } else {
    const json = JSON.parse(text);
    assert(!json.error, 'OpenRouter returned an error response.');
    assert(json.choices?.[0]?.finish_reason !== 'length', 'OpenRouter output reached the token limit.');
    content = json.choices?.[0]?.message?.content ?? '';
  }
  assert(typeof content === 'string' && content.trim(), 'OpenRouter returned empty assistant content.');
  return JSON.parse(content.trim().replace(/^```(?:json)?\s*/, '').replace(/\s*```$/, ''));
}
function withoutCredentials(value) {
  if (Array.isArray(value)) return value.map(withoutCredentials);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).filter(([key]) => !/api.?key|authorization|cookie|token|secret/i.test(key)).map(([key, item]) => [key, withoutCredentials(item)]));
  return value;
}
function validateOutput(kind, body) {
  assert(body && typeof body === 'object', `${kind} model output must be an object.`);
  if (kind === 'draft') assert(Array.isArray(body.draftRows) && body.draftRows.every(row => typeof row.rowId === 'string' && typeof row.rewrittenText === 'string' && ['rewritten', 'unchanged', 'failed'].includes(row.status)) && body.summary && body.generationMeta, 'Invalid generated draft response.');
  if (kind === 'broker-transcribe') assert(typeof body.text === 'string' && body.text.trim(), 'Invalid generated transcription.');
  if (kind === 'broker-redistribute') assert(Array.isArray(body.results) && body.results.every(result => result.groupId && (result.ok ? typeof result.review?.acceptDraft === 'boolean' && Array.isArray(result.review.moves) : typeof result.error === 'string')), 'Invalid generated redistribution.');
  if (kind === 'review') assert(Array.isArray(body.llm?.feedback) && body.llm.feedback.every(item => typeof item.category === 'string' && typeof item.note === 'string'), 'Invalid generated review.');
  if (kind === 'review-suggestions') assert(Array.isArray(body.suggestions) && body.suggestions.every(item => ['create_template', 'update_template', 'disable_template'].includes(item.operation) && typeof item.reason === 'string' && Array.isArray(item.sourceCardIds)), 'Invalid generated template suggestions.');
  if (kind === 'e2e-transcribe') assert(Array.isArray(body.tracks) && body.tracks.length >= 1 && body.tracks.length <= MAX_SPEAKER_LANES && body.tracks.every(track => track.lane && Array.isArray(track.tokens) && track.tokens.length && track.tokens.every(token => typeof token.id === 'string' && /:\d+$/.test(token.id) && token.text && token.endSeconds > token.startSeconds)), 'Invalid shared E2E timing response.');
  if (kind === 'e2e-draft') assert(Array.isArray(body.rows) && body.rows.length && body.rows.every(row => row.id && row.lane && typeof row.text === 'string' && row.text.trim() && row.endSeconds > row.startSeconds) && Array.isArray(body.draftText?.rows), 'Invalid shared E2E draft response.');
  return body;
}

/** No credential lookup or network operation occurs unless its explicit real mode is selected. */
export async function createProviderGateway(options = {}) {
  const { ai = 'placeholder', browserModels = 'placeholder', nano = 'placeholder', openrouterModel, assertBrowserModels, assertNano, fetch: fetchImpl = globalThis.fetch, timeoutMs = 120_000, maxTokens = 2048 } = options;
  assertModes(options);
  assert(Number.isInteger(maxTokens) && maxTokens > 0 && maxTokens <= MAX_TOKENS, `maxTokens must be between 1 and ${MAX_TOKENS}.`);
  assert(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 300_000, 'timeoutMs must be between 1 and 300000.');
  if (browserModels === 'real') {
    assert(typeof assertBrowserModels === 'function', '--browser-models=real requires a validated BABEL_E2E_BROWSER_MODEL_DIR preflight.');
    await assertBrowserModels();
  }
  if (nano === 'real') {
    assert(typeof assertNano === 'function', '--nano=real requires an actual LanguageModel capability preflight.');
    await assertNano();
  }
  const { key, base } = providerEndpoint(options);
  const perform = async (url, init = {}) => {
    const signal = init.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    return fetchImpl(url, { ...init, signal, redirect: 'error' });
  };
  if (ai === 'openrouter') {
    const catalog = await perform(`${base}/models`, { headers: { Accept: 'application/json' } });
    assert(catalog.ok, `OpenRouter model capability preflight failed (HTTP ${catalog.status}).`);
    const models = JSON.parse(await readBounded(catalog, 8 * MAX_OUTPUT_BYTES)).data;
    const model = models?.find(item => item.id === openrouterModel);
    assert(model, `OpenRouter model is not available: ${openrouterModel}`);
    assert(model.architecture?.input_modalities?.includes('audio'), 'Full E2E OpenRouter mode requires an audio-capable model for transcription.');
  }
  if (ai === 'local') {
    // The local engine is a shared E2E coordinator: Gold's Remote GPU traffic passes through verbatim.
    const discovery = await perform(`${base}/v1/e2e/capabilities`, { headers: { Accept: 'application/json' } });
    assert(discovery.ok, `Local engine preflight failed (HTTP ${discovery.status}).`);
    const report = JSON.parse(await readBounded(discovery));
    assert(report.ready === true && report.protocol === SHARED_E2E_PROTOCOL, 'Local engine is not ready: start a shared E2E coordinator with a ready WebGPU worker first.');
  }
  const PASSTHROUGH_HEADERS = ['accept', 'authorization', 'content-type', 'x-babel-e2e-release', 'x-babel-local-engine', 'x-babel-remote-key', 'x-babel-request-id'];
  return {
    /** Local mode only: one shared E2E request forwarded verbatim (owner bearer included) to the configured engine. */
    async forward({ path, method, headers, body, signal }) {
      assert(ai === 'local', 'Only --ai=local forwards shared E2E requests.');
      assert(typeof path === 'string' && path.startsWith('/v1/e2e/'), 'Only shared E2E paths are forwarded to the local engine.');
      const forwarded = Object.fromEntries(PASSTHROUGH_HEADERS.filter(name => typeof headers[name] === 'string').map(name => [name, headers[name]]));
      const upstream = await perform(`${base}${path}`, { method, headers: forwarded, body: method === 'GET' || method === 'HEAD' ? undefined : body, signal });
      const text = await readBounded(upstream, 32 * MAX_OUTPUT_BYTES);
      let payload;
      try { payload = text ? JSON.parse(text) : null; } catch { payload = text; }
      return response(payload, ai, upstream.status, upstream.headers.has('retry-after') ? { 'retry-after': upstream.headers.get('retry-after') } : {});
    },
    async request({ kind, body = {}, audioTracks = [], signal }) {
      assert(KINDS.has(kind), `Unknown inference kind: ${kind}`);
      if (signal?.aborted) throw signal.reason ?? new Error('Inference aborted.');
      if (ai === 'placeholder') return response(placeholder(kind, body));
      assert(ai !== 'local', `Local engine mode serves only the shared E2E passthrough; ${kind} has no local engine and no text-provider fallback is permitted.`);
      const example = placeholder(kind, body);
      const content = [{ type: 'text', text: `Perform the requested Babel ${kind} operation on the input. Return JSON only matching this response shape, using actual inferred content, never the example/test marker. Preserve all supplied identifiers and transcript words unless correcting a draft. Do not invent audio evidence. Response shape: ${JSON.stringify(example)}\nInput: ${JSON.stringify(withoutCredentials(body))}` }];
      assert(audioTracks.length <= MAX_SPEAKER_LANES, `E2E inference accepts at most ${MAX_SPEAKER_LANES} audio tracks.`);
      for (const track of audioTracks) {
        assert(track.blob?.size <= 8 * 1024 * 1024, 'Audio upload exceeds E2E per-track byte limit.');
        content.push({ type: 'input_audio', input_audio: { data: Buffer.from(await track.blob.arrayBuffer()).toString('base64'), format: 'wav' } });
      }
      const upstream = await perform(`${base}/chat/completions`, { method: 'POST', signal, headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-Title': 'Babel Extension E2E' }, body: JSON.stringify({ model: openrouterModel, stream: true, max_tokens: maxTokens, temperature: 0, provider: { allow_fallbacks: false }, messages: [{ role: 'system', content: 'You are a Russian transcript and review assistant. Return only the requested JSON.' }, { role: 'user', content }] }) });
      const text = await readBounded(upstream);
      assert(upstream.ok, `OpenRouter inference failed (HTTP ${upstream.status}); no retry or fallback performed.`);
      const generated = validateOutput(kind, parseChat(text, upstream.headers.get('content-type') ?? ''));
      const serialized = JSON.stringify(generated);
      assert(!serialized.includes(PLACEHOLDER_MODEL) && !serialized.includes(marker), 'Real provider returned placeholder/example content instead of inference.');
      return response(generated, ai);
    }
  };
}

/**
 * Replace only heavyweight model execution (shared encoder, row/edge heads, LFM3 text decoder, word LM and offline
 * morphology); preserve native decode, resampling, the ASR frontend DSP, row assembly, decode records, hydration,
 * rendering and offscreen transport. `ts` is Gold's own TypeScript, so the parse matches the compiler that builds
 * this source. Pure decode/record seams live in `@nominy/babel-inference-core`; imported replacements are
 * declared inside the shared runtime factory so they retain its per-host state and generated helpers.
 */
export function browserInferencePlaceholderSource(source, ts) {
  const file = ts.createSourceFile('runtime.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  assert(file.parseDiagnostics.length === 0, 'Cannot parse the current browser inference runtime.');
  const replacements = new Map(), localSeams = [], declarations = new Map();
  const visit = node => {
    if (ts.isFunctionDeclaration(node) && node.name) {
      const named = declarations.get(node.name.text) ?? [];
      named.push(node);
      declarations.set(node.name.text, named);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const uniqueFunction = name => {
    const named = declarations.get(name) ?? [];
    assert(named.length === 1, `Cannot locate unique browser inference seam: ${name}`);
    return named[0];
  };
  const factory = uniqueFunction('createInferenceRuntime');
  assert(factory.body, 'Browser inference factory has no body.');
  const replaceFunction = (name, replacement) => {
    const node = uniqueFunction(name);
    assert(node.parent === factory.body, `Browser inference seam is outside the runtime factory scope: ${name}`);
    replacements.set(node.getStart(file), { end: node.end, replacement });
  };
  const replaceImportedFunction = (name, replacement) => {
    const elements = file.statements.filter(ts.isImportDeclaration).flatMap(node => {
      const bindings = node.importClause?.namedBindings;
      return bindings && ts.isNamedImports(bindings) && !node.importClause.isTypeOnly ? [...bindings.elements] : [];
    }).filter(element => element.name.text === name && !element.isTypeOnly);
    assert(elements.length === 1, `Cannot locate unique imported browser inference seam: ${name}`);
    const element = elements[0];
    replacements.set(element.getStart(file), { end: element.end, replacement: `${element.propertyName?.text ?? name} as e2eReplaced_${name}` });
    localSeams.push(replacement);
  };
  replacements.set(0, { end: 0, replacement: `import { segmentationActivityThreshold as e2ePlaceholderActivityThreshold } from '@nominy/babel-inference-core/e2e-segmentation';
import { e2eLiteralRow as e2ePlaceholderLiteralRow } from '@nominy/babel-inference-core/e2e-literal';\n` });
  // This is a marked test-boundary adapter, not evidence of GPU execution. Only disposable placeholder builds install
  // it; real-model runs use the unmodified runtime's hardware/dispatch attestation and release hashes.
  replaceFunction('requireHardwareGpu', `async function requireHardwareGpu(_required: number): Promise<void> {
  adapterDiagnostic ??= Object.freeze({ vendor: '[E2E placeholder]', architecture: 'test-only', device: 'no GPU execution',
    description: 'Synthetic inference boundary; not hardware evidence', isFallbackAdapter: false as const, shaderF16: true as const,
    maxBufferSize: Number.MAX_SAFE_INTEGER, maxStorageBufferBindingSize: Number.MAX_SAFE_INTEGER });
}`);
  replaceFunction('encodeSharedLane', `async function encodeSharedLane(lane: string, captured: InferenceAudioTrack, maxDurationSeconds: number | null,
  _model: E2EModel, angles: boolean, callbacks?: InferenceCallbacks): Promise<SharedLane> {
  activePipelineLane = lane;
  if (!captured.originalBlob?.size) throw new Error(\`Audio for speaker "\${lane}" is missing. Reload the task and try again.\`);
  emitInferenceProgress(callbacks, { phase: 'decoding-audio', lane, completed: 0, total: 1, unit: 'lanes' });
  const audio = await prepareDraftAudio(captured.originalBlob, maxDurationSeconds), frames = sharedFrameCount(audio.raw.length);
  pipelineAudioInputs.push(Object.freeze({ lane, ...audio.inputAudio }));
  emitInferenceProgress(callbacks, { phase: 'decoding-audio', lane, completed: 1, total: 1, unit: 'lanes' });
  if ((await dependencies.modelFiles.getDescriptor())?.source.e2e[${JSON.stringify(E2E_INFERENCE_ERROR_MARKER)}]) {
    throw new Error('[E2E placeholder] Controlled model inference failure.');
  }
  // Placeholder rows and text read no encoder output, so the lane caches no features or scores.
  const cached: SharedLane = { ...audio, lane, frames, features: new Uint16Array(0), logProbs: new Uint16Array(0),
    angleLogits: angles ? new Uint16Array(0) : null, db: segmentationDbfs(audio.raw) };
  const plans = sharedEncoderWindows(audio.raw.length);
  emitInferenceProgress(callbacks, { phase: 'shared-encoder', model: E2E_GRAPH_PATH, lane, completed: 0, total: plans.length, unit: 'owned windows' });
  const features = prepareAsrChunks(plans.map(plan => audio.raw.subarray(plan.startSample, plan.endSample)));
  try {
    for (let index = 0; index < plans.length; index++) {
      if ((await features.next()).done) throw new Error('Feature lookahead omitted an owned encoder window.');
      await e2ePlaceholderGraphRun('e2e');
      emitInferenceProgress(callbacks, { phase: 'shared-encoder', model: E2E_GRAPH_PATH, lane, completed: index + 1, total: plans.length, unit: 'owned windows' });
    }
  } finally { await features.return(); }
  return cached;
}

/** A marked graph call: the graph's transport-verified bytes, no neural execution, an e2eFixture placement record. The
 * LLM-only encoder is the release's e2e graph with the bundle's byte patch, so its transport bytes are those two files;
 * its record carries the patch's pinned hash (the synthetic sidecar declares no real patched-graph identity). */
async function e2ePlaceholderGraphRun(key: GraphKey): Promise<void> {
  activePipelineSignal?.throwIfAborted();
  requestedGraphs.add(key);
  const path = NEURAL_GRAPHS[key];
  let sha256 = (INFERENCE_RELEASE.graphs as Readonly<Record<string, string>>)[path];
  if (key === 'llmEncoder') {
    await cachedArrayBuffer(E2E_GRAPH_PATH);
    await cachedArrayBuffer(LFM3_LLM_ENCODER_PATCH_PATH);
    sha256 = (INFERENCE_RELEASE.resources as Readonly<Record<string, string>>)[LFM3_LLM_ENCODER_PATCH_PATH];
  } else await cachedArrayBuffer(path);
  const runs = (placementDiagnostics.get(path)?.verifiedRuns ?? 0) + 1;
  placementDiagnostics.set(path, Object.freeze({ path, sha256,
    e2eFixture: true, notGpuExecution: true, requiredGpuNodes: 1, verifiedGpuNodes: 1, gpuPrograms: 1,
    allowedHostMetadataNodes: 0, storageAliasNodes: 0, constantNodes: 0, verifiedRuns: runs, executedRuns: runs }));
}

interface E2EPlaceholderWord { text: string; startSeconds?: number; endSeconds?: number }
/** Placeholder rows carry their words: spec-scripted (lane-relative seconds), otherwise the marked default. */
type E2EPlaceholderRow = LearnedRow & { e2eWords?: readonly E2EPlaceholderWord[] };
const E2E_PLACEHOLDER_WORDS: readonly E2EPlaceholderWord[] = ['тестовая', 'запись', 'e2e'].map(text => ({ text }));

async function e2eScriptedLaneWords(durationSeconds: number): Promise<E2EPlaceholderWord[] | null> {
  const cache = await caches.open(${JSON.stringify(E2E_LOCAL_ASR.cache)});
  const script = await cache.match(${JSON.stringify(E2E_LOCAL_ASR.script)});
  if (!script) return null;
  const queue = await script.json() as E2EPlaceholderWord[][];
  const log = await cache.match(${JSON.stringify(E2E_LOCAL_ASR.log)});
  const calls = log ? await log.json() as Array<{ durationSeconds: number }> : [];
  await cache.put(${JSON.stringify(E2E_LOCAL_ASR.log)}, new Response(JSON.stringify([...calls, { durationSeconds }])));
  const words = queue.shift();
  await cache.put(${JSON.stringify(E2E_LOCAL_ASR.script)}, new Response(JSON.stringify(queue)));
  if (!words) throw new Error('[E2E placeholder] The scripted local ASR responses are exhausted.');
  return words;
}

/** Unit frames [start, end) on a row's decode window: the scripted words' own times when each unit is one timed word,
 * otherwise spread evenly over the row (over the whole window when the row has fewer frames than units). */
function e2ePlaceholderFrames(row: LearnedRow, window: RowDecodeWindow, totalFrames: number, count: number,
  words: readonly E2EPlaceholderWord[]): Array<[number, number]> {
  if (words.length === count) {
    const timed: Array<[number, number]> = [];
    const frame = (seconds: number) => Math.round((seconds * SAMPLE_RATE - window.frameOriginSample) / SHARED_FRAME_SAMPLES);
    for (const { startSeconds, endSeconds } of words) {
      if (startSeconds === undefined || endSeconds === undefined) break;
      const start = Math.max(timed.at(-1)?.[1] ?? 0, frame(startSeconds)), end = Math.max(start + 1, frame(endSeconds));
      if (end > window.frames) break;
      timed.push([start, end]);
    }
    if (timed.length === count) return timed;
  }
  const [rowFirst, rowEnd] = rowFrameSpan(row, totalFrames);
  const [first, end] = count <= rowEnd - rowFirst ? [rowFirst - window.firstFrame, rowEnd - window.firstFrame] : [0, window.frames];
  return Array.from({ length: count }, (_, index): [number, number] =>
    [first + Math.floor(index * (end - first) / count), first + Math.floor((index + 1) * (end - first) / count)]);
}`);
  // Without a row head, rows follow the lane energy: a 40 ms frame is inside when one of its 10 ms frames clears the
  // lane's activity threshold. Gold's candidate decoder, RMS refinement and edge fallback padding stay real.
  replaceFunction('inferLearnedRows', `async function inferLearnedRows(own: SharedLane, _peer: SegmentationPeer<Uint16Array> | null, callbacks?: InferenceCallbacks): Promise<LearnedRow[]> {
  if (!own.frames) return [];
  await getSegmentationModel();
  await e2ePlaceholderGraphRun('segmentation');
  const scripted = await e2eScriptedLaneWords(own.durationSeconds);
  let rows: E2EPlaceholderRow[];
  if (scripted) {
    const start = Math.max(0, Math.round(Math.min(...scripted.map(word => word.startSeconds ?? 0)) * SAMPLE_RATE));
    const end = Math.min(own.raw.length, Math.round(Math.max(...scripted.map(word => word.endSeconds ?? own.durationSeconds)) * SAMPLE_RATE));
    rows = scripted.length && end > start ? [{ startSample: start, endSample: end, e2eWords: scripted }] : [];
  } else {
    const threshold = e2ePlaceholderActivityThreshold(own.db), probabilities = new Float32Array(own.frames * 3);
    for (let frame = 0; frame < own.frames; frame++) {
      for (let at = frame * 4; at < Math.min(own.db.length, frame * 4 + 4); at++) if (own.db[at] >= threshold) probabilities[frame * 3] = 1;
    }
    const candidates = segmentationCandidates(probabilities, own.db);
    rows = learnedRowSamples(assembleSegmentationRows(candidates, candidates.map(() => null), candidates.map(() => null)));
  }
  emitInferenceProgress(callbacks, { phase: 'learned-rows', model: NEURAL_GRAPHS.segmentation, lane: own.lane,
    completed: own.frames, total: own.frames, unit: 'frames' });
  if (!rows.length) return [];
  await e2ePlaceholderGraphRun('edges');
  emitInferenceProgress(callbacks, { phase: 'learned-edges', model: NEURAL_GRAPHS.edges, lane: own.lane,
    completed: rows.length * 2, total: rows.length * 2, unit: 'edges' });
  return rows;
}`);
  replaceImportedFunction('timingRowChunk', `function timingRowChunk(own: Pick<SharedLane, 'frames' | 'logProbs' | 'angleLogits'>, row: LearnedRow, segmentIndex: number,
  window: RowDecodeWindow, model: E2EModel, _resources: E2ETextResources): DecodedChunk {
  const { firstFrame: _firstFrame, frames, ...clock } = window, words = (row as E2EPlaceholderRow).e2eWords ?? E2E_PLACEHOLDER_WORDS;
  const spans = e2ePlaceholderFrames(row, window, own.frames, words.length, words);
  return { segmentIndex, ...clock, frames, units: words.map((word, index) => ({ text: word.text, startFrame: spans[index]![0],
    endFrame: spans[index]![1], angleProbs: new Array<number>(model.config.angleClasses.length).fill(0) })) };
}`);
  // The LLM row text is the row's words verbatim; units are the literal parser's surfaces of that text, so the decode
  // record, hydration and rendering stay Gold's own. The declaration picks the encoder graph (the LLM-only encoder when
  // declared) and the piece size as in the real runtime; ctcHint and speculation only steer real generation.
  replaceFunction('transcribeLlmRow', `async function transcribeLlmRow(own: SharedLane, rows: readonly LearnedRow[], segmentIndex: number, _decoder: Lfm3Decoder,
  declaration: TextDecoderDeclaration, model: E2EModel, _resources: E2ETextResources, callbacks?: InferenceCallbacks): Promise<DecodedLlmChunk | null> {
  const row = rows[segmentIndex]!;
  const window = rowDecodeWindow(row, own.frames, rows[segmentIndex - 1]?.endSample ?? null, rows[segmentIndex + 1]?.startSample ?? null);
  if (!window) return null;
  const words = (row as E2EPlaceholderRow).e2eWords ?? E2E_PLACEHOLDER_WORDS, text = words.map(word => word.text).join(' ');
  const samples = own.raw.subarray(row.startSample, row.endSample), pieces: L0LlmChunk['pieces'] = [];
  // A release that ships the LLM encoder patch declares it as the row encoder; Gold's synthetic declaration omits the
  // encoder entry while its bundle (every release file) carries the patch, which Gold's GPU-evidence audit then requires.
  const encoderKey = declaration.encoder || currentBundleFiles.has(LFM3_LLM_ENCODER_PATCH_PATH) ? 'llmEncoder' as const : 'e2e' as const;
  const wholeRowSamples = declaration.wholeRowMaxSeconds === undefined ? undefined : Math.floor(declaration.wholeRowMaxSeconds * SAMPLE_RATE);
  for (const [start, end] of llmRowPieces(samples, row.endSample - row.startSample, SAMPLE_RATE, wholeRowSamples)) {
    activePipelineSignal?.throwIfAborted();
    await e2ePlaceholderGraphRun(encoderKey);
    emitInferenceProgress(callbacks, { phase: 'row-llm', model: 'lfm3', lane: own.lane, clip: segmentIndex + 1,
      completed: 1, total: 1, unit: 'generated tokens', phaseCompleted: true });
    if (pipelineTextDecoder) { pipelineTextDecoder.runs++; pipelineTextDecoder.stopped++; }
    pieces.push({ startSample: row.startSample + start, endSample: row.startSample + end, generatedTokens: 0, stoppedBy: 'stop' });
  }
  const { firstFrame: _firstFrame, frames, ...clock } = window, literal = e2ePlaceholderLiteralRow(text, model.targets!.document);
  const spans = e2ePlaceholderFrames(row, window, own.frames, literal.units.length, words);
  return { segmentIndex, ...clock, frames, text, alignment: 'uniform', approximateUnits: [], pieces,
    units: literal.units.map((unit, index) => ({ text: unit.surface, startFrame: spans[index]![0], endFrame: spans[index]![1] })) };
}`);
  // Released decoder files, text resources, offline morphology and the word LM are model artifacts too; the fixture
  // bundle carries hash-verified transport bytes only. Read them through the verified cache, never as models.
  replaceFunction('getLfm3Decoder', `function getLfm3Decoder(declaration: TextDecoderDeclaration): Promise<Lfm3Decoder> {
  lfm3DecoderPromise ??= (async () => {
    await requireHardwareGpu(declaration.requiredBufferBytes);
    const files = [declaration.textAssets, declaration.vocab, declaration.graph, ...declaration.externalData.map(item => item.file)];
    for (const [index, file] of files.entries()) {
      emitInferenceProgress(activePipelineCallbacks, { phase: 'loading-text-decoder', model: declaration.graph, completed: index, total: files.length, unit: 'files' });
      await cachedArrayBuffer(file);
    }
    emitInferenceProgress(activePipelineCallbacks, { phase: 'loading-text-decoder', model: declaration.graph, completed: files.length, total: files.length, unit: 'files' });
    return { e2eFixture: true, release: async () => undefined } as unknown as Lfm3Decoder;
  })().catch(error => { lfm3DecoderPromise = null; throw error; });
  return lfm3DecoderPromise;
}`);
  replaceFunction('getTextResources', `async function getTextResources(): Promise<E2ETextResources> {
  textResourcesPromise ??= (async () => {
    emitInferenceProgress(activePipelineCallbacks, { phase: 'loading-text-resources', completed: 0, total: 1, unit: 'resources' });
    for (const path of currentBundleFiles) if (path === E2E_TEXT_RESOURCES_PATH || path.startsWith('morphology/')) await cachedArrayBuffer(path);
    emitInferenceProgress(activePipelineCallbacks, { phase: 'loading-text-resources', completed: 1, total: 1, unit: 'resources' });
    return { numeralValues: {}, casefold: {}, morphology: { lookup: () => ({ lemma: '', dateWord: false, yoForms: [] }) } } as unknown as E2ETextResources;
  })().catch(error => { textResourcesPromise = null; throw error; });
  return textResourcesPromise;
}`);
  replaceFunction('getE2ESearch', `async function getE2ESearch(): Promise<{ lm: E2ELanguageModel; params: E2ELmSearchParams }> {
  e2eSearchPromise ??= cachedJson(E2E_DECODER_PATH).then(async decoder => {
    const params = decoderSearchParams(decoder);
    await cachedArrayBuffer(E2E_LM_PATH);
    return { lm: { e2eFixture: true } as unknown as E2ELanguageModel, params };
  }).catch(error => { e2eSearchPromise = null; throw error; });
  return e2eSearchPromise;
}`);
  replacements.set(factory.body.getStart(file) + 1, { end: factory.body.getStart(file) + 1,
    replacement: localSeams.map(seam => `\n${seam}\n`).join('') });
  let output = source;
  for (const [start, { end, replacement }] of [...replacements].sort(([left], [right]) => right - left)) {
    output = output.slice(0, start) + replacement + output.slice(end);
  }
  return output;
}

/** Playwright init function: the only replaced browser API is heavyweight LanguageModel inference. */
export function browserModelInitScript() {
  const text = '[E2E placeholder] Проверенная тестовая запись.';
  class E2EPlaceholderLanguageModel {
    static e2ePlaceholder = true;
    static async availability() { return 'available'; }
    static async create() { return new E2EPlaceholderLanguageModel(); }
    destroyed = false;
    async prompt(messages, options = {}) {
      if (this.destroyed) throw new Error('LanguageModel session was destroyed.');
      if (options.signal?.aborted) throw options.signal.reason;
      if (options.responseConstraint?.properties?.acceptDraft) {
        const promptText = messages.flatMap(message => typeof message.content === 'string'
          ? [message.content]
          : (message.content ?? []).filter(part => part.type === 'text' && typeof part.value === 'string').map(part => part.value)).join('\n');
        const rows = [...promptText.matchAll(/^index=(\d+) \|[^\n]* \| draftText=("(?:[^"\\]|\\.)*")$/gm)]
          .map(match => ({ index: Number(match[1]), text: JSON.parse(match[2]) }));
        const canMove = rows.length >= 2 && rows[0].index === 1 && rows[1].index === 2
          && /\S[\s\S]*[.!?][»"')\]]*\s*$/u.test(rows[0].text);
        return JSON.stringify({
          acceptDraft: !canMove,
          moves: canMove ? [{ fromIndex: 1, toIndex: 2, sentenceCount: 1 }] : [],
          notes: '[E2E placeholder]'
        });
      }
      return JSON.stringify({ text });
    }
    promptStreaming(_messages, options = {}) {
      const destroyed = this.destroyed;
      return new ReadableStream({ start(controller) {
        if (destroyed || options.signal?.aborted) { controller.error(options.signal?.reason ?? new Error('LanguageModel session was destroyed.')); return; }
        controller.enqueue(text.slice(0, 18)); controller.enqueue(text.slice(18)); controller.close();
      } });
    }
    destroy() { this.destroyed = true; }
  }
  Object.defineProperty(globalThis, 'LanguageModel', { configurable: true, value: E2EPlaceholderLanguageModel });
}
