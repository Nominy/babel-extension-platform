import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadCwsEnvironment, packExtension, runPublishCws } from '../src/index.mjs';

const CWS_KEYS = ['CWS_ITEM_URL', 'CWS_PUBLISHER_ID', 'CWS_EXTENSION_ID', 'CWS_CLIENT_ID', 'CWS_CLIENT_SECRET',
  'CWS_REFRESH_TOKEN', 'CWS_ACCESS_TOKEN', 'CWS_ZIP_PATH', 'CWS_PUBLISH_TYPE', 'CWS_SKIP_REVIEW', 'CWS_CANCEL_PENDING'];

async function publisher(t, { argv = [], uploadState = 'SUCCEEDED', asyncUploadStates = [] } = {}) {
  const rootDir = await mkdtemp(join(tmpdir(), 'babel-cws-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  await writeFile(join(rootDir, 'manifest.json'), JSON.stringify({ version: '1.0.1' }));
  await writeFile(join(rootDir, 'extension.zip'), 'zip');
  const savedEnv = Object.fromEntries(CWS_KEYS.map((key) => [key, process.env[key]]));
  const savedArgv = process.argv;
  t.after(() => {
    process.argv = savedArgv;
    for (const [key, value] of Object.entries(savedEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  for (const key of CWS_KEYS) delete process.env[key];
  Object.assign(process.env, { CWS_PUBLISHER_ID: 'pub', CWS_EXTENSION_ID: 'ext', CWS_ACCESS_TOKEN: 'token' });
  process.argv = [process.argv[0], 'publish-cws.mjs', ...argv];
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'warn', () => {});
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const action = String(url).split(':').at(-1);
    calls.push({ action, body: options.body });
    const uploaded = calls.some((call) => call.action === 'upload');
    const payload = action === 'fetchStatus'
      ? { publishedItemRevisionStatus: { state: 'PUBLISHED', distributionChannels: [{ crxVersion: '1.0.0' }] },
        ...(uploaded ? { lastAsyncUploadState: asyncUploadStates.shift() } : {}) }
      : action === 'upload' ? { uploadState } : { state: 'PENDING_REVIEW' };
    return new Response(JSON.stringify(payload), { status: 200 });
  });
  const run = () => runPublishCws({ rootDir, defaultZipPath: () => 'extension.zip', usageZipLine: 'extension.zip' });
  return { calls, run };
}

test('a bare --skip-review flag requests skipReview', async (t) => {
  const { calls, run } = await publisher(t, { argv: ['--skip-review'] });
  await run();
  assert.deepEqual(calls.map((call) => call.action), ['fetchStatus', 'upload', 'publish']);
  assert.deepEqual(JSON.parse(calls[2].body), { skipReview: true });
});

test('a failed upload state never proceeds to publish', async (t) => {
  const { calls, run } = await publisher(t, { uploadState: 'FAILED' });
  await assert.rejects(run(), /upload failed with uploadState=FAILED/);
  assert.deepEqual(calls.map((call) => call.action), ['fetchStatus', 'upload']);
});

test('an asynchronous upload is polled through fetchStatus until it finishes', async (t) => {
  const { calls, run } = await publisher(t, {
    argv: ['--poll-interval-ms', '1'], uploadState: 'IN_PROGRESS', asyncUploadStates: ['IN_PROGRESS', 'SUCCEEDED']
  });
  await run();
  assert.deepEqual(calls.map((call) => call.action), ['fetchStatus', 'upload', 'fetchStatus', 'fetchStatus', 'publish']);
});

test('a failed asynchronous upload never proceeds to publish', async (t) => {
  const { calls, run } = await publisher(t, {
    argv: ['--poll-interval-ms', '1'], uploadState: 'IN_PROGRESS', asyncUploadStates: ['FAILED']
  });
  await assert.rejects(run(), /upload status failed with uploadState=FAILED/);
  assert.deepEqual(calls.map((call) => call.action), ['fetchStatus', 'upload', 'fetchStatus']);
});

test('a misspelled publish type is rejected before any request', async (t) => {
  const { calls, run } = await publisher(t, { argv: ['--publish-type', 'STAGED_PUBLSH'] });
  await assert.rejects(run(), /Unsupported publish type: STAGED_PUBLSH/);
  assert.deepEqual(calls, []);
});

test('loaded values follow the same precedence as process.env', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'babel-cws-env-'));
  const saved = { id: process.env.CWS_EXTENSION_ID, publisher: process.env.CWS_PUBLISHER_ID };
  t.after(async () => {
    for (const [key, value] of [['CWS_EXTENSION_ID', saved.id], ['CWS_PUBLISHER_ID', saved.publisher]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(rootDir, { recursive: true, force: true });
  });
  await writeFile(join(rootDir, '.env'), 'CWS_EXTENSION_ID=from-file\nCWS_PUBLISHER_ID=file-publisher\n');
  process.env.CWS_EXTENSION_ID = 'from-environment';
  delete process.env.CWS_PUBLISHER_ID;
  const loaded = await loadCwsEnvironment(rootDir);
  assert.equal(loaded.values.CWS_EXTENSION_ID, 'from-environment');
  assert.equal(process.env.CWS_EXTENSION_ID, 'from-environment');
  assert.equal(loaded.values.CWS_PUBLISHER_ID, 'file-publisher');
  assert.equal(process.env.CWS_PUBLISHER_ID, 'file-publisher');
});

test('a quoted dotenv value keeps its exact text before an inline comment', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'babel-cws-env-'));
  const keys = ['CWS_CLIENT_SECRET', 'CWS_REFRESH_TOKEN'];
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  t.after(async () => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(rootDir, { recursive: true, force: true });
  });
  for (const key of keys) delete process.env[key];
  await writeFile(join(rootDir, '.env'), 'CWS_CLIENT_SECRET="s3cret # kept" # rotated monthly\nCWS_REFRESH_TOKEN=\'token\'\n');
  const loaded = await loadCwsEnvironment(rootDir);
  assert.equal(loaded.values.CWS_CLIENT_SECRET, 's3cret # kept');
  assert.equal(loaded.values.CWS_REFRESH_TOKEN, 'token');
});

test('packed ZIP entries declare UTF-8 file names', async (t) => {
  const rootDir = await mkdtemp(join(tmpdir(), 'babel-zip-'));
  t.after(() => rm(rootDir, { recursive: true, force: true }));
  await writeFile(join(rootDir, 'source.txt'), 'текст');
  t.mock.method(console, 'log', () => {});
  const { zipPath } = await packExtension({
    rootDir, skipBuild: true,
    collectPackResult: () => ({ entries: [{ full: join(rootDir, 'source.txt'), rel: '_locales/ру.txt' }], zipName: 'out.zip' })
  });
  const zip = await readFile(zipPath);
  const central = zip.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.equal(zip.readUInt16LE(6) & 0x0800, 0x0800);
  assert.equal(zip.readUInt16LE(central + 8) & 0x0800, 0x0800);
});
