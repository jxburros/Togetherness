// Installs a package in a temporary folder, runs it through its launcher, and
// updates it twice against a stand-in for GitHub: once to a version that works
// and once to one that does not start.
//
// With --installer (Windows only) it installs with the setup program instead,
// runs on the Node.js that came with it, and ends by reinstalling and
// uninstalling. That replaces and then removes the Start menu entry of a copy
// installed for the same user.
import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { unzipTo, zip } from '../dist/server/zip.js';

const root = path.dirname(import.meta.dirname);
const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const installer = process.argv.includes('--installer');
const archive = path.join(root, 'release', `Togetherness-${version}.zip`);
// A space in the path is normal on Windows.
const temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'togetherness smoke ')));
const install = path.join(temp, 'Togetherness');
const setup = path.join(root, 'release', `Togetherness-Setup-${version}.exe`);
/** NSIS wants the folder last and without quotes, even when it has spaces. */
const runSetup = (program, folderArgument) => {
  const result = spawnSync(program, ['/S', folderArgument], { stdio: 'inherit', windowsVerbatimArguments: true });
  if (result.error) throw result.error;
  return result.status;
};
const shortcut = path.join(process.env.APPDATA ?? '', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Togetherness.lnk');
if (!installer) unzipTo(fs.readFileSync(archive), temp);
else if (runSetup(setup, `/D=${install}`) !== 0) throw new Error('The installer failed.');
const node = installer ? path.join(install, 'runtime', 'node.exe') : process.execPath;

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

let port = 20_000 + Math.floor(Math.random() * 20_000);
const env = { ...process.env, TOGETHERNESS_DATA_DIR: path.join(temp, 'data'), TOGETHERNESS_PORT: String(port), TOGETHERNESS_NO_OPEN: '1', NODE_OPTIONS: `--import=${pathToFileURL(stub).href}` };
const launcher = spawn(node, [path.join(install, 'launcher.mjs')], { env, stdio: 'inherit' });
let gone = false;
launcher.on('exit', () => { gone = true; });

const call = async (method, route, body = {}) => {
  const response = await fetch(`http://127.0.0.1:${port}${route}`, { method, headers: { 'Content-Type': 'application/json' }, body: method === 'GET' ? undefined : JSON.stringify(body) });
  if (!response.ok) throw new Error(`${route}: ${response.status} ${await response.text()}`);
  return response;
};
const status = async () => (await call('GET', '/api/updates')).json();
const connections = async () => (await (await call('GET', '/api/connections')).json()).map((connection) => connection.name).join(' ');
const startInBackground = () => new Promise((resolve) => (installer ? startFromMenu() : spawn(node, [path.join(install, 'launcher.mjs'), '--background'], { env, stdio: 'inherit' })).on('exit', resolve));
async function until(label, check) {
  for (let i = 0; i < 300; i += 1) {
    if (gone) throw new Error(`The launcher ended while waiting for ${label}`);
    const value = await status().then(check).catch(() => false);
    if (value) { console.log(`ok: ${label}`); return; }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function untilStopped(label) {
  for (let i = 0; i < 100; i += 1) {
    if (!await status().then(() => true, () => false)) {
      // The launcher and Node.js itself take a moment longer.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      console.log(`ok: ${label}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${label}`);
}
async function stop() {
  // Windows does not deliver SIGTERM, and killing the launcher closes the app's channel to it.
  launcher.kill('SIGTERM');
  for (let i = 0; i < 50 && !gone; i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  await new Promise((resolve) => setTimeout(resolve, 500));
}
/** A second start, the way the Start menu does it, on a computer without Node.js. */
function startFromMenu() {
  const bare = Object.fromEntries(Object.entries(env).filter(([key]) => key.toUpperCase() !== 'PATH'));
  bare.PATH = path.join(process.env.SystemRoot, 'System32');
  return spawn(`"${path.join(install, 'Togetherness.cmd')}"`, { env: bare, stdio: ['ignore', 'inherit', 'inherit'], shell: true });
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

  const second = installer ? startFromMenu() : spawn(node, [path.join(install, 'launcher.mjs')], { env, stdio: 'inherit' });
  expect('starting it twice is harmless', await new Promise((resolve) => second.on('exit', resolve)), 0);
  expect('the first one is still up', (await status()).current, '99.0.0');

  // Without a window: it outlives whatever started it, and what was saved is there the next time.
  await stop();
  expect('it starts in the background', await startInBackground(), 0);
  expect('it is up as soon as that returns', (await (await call('GET', '/api/meta')).json()).background, true);
  await call('POST', '/api/connections', { name: 'Kept', provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', capNoMore: 1, capStop: 2 });
  await call('POST', '/api/quit');
  await untilStopped('it quits');
  expect('it starts again', await startInBackground(), 0);
  expect('what was saved is still there', await connections(), 'Kept');

  // Another program on the port, one that says yes to everything as many development servers do.
  await call('POST', '/api/quit');
  await untilStopped('it quits again');
  const squatter = http.createServer((_request, response) => response.end('<html></html>'));
  await new Promise((resolve) => squatter.listen(port, '127.0.0.1', resolve));
  const taken = port;
  delete env.TOGETHERNESS_PORT;
  const readPort = () => Number(fs.readFileSync(path.join(temp, 'data', 'port'), 'utf8'));
  // Twice at once, like an impatient double click.
  expect('it starts when its port is taken', (await Promise.all([startInBackground(), startInBackground()])).join(' '), '0 0');
  port = readPort();
  expect('it moved to another port', port !== taken, true);
  expect('with everything still there', await connections(), 'Kept');
  squatter.closeAllConnections();
  await new Promise((resolve) => squatter.close(resolve));

  if (installer) {
    expect('it is in the Start menu', fs.existsSync(shortcut), true);
    expect('the installer leaves a running app alone', runSetup(setup, `/D=${install}`), 2);
    expect('it still runs', (await status()).current, '99.0.0');
    await call('POST', '/api/quit');
    await untilStopped('it quits for the installer');
    expect('installing again', runSetup(setup, `/D=${install}`), 0);
    expect('it starts after installing again', await startInBackground(), 0);
    expect('what was saved survives that too', await connections(), 'Kept');
    await call('POST', '/api/quit');
    await untilStopped('it quits for the uninstaller');
    expect('it replaces every version', versions(), version);
    expect('uninstalling', runSetup(path.join(install, 'uninstall.exe'), `_?=${install}`), 0);
    // Run this way the uninstaller stays in place, so it cannot delete itself.
    expect('the program is gone', fs.existsSync(install) ? fs.readdirSync(install).filter((name) => name !== 'uninstall.exe').join(' ') : '', '');
    expect('the Start menu entry is gone', fs.existsSync(shortcut), false);
    expect('the data is kept', fs.readdirSync(path.join(temp, 'data')).length > 0, true);
  }
} finally {
  await call('POST', '/api/quit').then(() => untilStopped('stopped'), () => undefined);
  await stop();
  try { fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch (error) { console.warn(`Could not remove ${temp}: ${error.message}`); }
}
