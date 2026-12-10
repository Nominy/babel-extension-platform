import { existsSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export function assertLocalCapture() {
  if (!existsSync(new URL('./src/recovered/generated/moduleSources.ts', import.meta.url))) {
    throw new Error('Local Babel recreation capture is missing. See the platform README: Local-only data.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { assertLocalCapture(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
