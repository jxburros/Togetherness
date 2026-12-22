import fs from 'node:fs';
import path from 'node:path';
import { startApp, type RunningApp } from './app.js';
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

const port = Number(process.env.TOGETHERNESS_PORT ?? 4317);
const webDir = findWebDir();
const url = `http://127.0.0.1:${port}`;

/** Tell the launcher, when there is one. */
const tell = (message: { type: 'ready' | 'already-running'; url: string }) => new Promise<void>((resolve) => {
  if (process.send) process.send(message, () => resolve());
  else resolve();
});

let closing = false;
const shutdown = (code = 0) => {
  if (closing) return;
  closing = true;
  app.close().finally(() => process.exit(code));
};

// Look before opening the database: a second copy would mark the first one's run as interrupted.
if (await fetch(`${url}/api/updates`, { signal: AbortSignal.timeout(3000) }).then((response) => response.ok, () => false)) {
  console.log(`Togetherness is already running at ${url}`);
  await tell({ type: 'already-running', url });
  process.exit(0);
}

let app: RunningApp;
try {
  app = await startApp({
    port,
    webDir,
    updates: {
      installDir: process.env.TOGETHERNESS_INSTALL_DIR || null,
      failedVersion: process.env.TOGETHERNESS_FAILED_UPDATE || null,
      restart: () => shutdown(RESTART),
    },
    quit: () => shutdown(),
    background: process.env.TOGETHERNESS_BACKGROUND === '1',
  });
} catch (error) {
  if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error;
  console.error(`Port ${port} is in use by another program. Set TOGETHERNESS_PORT to use a different one.`);
  process.exit(1);
}

console.log(`Togetherness is running at ${app.url}`);
if (!webDir) console.log('The web UI is not built. Run "npm run build", or use "npm run dev" and open http://127.0.0.1:5173');
if (app.recovered > 0) console.log(`${app.recovered} run(s) were in progress when the app last stopped; they are marked interrupted.`);

process.on('SIGINT', () => shutdown());
process.on('SIGTERM', () => shutdown());
// The launcher is gone, for example because its window was closed.
process.on('disconnect', () => shutdown());
await tell({ type: 'ready', url: app.url });
