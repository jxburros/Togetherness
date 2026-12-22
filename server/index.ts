import fs from 'node:fs';
import path from 'node:path';
import { startApp } from './app.js';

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
const app = await startApp({ port, webDir });

console.log(`Togetherness is running at ${app.url}`);
if (!webDir) console.log('The web UI is not built. Run "npm run build", or use "npm run dev" and open http://127.0.0.1:5173');
if (app.recovered > 0) console.log(`${app.recovered} run(s) were in progress when the app last stopped; they are marked interrupted.`);

let closing = false;
const shutdown = () => {
  if (closing) return;
  closing = true;
  app.close().finally(() => process.exit(0));
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
