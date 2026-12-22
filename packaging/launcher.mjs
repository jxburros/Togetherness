// Starts the installed version of Togetherness, restarts it after an update,
// and goes back to the previous version if a new one does not start.
//
// Updates never replace this file, so what it shares with the app has to stay
// put: `current.json`, exit code 75, the TOGETHERNESS_* variables below, and
// the `ready` and `already-running` messages (see server/updates.ts, server/index.ts).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const RESTART = 75;
const VERSION = /^\d+\.\d+\.\d+$/;
const root = import.meta.dirname ?? path.dirname(decodeURIComponent(new URL(import.meta.url).pathname));
const versionsDir = path.join(root, 'versions');
const pointer = path.join(root, 'current.json');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Togetherness needs Node.js 22.13 or newer. This is ${process.versions.node}. Get it from https://nodejs.org`);
  process.exit(1);
}

const entry = (version) => path.join(versionsDir, version, 'dist', 'server', 'index.js');
const usable = (version) => typeof version === 'string' && VERSION.test(version) && fs.existsSync(entry(version));
const newestFirst = (a, b) => b.split('.').map(Number).reduce((order, part, i) => order || part - Number(a.split('.')[i]), 0);
const installed = () => fs.readdirSync(versionsDir).filter(usable).sort(newestFirst);

function readPointer() {
  try { return JSON.parse(fs.readFileSync(pointer, 'utf8')); } catch { return {}; }
}
function writePointer(value) {
  fs.writeFileSync(`${pointer}.new`, `${JSON.stringify(value)}\n`);
  fs.renameSync(`${pointer}.new`, pointer);
}

function openBrowser(url) {
  if (process.env.TOGETHERNESS_NO_OPEN) return;
  const [command, args] = process.platform === 'win32' ? ['explorer.exe', [url]] : process.platform === 'darwin' ? ['open', [url]] : ['xdg-open', [url]];
  spawn(command, args, { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
}

let child = null;
let opened = false;

function start(failed) {
  const state = readPointer();
  const version = usable(state.version) ? state.version : installed()[0];
  if (!version) {
    console.error('No installed version was found. Download Togetherness again.');
    process.exit(1);
  }
  let ready = false;
  child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry(version)], {
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
    env: { ...process.env, TOGETHERNESS_INSTALL_DIR: root, TOGETHERNESS_FAILED_UPDATE: failed ?? '' },
  });
  child.on('message', (message) => {
    if (message?.type === 'already-running') openBrowser(message.url);
    if (message?.type !== 'ready') return;
    ready = true;
    // It works, so there is nothing to go back to any more. Keep one older version by hand's reach.
    const previous = usable(state.previous) && state.previous !== version ? state.previous : undefined;
    if (state.previous) writePointer({ version });
    for (const old of installed()) if (old !== version && previous && old !== previous) fs.rmSync(path.join(versionsDir, old), { recursive: true, force: true });
    // After an update the page that asked for it reloads by itself.
    if (!opened) openBrowser(message.url);
    opened = true;
  });
  child.on('exit', (code, signal) => {
    if (code === RESTART) return start();
    if (!ready && code !== 0 && !signal && state.previous !== version && usable(state.previous)) {
      console.error(`Version ${version} did not start. Going back to ${state.previous}.`);
      writePointer({ version: state.previous });
      return start(version);
    }
    process.exit(code ?? 1);
  });
}

// Ctrl+C reaches the app as well; wait for it to close properly.
process.on('SIGINT', () => undefined);
process.on('SIGTERM', () => child?.kill('SIGTERM'));
start();
