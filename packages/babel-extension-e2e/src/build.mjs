import { access, cp, mkdir, mkdtemp, readFile, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const packageDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const repositoryDir = path.resolve(packageDir, '../../../..');
export const publicKeys = {
  grader: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAyDUpNv455xEfmxgioSwPARuWAUwcaX8RBO6xeCpjXxSIiosurwqzFw0wTUoLipwB4tfeLi9RVv++tkgkXDlxC2NHao0YDvYZudX12rHjMPaJ4BhvJmNACLaQuq26axPYtwcOIGugpypdrWSLR1em0oui2dTsk588I8HYSIKIPK9r2UamVZDCkn+56vbYKMnNG/EoHngWXOTSjk4xDGKS+BSpG6SRtf1hkjqjsCdZaIqpsGCmjLctshbMl/gifIk0WHl6In//iQLFC/6KWwQHL1kJ8e2bDtu+rYikUB/NYvwZaDneqXVewcft9kOBVWKDQ/YaJ8rKPgEN+sTAPQEznQIDAQAB',
  helper: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAlHepCdJVA3w/cRBmuENg1ySVvWj8vOWeoIf2+sHquvwtpYS0UOtbl2yj4NMgB/ySqZEApc85zja2bLkr/bYho6iqPXEtaSug+c7vi6rVTtapCavdfbMmaCVC4SJib4QngQQguzm1mbuf6VsudZRbUa/IGyRNLQKDCvz8XkQSOWIcdOHzqbDakJuDs5BRd510X6aNkK+UFPAHw8+1bc0GEHM+Ll4i2Pwj1K+v55+7PwlV6MXxt56asyXcjMDzzJLc0PGm68O6Wen+5Kr18jIcrZEBVyZ5GONBFeFWnOTUzrZsnPdmtlxvFnB0sG3YNoaiIVQpaV8pxf0qr9S0l+IHEwIDAQAB',
  gold: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAtNEgg2K3nELZ0OX2Y5SXCKg8TGzeDlk5ViW1UMeHbfvS/UdxirtBtL1KMZYygYn0hF7/emdkzmsl6A0DeWHYzZ3BQAzslVVQOI3DD4aq7lraZMXxp6WxUBu2lzL+1MV4lSDejoJl6QpRDjbB+BwYegrXQeMAVqODWIU/UcccxBZDmWPNmNdZNI9qI5K57HENOroPU4zMygcmo1mzuby2pEztRjT5dkSJet/y2piBG7BRiHIIf4kwwuJK+SG4C1cpvAWr5VgQ+RrGo6gGI6uOSzQjRV7XE2mqhcLMwnblM142yZLlPduevAhbXezx5XuVXCurI8AqE6Cq305fi42HlwIDAQAB',
  review: 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA0JvexGi2HUjKiov5kTqjMpUDV9pEIIVDTYyJKOcBV8NL42SEmF71dTvyFTL2sL5jIeB7g+loH0foksXM2WM7mMrLmPfVePAAobGXRcrstN5fjxfwWgYuho+QW6JrhGwzqR/p9gWt7wGoSbOo4j5dA/RqobOeqvu06p7TSB0VvwukhGBfmcUo8hDwNPT9Mxx9int8EtpHi+DbWtDo9f4Ip74BgABAF98fLRpHVWsPx414QEYrQpHzbTgXezZ8pdyWvm3OLO7eHkNQlnHCZRu0rtXBxTwQaBYmwHL49zkR8bZtpU80veyhvu9UZrpfsy7C9koQ8nC7tUdF9v2ZVCtM4QIDAQAB'
};
export const extensionIds = Object.fromEntries(Object.entries(publicKeys).map(([name, key]) => [name,
  createHash('sha256').update(Buffer.from(key, 'base64')).digest('hex').slice(0, 32)
    .replace(/[0-9a-f]/g, value => String.fromCharCode(97 + parseInt(value, 16)))
]));
const products = {
  grader: 'reviewer/babel-review-grader-extension',
  helper: 'babel-helper-extension-repo',
  gold: 'drafting/gold-drafting-extension',
  review: 'reviewer/review-interceptor-extension'
};
/** A sibling checkout (or explicit isolated Gold checkout), including its dependencies and specs. */
export const productDir = name => name === 'gold' && process.env.BABEL_E2E_GOLD_DIR
  ? path.resolve(process.env.BABEL_E2E_GOLD_DIR)
  : path.join(repositoryDir, products[name]);
export const productRequire = name => createRequire(path.join(productDir(name), 'package.json'));

export async function requirePath(filename, instruction) {
  try { await access(filename); } catch { throw new Error(`Missing ${filename}. ${instruction}`); }
}

export async function linkDependencies(source, destination) {
  await requirePath(source, 'Install the owning package dependencies first (npm ci --ignore-scripts).');
  await symlink(source, destination, process.platform === 'win32' ? 'junction' : 'dir');
}

/** Runs a Node script with inherited stdio. Interrupts stop the child, so the caller's cleanup still runs. */
export function runNode(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { stdio: 'inherit', ...options });
    const interrupt = () => child.kill('SIGTERM');
    const release = () => { process.removeListener('SIGINT', interrupt); process.removeListener('SIGTERM', interrupt); };
    process.once('SIGINT', interrupt); process.once('SIGTERM', interrupt);
    child.once('error', error => { release(); reject(error); });
    child.once('exit', (code, signal) => { release(); resolve({ code, signal }); });
  });
}

