# Babel Extension Platform

## Install

Requires Node.js 22.14+. From this directory:

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run publish:dry-run
```

Packages are ESM source; there is no separate compile step. Consumers install the local `file:` dependencies from their own directories after this workspace is installed.

## Selected native audio contract

`@nominy/babel-babel-runtime` exports native audio state/capture protocol **v2**. State is published through `data-babel-audio-enhancement` and `babel-audio-enhancement-state`, scoped by review action. `strength` is the committed integer Enhanced percentage0..100; `desiredStrength` is the requested commit, not a held UI preview. Strength0 retains exact Original bytes and an empty `variantKey`; strength100 retains full Enhanced bytes and its model/source hash; intermediate strengths use SHA256 of `['zip-linear-pcm16-v1', fullPairVariantKey, strength]`. Nonzero recognition/draft identities remain separate; Original identity is unchanged. Obsolete mode/desiredMode/selectMode APIs are removed.

Enhancement covers every native speaker lane of a task: 1 to 8 tracks, each bound by its native track id (never position or label) and carried as `audio:1` … `audio:N` in lane order on multipart wires. A task with no lanes or more than 8 fails explicitly; lanes are never truncated. The full Enhanced identity hashes the model and the sorted `[trackId, sourceSha256]` list, so two-lane identities and Gold's two-lane cache entries are unchanged.

Helper's MAIN-world `page.audio-enhancement` service exposes `selectStrength`, owns every lane's native player and retained endpoint bytes, and commits linear PCM blends after sequential per-lane loads. Active capture is unavailable during mix preparation, pending desired selection, lane switching, or native-buffer mismatch; settled rollback errors expose only the previous committed lane set. `selection: 'original'` always returns retained Originals, even during a pending mix. Gold owns the packaged model and caches only the full enhanced lane set; no mixed-history cache or inference rerun is added.

Optional `pairedVariantKey` binds the full Enhanced model/source identity to the bridge-verified Originals with identical sample clocks at every strength. Every lane's source hash, sample rate, frame count, WAV header and byte digest must validate before it is published; reset removes it. Playback timing may use pins from another strength of that exact Enhanced identity, but strict ASR/timing lookup and active capture remain committed-strength-specific. Playback projection does not publish fake recognition results.

Optional `AudioEnhancementState.progress` carries validated queue/cache-lookup/cache-hit/model/inference/encoding/transfer stages, a nonempty track identity, and exact completed/total window counts. Cache stages require zero inference counts. Progress is not a source revision: timing and waveform caches remain keyed by the selected audio variant. Completion counts certify inference work, not native-player commit. Optional result `cacheStatus`/`cacheMessage` distinguish a validated hit, stored entry, or readable storage warning without changing source identity.

Enhancement no longer depends on Review Grader or its version/identity; the obsolete access protocol and provider are removed. New native enhancements start at 90% Enhanced / 10% Original. Helper confirms each user transition to 100% before publishing a selection, preserving the current audio until approval. Shared `confirmDialog` accepts an optional abort signal so navigation, superseding choices and teardown remove stale dialogs; modal keyboard events are isolated from page hotkeys.


## Native playback and session reads

`parseBabelRoute().isTranscriptionRoute` accepts `/transcription` and its child
routes, plus `/projects/:projectId/work` (with an optional trailing slash).
Project lists, project detail pages and other project subroutes are not editor
routes. A work URL can redirect to transcription; either entry still requires
the same current native session before editing. The project ID is not a review
action ID, and route recognition never grants write permission.

`readBabelSessionState` reads the committed workbench, panel and transcript
permissions without serializing pending Slate text or native undo state.
Native binding readers retain only component locations: each call follows the
current root's child/sibling links and reads current props, including same-task
readonly changes and remounts. Missing components fail closed. Playback retains
unchanged WaveSurfer membership, not clock samples; in-place source replacement
and track removal are observed on the next read. Native seek/play/speed callbacks
remain responsible for synchronized transport. Retained callbacks reject a replaced
root family, recording identity/URL, or wave membership before invoking the
current committed handler. `zoomValue` is the native scalar and `setZoom(number[])`
delegates to the task toolbar, not an arbitrary ancestor slider.
`waveTracks` retains the actual registry key beside each waveform; consumers must
not associate filtered/late-mounted waves with recordings by array position.
Reassigning an existing wave to another key invalidates `isCurrent()`.
`readBabelAnnotationBindings` reads the current task and committed annotation array
without materializing pending Slate text, native history or controller bindings.
It is intended for content-revision/render invalidation, not edit authorization.
`readBabelTurnIdentity` likewise reads only current row metadata and permissions.
Its per-array ID index validates the requested ID at its current array position;
replacement rows are read directly and moved/deleted/renamed IDs trigger index
rediscovery. Timing, selection, track labels and readonly state are never cached.
Missing IDs are not cached, so later in-place insertion is immediately visible.
Current bindings distinguish `isEditing` (native `editingId`) from `isActive`.
They require the current activation/deactivation/selection callbacks and retain
native row-local Slate history separately from the global annotation history.
Read-only authority still blocks Helper writes when native local-only editing is enabled.

`readBabelTrackBindings().isCurrent()` uses the same root/task/source/membership
authority while remaining valid across UI-only mute/collapse/filter/zoom commits.
Consumers confirm those commits through `subscribeBabelEditorCommits`, not polling.
Native `muted`/`onToggleMute` own per-track mute state and its toggle.
`isolation.hearsOnlyThis`/`isolation.onHearOnlyThis` instead own the separate
“hear only this track” action; they must not substitute for mute.
Track IDs and waveform shadow hosts must match exactly; a visible peer is
not a replacement for a retired requested track.

Current native `controller.split(id, seconds, texts, sourceText)` returns the two
created IDs or `null`; the transcript handler's Boolean result is a different
contract. Plain text updates preserve annotation metadata. Warning assertions and
occurrence-specific signal answers remain distinct native operations; the current
editor has no word acknowledgement (consensus low-confidence words were removed).
The recreation uses explicit API descriptors; unsupported external requests
fail rather than simulating successful native mutations.


The native-only `shared session and playback hot-path measurement` browser test
attaches per-read full-transcript/session/turn-identity/playback timings and live two-track
clock samples; it checks filter identity and avoids enumerating annotation DOM
nodes during polling. Run it without paid providers or extra models:

```sh
npm run e2e -- native.spec.mjs --project=chromium-native --grep="shared session and playback hot-path measurement"
```

## Browser checks

Browser checks need the [local recreation capture](#local-only-data). Install
dependencies in Helper, Gold Drafting, and Review Helper before running:

```sh
npm --prefix ../../babel-helper-extension-repo ci --ignore-scripts
npm --prefix ../../drafting/gold-drafting-extension ci --ignore-scripts
npm --prefix ../../reviewer/review-interceptor-extension ci --ignore-scripts
npm run e2e:install:browser
npm run e2e:install:recreation
npm run e2e -- --list
npm run e2e
# Focused/headed run:
npm run e2e -- appearance.spec.mjs --headed
```

For Review Grader, also run `npm --prefix ../../reviewer/babel-review-grader-extension ci --ignore-scripts`, then `npm run e2e -- --grader`.

To verify a committed Gold checkout without touching concurrent working-tree edits,
set `BABEL_E2E_GOLD_DIR` to that checkout's absolute directory. Its sources, model
fixtures, dependencies and Playwright specs are selected together; install its
dependencies first. Helper and Review continue using their normal sibling checkouts.

`npm run e2e -- --help` lists options without builds, services, or a browser. Runs use temporary builds/profiles and muted Chromium, never a user Chrome profile. Native extension permission-dialog checks are headless-only. Failure screenshots, scenario state and browser/network diagnostics are retained under `packages/babel-extension-e2e/node_modules/.cache/babel-e2e`; the output prints the directory.

Detailed tracing is off by default to avoid recording full DOM/network snapshots
for every passing test. Opt in with standard Playwright `--trace=on` to retain
traces for passing and failing tests, or `--trace=retain-on-failure` to record
every test but keep traces only on failure. Playwright owns trace startup,
shutdown and attachments for the isolated persistent contexts; no second
fixture recorder runs. Explicitly retained passing artifacts are kept in the
same cache. Functional assertions, uncaught-error checks and independent
5000ms teardown diagnostic deadlines apply in either mode.

Parallelize with separate runner invocations, each selecting disjoint projects or
test files, rather than increasing `--workers` inside one runner. Each invocation
gets its own scenario backend, frontend, temporary builds and browser profiles;
tests within an invocation share mutable scenario state. Start with two concurrent
invocations, for example `--project=chromium-gold` alongside
`--grader --project=chromium-native --project=chromium-review`. Keep real GPU
inference runs separate from this concurrency to avoid resource contention.
Each browser context also owns its proxy's upstream connection pool: canceled
responses and context teardown release only that context's traffic. External
origins, TLS tunnels and browser access to scenario control/reset endpoints
remain denied; allowed backend error statuses pass through unchanged.

Helper's focused native replacement smoke is
`npm run e2e -- --project=chromium-helper replacement-popup.spec.mjs`.
It exercises the packaged popup document against the real local native editor:
saved ordering, tag/whole-word replacement, hidden lanes, recovery and Undo.
Chromium's action popup is not exposed as a Playwright Page target, so this check
loads the same extension popup document in an inactive tab while retaining the
Babel tab as the active native target. No third-party replacement package is used.

Gold's Remote GPU is the scenario server's shared E2E surface (`/v1/e2e/*`),
the coordinator protocol of `drafting/l0-draft-engine` (`e2e_swarm.py`):
discovery reports per-operation readiness for the release the lineup's Gold
build pins (`X-Babel-E2E-Release`; another pin answers 426); timing takes the
declared Original WAVs under the owner's bearer, answers CTC timing with its
owner-only `/v1/e2e/queue/:id` record and caches it per owner; drafting is LLM
row text only (`text: "llm"`), answering 428 `original-audio-required` until
the task's Original audio is re-sent once and rendering later drafts and
preserved rows from that cached LLM text. Results carry the provenance Gold
validates (release, WebGPU without CPU fallback, Original audio, `llm`) and
are marked `e2eFixture`. Scenario `remoteGpu` (reset overrides or live
`control({ remoteGpu })`) switches `ready` (no ready worker: 503),
`drafting` (no LLM capacity: 503 `no-llm-drafting-capacity`) and `release`
(another, timing-only release). Route controls (`delayMs`, `error`,
`holdResponse`, `queuedMs`/`runningMs`) apply per path.

Scenarios default to two native speaker tracks. Reset override `{ speakerCount: N }`
(N = 1…8, e.g. `babel.reset('baseline', { speakerCount: 3 })`) loads tracks
`speaker-1`…`speaker-N` with tone/silence media at `/audio/speaker-N.wav`;
speakers beyond 2 get one turn at 10.5–11.5 s. Other counts fail the reset.
`audio.laneCount` independently limits how many of those tracks serve audio
(default: all), for partial-audio cases.

### Local-only data

Under `packages/babel-extension-e2e/fixtures/recreation/`, keep these files local:

- `app/src/recovered/generated/` contains the authorized editor capture:
  webpack factories, adapter mapping and provenance, styles, fonts and worklet.
- `manifest.json` and `manifest.sha256` describe and verify the snapshot.

Restore those paths from a matching private fixture. The owner's workspace
capture script (`.runs/editor-update-20261209/refresh-fixture.mjs` for this
capture) refreshes the generated assets from the owner's capture files. Run
`npm run e2e:install:recreation`, then
`npm run snapshot:refresh --workspace @nominy/babel-extension-e2e` to rebuild
the local manifests against the current scaffold. Refresh also re-seals a
restored capture after a deliberate scaffold change. It does not fetch files.
The scaffold is byte-pinned by `.gitattributes`; do not re-seal just to bless
unintended line-ending conversions.

Without this data the browser projects report Playwright skips, app build and
launch report the missing capture, and workspace unit tests still run. There is
no fallback editor. Consumers can check `moduleSources.ts` at the path above or
call `recreationAvailable()` from `@nominy/babel-extension-e2e/recreation-snapshot`.
The Gold host integration additionally needs the installed sibling Gold Drafting
checkout; it skips in a standalone checkout.

All four browser projects use the capture; `--grader` adds Review Grader cases.
Submission checks use genuine local audio to satisfy the listening gate.
The recreation registers unchanged factories through the native webpack chunk
boundary, so Helper's exact-version rendering integration is exercised rather
than bypassed. Its tRPC facade uses captured native query/mutation key shapes,
including pending-query identification and prefix-based cache invalidation.
Babel's build runs React 19.3.0-canary-278794d7-20261002 with React Compiler memo caches, so the recreation pins
`react`/`react-dom` to that exact canary (an `overrides` entry lets npm accept it for peers declared as `^18 || ^19`);
`next/navigation`, `next/image` and `next/link` are local host adapters (Next's
app router is not hosted).
Only verified complete lazy registrations can resolve;
unknown chunks still fail explicitly. The editor's Docs panel uses
`project.listProjectDocuments` and `project.getProjectDocument` with native Markdown/media
rendering. Route coverage mounts this same captured editor at both supported URL shapes;
it does not claim to reproduce an unobserved account-specific editor variant.
Production adapters use native turn/Slate bindings;
the suites retain persistence, undo, readonly and stale-task assertions.
The native-only draft-first hydration regression remains visible; Helper and
Review independently acquire the shared hydration gate to protect their users.

## Real inference checks

Defaults use placeholder inference and require no paid provider. Real modes require explicit flags and provisioned models; unavailable prerequisites fail rather than falling back.

```sh
# Requires OPENROUTER_API_KEY; may incur charges.
npm run e2e -- --ai=openrouter --openrouter-model=PROVIDER/MODEL --speech-fixtures=/path/to/speech

# Start a shared E2E coordinator with a ready WebGPU worker first; Remote GPU traffic passes through verbatim.
npm run e2e -- --ai=local --local-engine-url=http://127.0.0.1:8767 --speech-fixtures=/path/to/speech

# Set BABEL_E2E_BROWSER_MODEL_DIR to the real model bundle directory.
npm run e2e -- --browser-models=real --speech-fixtures=/path/to/speech

# Requires the production audio/text LanguageModel capability in a fresh profile.
npm run e2e -- --nano=real --browser-executable=/path/to/chromium --speech-fixtures=/path/to/speech
```

The browser model directory needs a `manifest.json` for the bundle schema released in Gold's `model-release.json` (currently `babel-e2e-tag-bundle-v2`), every graph and resource that release pins, and `sample-russian-15s.wav` (mono PCM16, at most 15 seconds). Requests use the versioned model path from Gold's `model-release.json`. Nano requires explicitly supplied speech and an already available audio/text model; it does not download a model or reuse a user profile.

For speech-dependent checks, `--speech-fixtures` points to a directory with two authorized mono PCM16 WAVs of matching rate/duration and this `manifest.json` structure (annotation bounds must fit the audio):

```json
{
  "schema": "babel-e2e-speech-v1",
  "tracks": [
    { "speaker": 1, "path": "speaker-1.wav" },
    { "speaker": 2, "path": "speaker-2.wav" }
  ],
  "annotations": [
    {
      "id": "speech-row-1",
      "processedRecordingId": "speaker-1",
      "startTimeInSeconds": 0.5,
      "endTimeInSeconds": 2.5,
      "content": "Явно предоставленная тестовая речь."
    }
  ]
}
```

Default media is tones/silence, not speech. Credentials alone never enable paid calls. The runner does not capture live audio or read user Chrome data.

Placeholder browser builds bind synthetic, explicitly marked model bytes only
inside disposable artifacts; production release hashes and model verification
are untouched. The placeholder bundle is Gold's own synthetic bundle
(`tests/fixtures/local-model-bundle.ts`, loaded with Gold's `tsx`) with a
runtime e2e-tag sidecar, so it follows the checkout's release files and passes
Gold's install-time shape admission. Runtime execution is owned by
`@nominy/babel-inference-runtime`; Gold's `src/core/inference-host.ts` supplies
product dependencies and owns the host instance. Placeholder assembly copies
the installed runtime's `src` into a fresh build-owned directory, rewrites only
that copy, and redirects only the copied Gold host's runtime import. Installed
packages and dependency junctions are never rewritten. Real-model builds keep
the original package import and unmodified runtime.
The placeholder replaces factory-scoped neural execution only (shared encoder,
row/edge heads, LFM3 text decoder, word LM, morphology): rows follow lane energy
and read `тестовая запись e2e` unless a spec scripts per-lane words (`E2E_LOCAL_ASR`).
Native audio decode/resampling, ASR frontend DSP, decode records, hydration,
rendering and offscreen transport remain real; synthetic placement markers are
not GPU execution evidence. Provider tests compile the assembled Gold host in
both modes and exercise native PCM/duration/error behavior without model execution.
Automatic enhancement remains enabled, using the deterministic
authenticated HTTP fixture by default rather than silently running a real GPU
model. Its same-clock half-amplitude PCM exercises transport, cache, native
switching, mixing and consent, not denoising quality.

`native-audio-enhancement.spec.mjs` selects real Auto/WebGPU with
`--browser-models=real --speech-fixtures=...`, requires actual GPU progress and
rejects remote fixture fallback. Both modes compare native decoded PCM mixtures
and Original restoration. When explicitly enabled, real-model tracing retains
actions/screenshots/sources but omits snapshot/network-body recording to avoid
copying the model bundle into traces. The real C-denoise lane verifies hardware execution and application of
returned annotations; seeded integration annotations are not accuracy labels.
