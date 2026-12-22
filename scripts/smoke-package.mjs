// Installs a package in a temporary folder, runs it through its launcher, and
// updates it twice against a stand-in for GitHub: once to a version that works
// and once to one that does not start.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipTo, zip } from '../dist/server/zip.js';

const root = path.dirname(import.meta.dirname);
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const archive = process.argv[2] ?? path.join(root, 'release', `Togetherness-${version}.zip`);
// A space in the path is normal on Windows.
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'togetherness smoke ')));
const install = path.join(temp, 'Togetherness');
unzipTo(fs.readFileSync(archive), temp);

/** The installed version again under another number, optionally broken. */
function nextVersion(next, broken) {
  const from = path.join(install, 'versions', version);
  const entries = [];
  for (const item of fs.readdirSync(from, { recursive: true, withFileTypes: true })) {
    if (!item.isFile()) continue;
    const file = path.join(item.parentPath, item.name);
    const name = path.relative(from, file).split(path.sep).join('/');
    let data = fs.readFileSync(file);
    if (name === 'package.json') data = JSON.stringify({ ...JSON.parse(data), version: next });
    if (name === 'dist/server/index.js' && broken) data = 'throw new Error("broken on purpose");';
    entries.push({ name: `Togetherness/versions/${next}/${name}`, data });
  }
  const file = path.join(temp, `Togetherness-${next}.zip`);
  fs.writeFileSync(file, zip(entries));
  const data = fs.readFileSync(file);
  fs.writeFileSync(path.join(temp, 'release.json'), JSON.stringify({
    tag_name: `v${next}`, draft: false, prerelease: false, body: 'Notes.', published_at: '2026-01-01T00:00:00Z',
    assets: [{ name: `Togetherness-${next}.zip`, size: data.length, digest: `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`, browser_download_url: `https://github.com/jxburros/Togetherness/releases/download/v${next}/Togetherness-${next}.zip` }],
  }));
}

const stub = path.join(temp, 'github.mjs');
fs.writeFileSync(stub, `import fs from 'node:fs';
const temp = ${JSON.stringify(temp)};
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => String(url).startsWith('http://127.0.0.1') ? real(url, init) : new Response(fs.readFileSync(temp + '/' + (String(url).startsWith('https://api.github.com/') ? 'release.json' : String(url).split('/').at(-1))));
`);

const port = 20_000 + Math.floor(Math.random() * 20_000);
const env = { ...process.env, TOGETHERNESS_DATA_DIR: path.join(temp, 'data'), TOGETHERNESS_PORT: String(port), TOGETHERNESS_NO_OPEN: '1', NODE_OPTIONS: `--import=${pathToFileURL(stub).href}` };
const launcher = spawn(process.execPath, [path.join(install, 'launcher.mjs')], { env, stdio: 'inherit' });
let gone = false;
launcher.on('exit', () => { gone = true; });

const call = async (method, route) => {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : '{}' });
  if (!response.ok) throw new Error(`${route}: ${response.status} ${await response.text()}`);
  return response;
};
const status = async () => (await call('GET', '/api/updates')).json();
async function until(label, check) {
  for (let i = 0; i < 300; i += 1) {
    if (gone) throw new Error(`The launcher ended while waiting for ${label}`);
    const value = await status().then(check).catch(() => false);
    if (value) { console.log(`ok: ${label}`); return; }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
const versions = () => fs.readdirSync(path.join(install, 'versions')).sort().join(' ');
const expect = (label, actual, wanted) => { if (actual !== wanted) throw new Error(`${label}: expected ${wanted}, got ${actual}`); console.log(`ok: ${label}`); };

try {
  nextVersion('99.0.0', false);
  await until(`version ${version} runs as an installed copy`, (s) => s.current === version && s.installed);
  expect('the web page is served', (await (await call('GET', '/')).text()).includes('<div id="root">'), true);
  await call('POST', '/api/updates/check');
  await call('POST', '/api/updates/install');
  await until('it updates to 99.0.0', (s) => s.current === '99.0.0');
  expect('the old version is kept', versions(), [version, '99.0.0'].sort().join(' '));

  nextVersion('99.0.1', true);
  await call('POST', '/api/updates/check');
  await call('POST', '/api/updates/install');
  await until('it goes back when an update does not start', (s) => s.current === '99.0.0' && s.failedVersion === '99.0.1');

  const second = spawn(process.execPath, [path.join(install, 'launcher.mjs')], { env, stdio: 'inherit' });
  expect('starting it twice is harmless', await new Promise((resolve) => second.on('exit', resolve)), 0);
  expect('the first one is still up', (await status()).current, '99.0.0');
} finally {
  // Windows does not deliver SIGTERM, and killing the launcher closes the app's channel to it.
  launcher.kill('SIGTERM');
  for (let i = 0; i < 50 && !gone; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  await new Promise((resolve) => setTimeout(resolve, 500));
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) { console.warn(`Could not remove ${temp}: ${error.message}`); }
}
