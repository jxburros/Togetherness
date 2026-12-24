import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { startApp, type RunningApp } from '../server/app.js';
import { claimDataDir, portsToTry, rememberPort, whoAnswers } from '../server/instance.js';
import { skipDiskFlushes, tempDir } from './helpers.js';

const closers: Array<() => unknown> = [];
afterEach(async () => { for (const close of closers.splice(0).reverse()) await close(); });

it('moves on when a port is taken, and tells itself from another program', async () => {
  const other = http.createServer((_req, res) => res.end('{}'));
  await new Promise<void>((resolve) => other.listen(0, '127.0.0.1', resolve));
  closers.push(() => new Promise((resolve) => { other.closeAllConnections(); other.close(resolve); }));
  const taken = (other.address() as AddressInfo).port;
  const dataDir = tempDir('data');
  const app: RunningApp = skipDiskFlushes(await startApp({ dataDir, port: [taken, 0], webDir: null }));
  closers.push(() => app.close());
  expect(app.port).not.toBe(taken);
  expect(await whoAnswers(app.port, dataDir)).toEqual({ server: false });
  expect(await whoAnswers(app.port, tempDir('data'))).toBeNull();
  expect(await whoAnswers(taken, dataDir)).toBeNull();
});

it('lets one process at a time use a data folder', () => {
  const dataDir = tempDir('data');
  const release = claimDataDir(dataDir);
  expect(release).toBeTruthy();
  expect(claimDataDir(dataDir)).toBe(false);
  (release as () => void)();
  const again = claimDataDir(dataDir);
  expect(again).toBeTruthy();
  (again as () => void)();
});

it('tries the last port first, and only the one asked for', () => {
  const dataDir = tempDir('data');
  expect(portsToTry(dataDir, undefined)[0]).toBe(47317);
  rememberPort(dataDir, 50123);
  expect(portsToTry(dataDir, undefined).slice(0, 2)).toEqual([50123, 47317]);
  expect(portsToTry(dataDir, '6000')).toEqual([6000]);
  expect(() => portsToTry(dataDir, 'x')).toThrow();
});
