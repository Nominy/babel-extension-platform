import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { productDir, productRequire } from './build.mjs';

/** The hash-valid failing bundle is marked in its manifest's unpinned model provenance (`source.e2e`). */
export const E2E_INFERENCE_ERROR_MARKER = 'e2e-model-inference-error';
const LABEL = 'e2e-placeholder';
const SIDECAR_PATH = 'e2e/e2e-tag.json';
const LLM_TEXT_DECODER_PATH = 'e2e/text-decoder.json';

let goldBundleModule;
/** Gold's own synthetic bundle (tests/fixtures/local-model-bundle.ts): it covers every file of the checkout's current
 * release and passes Gold's install-time shape admission, so this fixture follows Gold's release schema. */
function goldBundleFixtures() {
  goldBundleModule ??= (async () => {
    const { tsImport } = await import(pathToFileURL(productRequire('gold').resolve('tsx/esm/api')).href);
    return tsImport(pathToFileURL(path.join(productDir('gold'), 'tests/fixtures/local-model-bundle.ts')).href, import.meta.url);
  })().catch(error => { goldBundleModule = undefined; throw error; });
  return goldBundleModule;
}

/**
 * The e2e-tag sidecar the runtime parses (geometry and graph I/O of an LLM-text or CTC-text release) around Gold's
 * synthetic CTC head. Decode settings come from Gold's checked-in decode fixture; every angle class gets a threshold.
 */
function runtimeSidecar(head, decode, e2e, graph, llm) {
  const pieces = head.pieces ?? decode.pieces, angleClasses = head.angleClasses ?? decode.angleClasses;
  const tensor = (name, dtype, shape) => ({ name, dtype, shape });
  return {
    ...decode, ...head, e2eFixture: true, notAnInferenceModel: true,
    graphSha256: graph.sha256, graphBytes: graph.bytes,
    pieceIsWordStart: head.pieces ? pieces.map(piece => piece.startsWith(' ')) : decode.pieceIsWordStart,
    thresholds: Object.fromEntries(angleClasses.map(tag => [tag, decode.thresholds[tag] ?? 0.5])),
    checkpoint: { sha256: e2e.checkpointSha256, configSha256: e2e.checkpointConfigSha256 },
    geometry: { sample_rate: 16000, frame_stride_samples: 640, audio_dim: 768, chunking: { core_samples: 320000, context_samples: 64000 } },
    io: {
      inputs: [tensor('features', 'float16', [1, 64, 'T']), tensor('feature_lengths', 'int64', [1]),
        ...llm ? [tensor('audio_token_count', 'int64', [1])] : []],
      outputs: [tensor('log_probs', 'float16', [1, 'F', head.numClasses ?? decode.numClasses]), tensor('encoded_lengths', 'int64', [1]),
        tensor('encoder_features', 'float16', [1, 'F', 768]),
        ...llm ? [tensor('audio_embeddings', 'float', ['N', 2048])] : [tensor('angle_logits', 'float16', [1, 'F', angleClasses.length])]]
    }
  };
}

/**
 * Marked transport bytes for the current Gold release, never inference models: manifest validation, byte hashing,
 * staged cache installation, shape admission and invalidation stay real. Only disposable placeholder builds pin these
 * hashes (build.mjs); the placeholder runtime (providers.mjs) replaces every neural execution.
 */
export async function browserModelFixture(inferenceError = false) {
  const { createSyntheticPrivateBundle } = await goldBundleFixtures();
  // The decode sidecar fixture ships with Gold's inference core package (@nominy/babel-inference-core).
  const decode = JSON.parse(await readFile(productRequire('gold').resolve('@nominy/babel-inference-core/test-fixtures/e2e/e2e-tag.json'), 'utf8'));
  const base = createSyntheticPrivateBundle(LABEL);
  // The CTC head of Gold's default synthetic sidecar (LLM-text releases); the graph identity is the bundle's own.
  const head = JSON.parse(Buffer.from(base.contents[SIDECAR_PATH]).toString('utf8'));
  const llm = LLM_TEXT_DECODER_PATH in base.contents;
  const { manifest, contents } = createSyntheticPrivateBundle(LABEL, {
    sidecar: graph => runtimeSidecar(head, decode, base.manifest.source.e2e, graph, llm)
  });
  const files = new Map(Object.entries(contents).map(([file, bytes]) => [file, Buffer.from(bytes)]));
  const marker = inferenceError
    ? { [E2E_INFERENCE_ERROR_MARKER]: createHash('sha256').update('explicit deterministic heavyweight boundary failure').digest('hex') } : {};
  return { files, manifest: { ...manifest, e2eFixture: true, notAnInferenceModel: true,
    ...(inferenceError ? { negativeFixture: 'invalid-inference-model' } : {}),
    source: { ...manifest.source, e2e: { ...manifest.source.e2e, ...marker } } } };
}
