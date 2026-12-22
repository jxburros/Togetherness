import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startApp, type RunningApp } from '../server/app.js';
import { startFakeProvider, type Brain, type FakeProvider } from '../server/fake-provider.js';

export function tempDir(prefix: string): string {
  return fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), `togetherness-${prefix}-`)));
}

export interface Harness {
  app: RunningApp;
  fake: FakeProvider;
  dataDir: string;
  folder: string;
  api<T = any>(method: string, route: string, body?: unknown): Promise<T>;
  addConnection(name: string, overrides?: Record<string, unknown>): Promise<string>;
  addAgent(name: string, connectionId: string, instructions?: string): Promise<string>;
  waitFor<T>(check: () => T | undefined | null | false | Promise<T | undefined | null | false>, label?: string, timeoutMs?: number): Promise<T>;
  close(): Promise<void>;
}

export async function harness(options: { brain?: Brain; chunkDelayMs?: number; dataDir?: string; folder?: string } = {}): Promise<Harness> {
  const dataDir = options.dataDir ?? tempDir('data');
  const folder = options.folder ?? tempDir('work');
  const fake = await startFakeProvider({ brain: options.brain, chunkDelayMs: options.chunkDelayMs });
  const app = await startApp({ dataDir, port: 0, webDir: null });

  const api = async <T,>(method: string, route: string, body?: unknown): Promise<T> => {
    const response = await fetch(`${app.url}/api${route}`, {
      method,
      headers: body === undefined && method === 'GET' ? {} : { 'Content-Type': 'application/json' },
      body: method === 'GET' ? undefined : JSON.stringify(body ?? {}),
    });
    const data = await response.json() as T & { error?: string };
    if (!response.ok) throw new Error(data.error ?? `HTTP ${response.status}`);
    return data;
  };

  const waitFor: Harness['waitFor'] = async (check, label = 'condition', timeoutMs = 15000) => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const value = await check();
      if (value) return value;
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${label}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };

  return {
    app,
    fake,
    dataDir,
    folder,
    api,
    async addConnection(name, overrides = {}) {
      const created = await api<{ id: string }>('POST', '/connections', {
        name,
        provider: 'custom',
        baseUrl: fake.baseUrl,
        kind: 'managed',
        toolMode: 'native',
        maxConcurrent: 3,
        capNoMore: 5,
        capStop: 6,
        ...overrides,
      });
      await api('PUT', `/connections/${created.id}/models`, { model: 'fake-team', inputRate: 1, outputRate: 2 });
      return created.id;
    },
    async addAgent(name, connectionId, instructions = '') {
      return (await api<{ id: string }>('POST', '/agents', { name, connectionId, model: 'fake-team', instructions })).id;
    },
    waitFor,
    async close() {
      await app.close();
      await fake.close();
    },
  };
}

export async function runEnded(h: Harness, runId: string, timeoutMs = 15000) {
  return h.waitFor(async () => {
    const state = await h.api('GET', `/runs/${runId}`);
    return state.run.status === 'ended' ? state : null;
  }, 'run to end', timeoutMs);
}
