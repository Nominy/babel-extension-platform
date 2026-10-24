import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, access, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildExtension } from '../src/index.mjs';

test('release rebuild removes development JS and imported CSS source maps', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'babel-build-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await writeFile(join(directory, 'entry.js'), "import './style.css'; globalThis.releaseSmoke = true;");
  await writeFile(join(directory, 'style.css'), '.release-smoke { color: red; }');
  const config = {
    sharedOptions: { absWorkingDir: directory, sourcemap: true, logLevel: 'silent' },
    tasks: [{ entryPoints: ['entry.js'], outfile: 'dist/popup.js' }]
  };
  await buildExtension(config);
  for (const name of ['popup.js.map', 'popup.css.map']) await access(join(directory, 'dist', name));
  await buildExtension({ ...config, sharedOptions: { ...config.sharedOptions, sourcemap: false } });
  for (const name of ['popup.js.map', 'popup.css.map']) {
    await assert.rejects(access(join(directory, 'dist', name)), { code: 'ENOENT' });
  }
  assert.match(await readFile(join(directory, 'dist/popup.css'), 'utf8'), /\.release-smoke/);
  assert.doesNotMatch(await readFile(join(directory, 'dist/popup.css'), 'utf8'), /sourceMappingURL/);
});
