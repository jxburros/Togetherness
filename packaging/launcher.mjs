// Starts the installed version of Togetherness, restarts it after an update,
// and goes back to the previous version if a new one does not start.
//
//   node launcher.mjs                in this window; closing it or Ctrl+C stops the app
//   node launcher.mjs --background   starts it without a window and returns once it is up;
//                                    it runs until Quit on its Settings page
//   --server                         with either: lets your other devices in, once they sign in
//   --new-password                   with --server: forgets the password and signs every device out
//
// Updates never replace this file, so what it shares with the app has to stay
// put: `current.json`, exit code 75, the TOGETHERNESS_* variables below, and
// the `ready` (with its optional `notes`) and `already-running` messages (see server/updates.ts, server/index.ts).
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const RESTART = 75;
const VERSION = /^\d+\.\d+\.\d+$/;
const root = import.meta.dirname ?? path.dirname(decodeURIComponent(new URL(import.meta.url).pathname));
const versionsDir = path.join(root, 'versions');
const pointer = path.join(root, 'current.json');
const logFile = path.join(root, 'togetherness.log');
const MAX_LOG_BYTES = 1024 * 1024;
/** This is the copy without a window, which the --background one starts. */
const detached = process.argv.includes('--detached');

const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  console.error(`Togetherness needs Node.js 22.13 or newer. This is ${process.versions.node}. Get it from https://nodejs.org`);
  process.exit(1);
}

if (process.argv.includes('--server')) process.env.TOGETHERNESS_SERVER = '1';
if (process.argv.includes('--new-password')) process.env.TOGETHERNESS_NEW_PASSWORD = '1';

if (process.argv.includes('--background') && !detached) startInBackground();
else run();

/** Start a copy of this launcher that has no window and outlives this one, and wait until the app is up. */
function startInBackground() {
  try { if (fs.statSync(logFile).size > MAX_LOG_BYTES) fs.rmSync(logFile); } catch { /* none yet, or in use by a running copy */ }
  let before = 0;
  try { before = fs.statSync(logFile).size; } catch { /* none yet */ }
  const copy = spawn(process.execPath, [import.meta.filename, '--detached'], { cwd: root, detached: true, windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  copy.on('message', (message) => {
    if (message?.type !== 'up') return;
    if (message.notes) console.log(message.notes);
    process.exit(0);
  });
  copy.on('error', (error) => failed(error.message));
  copy.on('exit', (code) => {
    if (code === 0) process.exit(0);
    let said = '';
    try { said = fs.readFileSync(logFile).subarray(before).toString('utf8').trim(); } catch { /* nothing was written */ }
    failed(said);
  });
  function failed(why) {
    const text = `Togetherness could not start. Your data is unchanged.\n\n${why}\n`;
    console.error(text);
    // The Start menu entry's own window is minimized, so show it where it will be seen.
    if (process.platform === 'win32' && !process.env.TOGETHERNESS_NO_OPEN) {
      const file = path.join(root, 'start-error.txt');
      try {
        fs.writeFileSync(file, text.replaceAll('\n', '\r\n'));
        spawn('notepad.exe', [file], { stdio: 'ignore', detached: true }).on('error', () => undefined).unref();
        process.exit(0);
      } catch { /* the text above has to do */ }
    }
    process.exit(1);
  }
}

function run() {
  const log = detached ? fs.openSync(logFile, 'a') : null;
  const say = (text) => {
    if (log === null) console.error(text);
    else fs.writeSync(log, `${text}\n`);
  };
  if (detached) say(`\n${new Date().toISOString()} Starting.`);
  /** Tell the copy that is waiting for this one. */
  const up = (notes) => { if (process.connected) process.send({ type: 'up', notes }, () => undefined); };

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
      say('No installed version was found. Download Togetherness again.');
      process.exit(1);
    }
    let ready = false;
    child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', entry(version)], {
      // Pipes rather than the log file itself: Windows opens a window for a program that inherits a handle.
      stdio: detached ? ['ignore', 'pipe', 'pipe', 'ipc'] : ['inherit', 'inherit', 'inherit', 'ipc'],
      windowsHide: detached,
      env: { ...process.env, TOGETHERNESS_BACKGROUND: detached ? '1' : '', TOGETHERNESS_INSTALL_DIR: root, TOGETHERNESS_FAILED_UPDATE: failed ?? '' },
    });
    // Once only: a restart after an update must not forget the password again.
    delete process.env.TOGETHERNESS_NEW_PASSWORD;
    if (log !== null) for (const stream of [child.stdout, child.stderr]) stream.on('data', (data) => fs.writeSync(log, data));
    child.on('message', (message) => {
      if (message?.type === 'already-running') {
        openBrowser(message.url);
        up();
      }
      if (message?.type !== 'ready') return;
      ready = true;
      // It works, so there is nothing to go back to any more. Keep one older version by hand's reach.
      const previous = usable(state.previous) && state.previous !== version ? state.previous : undefined;
      if (state.previous) writePointer({ version });
      for (const old of installed()) if (old !== version && previous && old !== previous) fs.rmSync(path.join(versionsDir, old), { recursive: true, force: true });
      // After an update the page that asked for it reloads by itself.
      if (!opened) openBrowser(message.url);
      opened = true;
      up(message.notes);
    });
    // Not 'exit': what it said last may still be on its way.
    child.on('close', (code, signal) => {
      if (code === RESTART) return start();
      if (!ready && code !== 0 && !signal && state.previous !== version && usable(state.previous)) {
        say(`Version ${version} did not start. Going back to ${state.previous}.`);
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
}