async function compile(directory, args) {
  // Invoke the checked-in compiler directly: never a versioning, publishing or unpacked-sync script.
  const { code, signal } = await runNode(['esbuild.config.mjs', ...args], { cwd: directory });
  if (code !== 0) throw new Error(`Extension compiler failed (${code ?? signal}) in ${directory}`);
}

async function copyBuildInputs(source, destination) {
  await mkdir(destination, { recursive: true });
  // package-lock.json: Gold's build hashes it into its application source identity.
  // offline: Review Helper's release build unpacks its pinned D1 store payload from there.
  for (const name of ['src', 'scripts', 'assets', 'models', 'vendor', 'offline', 'icons', 'options.html', 'popup.html', 'manifest.json', 'model-release.json', 'package.json', 'package-lock.json', 'tsconfig.json', 'esbuild.config.mjs']) {
    try { await access(path.join(source, name)); } catch { continue; }
    await cp(path.join(source, name), path.join(destination, name), { recursive: true, dereference: true });
  }
  await linkDependencies(path.join(source, 'node_modules'), path.join(destination, 'node_modules'));
}

/** Rewrite only owned copies: node_modules may be a junction into an installed workspace. */
export async function stageBrowserInferencePlaceholder(work) {
  const { browserInferencePlaceholderSource } = await import('./providers.mjs');
  const requireGold = productRequire('gold'), ts = requireGold('typescript');
  const installedRuntime = requireGold.resolve('@nominy/babel-inference-runtime/runtime');
  const hostFile = path.join(work, 'src/core/inference-host.ts');
  const source = await readFile(hostFile, 'utf8');
  const host = ts.createSourceFile(hostFile, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  if (host.parseDiagnostics.length) throw new Error('Cannot parse the copied Gold inference host.');
  const imports = host.statements.filter(node => ts.isImportDeclaration(node)
    && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === '@nominy/babel-inference-runtime/runtime');
  if (imports.length !== 1) throw new Error('Cannot locate unique Gold inference runtime import.');
  // Fresh directory + dereferenced inputs ensure no rewrite can follow a package symlink.
  const stagedSource = await mkdtemp(path.join(work, 'src/.e2e-inference-runtime-'));
  await cp(path.dirname(installedRuntime), stagedSource, { recursive: true, dereference: true });
  const runtime = path.join(stagedSource, path.basename(installedRuntime));
  await writeFile(runtime, browserInferencePlaceholderSource(await readFile(runtime, 'utf8'), ts));
  const specifier = imports[0].moduleSpecifier;
  const relative = path.relative(path.dirname(hostFile), runtime).split(path.sep).join('/');
  await writeFile(hostFile, source.slice(0, specifier.getStart(host)) + JSON.stringify(relative.startsWith('.') ? relative : `./${relative}`) + source.slice(specifier.end));
  return runtime;
}

async function stageManifest(name, directory) {
  const filename = path.join(directory, 'manifest.json');
  const manifest = JSON.parse(await readFile(filename, 'utf8'));
  manifest.key = publicKeys[name];
  for (const content of manifest.content_scripts ?? []) content.matches = ['http://127.0.0.1/*'];
  for (const resource of manifest.web_accessible_resources ?? []) {
    if (resource.matches) resource.matches = ['http://127.0.0.1/*'];
  }
  // Required backend permissions remain intact for the release and model URLs. Content activation is localhost-only.
  if (manifest.host_permissions) manifest.host_permissions = [...new Set([...manifest.host_permissions, 'http://127.0.0.1/*'])];
  if (name === 'gold') manifest.externally_connectable.ids = [...new Set([...manifest.externally_connectable.ids, extensionIds.helper])];
  await writeFile(filename, `${JSON.stringify(manifest, null, 2)}\n`);
  return { directory, id: extensionIds[name], options: manifest.options_page ?? manifest.options_ui?.page, manifest };
}

export async function buildExtensions({ directory, browserModels = 'placeholder', grader = false }) {
  const output = {};
  for (const name of Object.keys(products)) {
    if (name === 'grader' && !grader) continue;
    const source = productDir(name);
    const work = path.join(directory, 'build', name);
    await copyBuildInputs(source, work);
    if (name === 'gold' && browserModels === 'placeholder') {
      const { browserModelFixture } = await import('./browser-model-fixture.mjs');
      await stageBrowserInferencePlaceholder(work);
      // Only the disposable test build accepts these explicitly synthetic graph and
      // resource hashes. Production release identities and verification remain untouched.
      const releaseFile = path.join(work, 'model-release.json');
      const release = JSON.parse(await readFile(releaseFile, 'utf8'));
      const fixture = await browserModelFixture();
      const fixturePins = pins => Object.fromEntries(Object.keys(pins).map(pinned => {
        const file = fixture.manifest.files.find(file => file.path === pinned);
        if (!file) throw new Error(`Missing E2E model fixture: ${pinned}`);
        return [pinned, file.sha256];
      }));
      release.e2eFixture = true;
      release.graphs = fixturePins(release.graphs);
      release.resources = fixturePins(release.resources);
      // The e2e closure (graph, sidecar, frontend, segmentation, text decoder) that Local records and Remote advertise.
      release.e2e = { ...release.e2e, ...fixture.manifest.source.e2e };
      await writeFile(releaseFile, JSON.stringify(release, null, 2));
    }
    if (name === 'review') {
      output.review = {};
      for (const flavor of ['dev', 'release']) {
        await compile(work, ['--flavor', flavor]);
        output.review[flavor] = await stageManifest(name, path.join(work, 'build', flavor));
      }
    } else {
      await compile(work, []);
      output[name] = await stageManifest(name, work);
    }
  }
  return output;
}
