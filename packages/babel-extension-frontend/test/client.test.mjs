import test from 'node:test';
import assert from 'node:assert/strict';
import { createJsonClient, createSettingsStore, normalizeBaseUrl } from '../src/index.mjs';

test('normalizeBaseUrl trims trailing slash', () => {
  assert.equal(normalizeBaseUrl(' https://reviewgen.ovh/// '), 'https://reviewgen.ovh');
});

test('blank backend candidates require a URL instead of reporting an empty fallback chain', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => assert.fail('no request expected'));
  const client = createJsonClient({ getBaseCandidates: () => ['', '  /'] });
  await assert.rejects(client.get('/health'), { message: 'Backend URL is required.' });
});

test('network failures fall back to the next distinct backend; HTTP errors stop the chain', async (t) => {
  const requested = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    requested.push(url);
    if (url.startsWith('https://a')) throw new TypeError('offline');
    if (url.startsWith('https://b')) return new Response('{"ok":true}', { status: 200 });
    return new Response('{"error":"denied"}', { status: 403 });
  });
  const client = createJsonClient({ getBaseCandidates: () => ['https://a/', 'https://a', 'https://b'] });
  assert.deepEqual(await client.get('/x'), { ok: true });
  assert.deepEqual(requested, ['https://a/x', 'https://b/x']);
  const failing = createJsonClient({ getBaseCandidates: () => ['https://c', 'https://b'] });
  await assert.rejects(failing.post('/x', {}), { message: 'denied' });
});

test('a failed storage write rejects instead of reporting unsaved settings as saved', async (t) => {
  const runtime = {};
  globalThis.chrome = { runtime };
  t.after(() => { delete globalThis.chrome; });
  const storage = {
    set(items, callback) {
      runtime.lastError = { message: 'QUOTA_BYTES quota exceeded' };
      callback();
      delete runtime.lastError;
    }
  };
  const store = createSettingsStore({ storageKey: 'settings', defaults: {}, normalize: value => ({ ...value }),
    getStorageArea: () => storage });
  await assert.rejects(store.saveSettings({ theme: 'dark' }), { message: 'QUOTA_BYTES quota exceeded' });
});
