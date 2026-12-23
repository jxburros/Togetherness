import fs from 'node:fs';
import path from 'node:path';
import { startApp, type RunningApp } from './app.js';
import { claimDataDir, lastPort, portsToTry, rememberPort, whoAnswers } from './instance.js';
import { ensureDataDir, resolveDataDir } from './paths.js';
import { RESTART } from './updates.js';

function findWebDir(): string | null {
  let dir = import.meta.dirname;
  for (let i = 0; i < 4; i += 1) {
    const candidate = path.join(dir, 'dist', 'web');
    if (fs.existsSync(path.join(candidate, 'index.html'))) return candidate;
    const sibling = path.join(dir, 'web');
    if (path.basename(dir) === 'dist' && fs.existsSync(path.join(sibling, 'index.html'))) return sibling;
    dir = path.dirname(dir);
  }
  return null;
}

const dataDir = ensureDataDir(resolveDataDir());
const ports = portsToTry(dataDir, process.env.TOGETHERNESS_PORT);
const webDir = findWebDir();
/** Answer the user's other devices too, once they sign in. The launcher passes both on as variables. */
const asServer = process.argv.includes('--server') || process.env.TOGETHERNESS_SERVER === '1';
const resetSignIn = process.argv.includes('--new-password') || process.env.TOGETHERNESS_NEW_PASSWORD === '1';
if (resetSignIn && !asServer) {
  console.error('--new-password goes together with --server.');
  process.exit(1);
}

/** Tell the launcher, when there is one. */
const tell = (message: { type: 'ready' | 'already-running'; url: string; notes?: string }) => new Promise<void>((resolve) => {
  if (process.send) process.send(message, () => resolve());
  else resolve();
});

let closing = false;
const shutdown = (code = 0) => {
  if (closing) return;
  closing = true;
  app.close().finally(() => process.exit(code));
};

// Before opening the database: a second copy would mark the first one's run as interrupted.
// The other copy may still be starting, or closing, so give it a moment.
const deadline = Date.now() + 20_000;
while (!claimDataDir(dataDir)) {
  const running = lastPort(dataDir);
  const other = running ? await whoAnswers(running, dataDir) : null;
  if (other && ((asServer && !other.server) || resetSignIn)) {
    console.error(resetSignIn ? 'Togetherness is running. Stop it first, then set a new password.' : 'Togetherness is running for this computer only. Quit it in Settings, then start the server.');
    process.exit(1);
  }
  if (other) {
    const url = `http://127.0.0.1:${running}`;
    console.log(`Togetherness is already running at ${url}`);
    await tell({ type: 'already-running', url });
    process.exit(0);
  }
  if (Date.now() > deadline) {
    console.error('Togetherness is already running but does not answer. Restart the computer, or end its node.exe in Task Manager, and start it again.');
    process.exit(1);
  }
  await new Promise((resolve) => setTimeout(resolve, 200));
}

let app: RunningApp;
try {
  app = await startApp({
    dataDir,
    port: ports,
    webDir,
    updates: {
      installDir: process.env.TOGETHERNESS_INSTALL_DIR || null,
      failedVersion: process.env.TOGETHERNESS_FAILED_UPDATE || null,
      restart: () => shutdown(RESTART),
    },
    quit: () => shutdown(),
    background: process.env.TOGETHERNESS_BACKGROUND === '1',
    ...(asServer ? { server: { resetSignIn } } : {}),
  });
} catch (error) {
  if (!['EADDRINUSE', 'EACCES'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
  console.error(`Port ${ports.at(-1)}, which TOGETHERNESS_PORT asks for, is in use by another program. Leave that variable out to have a free one chosen.`);
  process.exit(1);
}

rememberPort(dataDir, app.port);
console.log(`Togetherness is running at ${app.url}`);
const addresses = app.access?.homeAddresses() ?? [];
const notes = app.access ? [
  addresses.length ? `Open it from a device on the same network at:\n${addresses.map((address) => `  ${address}`).join('\n')}` : 'This computer is not on a home network, so only it can open the app for now.',
  ...(app.access.needsSetup ? [`No password is set yet. Open the app and choose one, with this setup code: ${app.access.setupCode}`] : []),
].join('\n') : undefined;
if (notes) console.log(notes);
if (!webDir) console.log('The web UI is not built. Run "npm run build", or use "npm run dev" and open http://127.0.0.1:5173');
if (app.recovered > 0) console.log(`${app.recovered} run(s) were in progress when the app last stopped; they are marked interrupted.`);

process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());
// The launcher is gone, for example because its window was closed.
process.on('disconnect', () => shutdown());
await tell({ type: 'ready', url: app.url, ...(notes ? { notes } : {}) });
