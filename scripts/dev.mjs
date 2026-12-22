// Starts the API server (with reload) and the Vite dev server together.
import { spawn } from 'node:child_process';

const npx = process.platform === 'win32' ? 'npx.cmd' : 'npx';
// The dev server has to know where the API is, so this one does not look for a free port.
process.env.TOGETHERNESS_PORT ||= '47317';
const children = [
  spawn(npx, ['tsx', 'watch', '--disable-warning=ExperimentalWarning', 'server/index.ts'], { stdio: 'inherit', shell: process.platform === 'win32' }),
  spawn(npx, ['vite'], { stdio: 'inherit', shell: process.platform === 'win32' }),
];
const stop = () => { for (const child of children) child.kill(); };
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
for (const child of children) child.on('exit', (code) => { stop(); process.exitCode = code ?? 0; });
