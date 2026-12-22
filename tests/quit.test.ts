import { afterEach, describe, expect, it, vi } from 'vitest';
import { startApp, type RunningApp } from '../server/app.js';
import { skipDiskFlushes, tempDir, WAIT_MS } from './helpers.js';

let app: RunningApp | undefined;
afterEach(async () => {
  vi.restoreAllMocks();
  await app?.close();
  app = undefined;
});

const post = (body: unknown = {}) => fetch(`${app!.url}/api/quit`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

describe('quitting', () => {
  it('ends the app, but asks first when a run is in progress', async () => {
    const quit = vi.fn();
    app = skipDiskFlushes(await startApp({ dataDir: tempDir('data'), port: 0, webDir: null, quit, background: true }));
    expect(await (await fetch(`${app.url}/api/meta`)).json()).toMatchObject({ background: true, canQuit: true });

    const active = vi.spyOn(app.runs, 'activeRuns').mockReturnValue([{ stop: () => undefined }] as never);
    expect((await post()).status).toBe(400);
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(quit).not.toHaveBeenCalled();
    expect((await post({ stopRun: true })).status).toBe(200);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(1), WAIT_MS);

    active.mockReturnValue([]);
    expect((await post()).status).toBe(200);
    await vi.waitFor(() => expect(quit).toHaveBeenCalledTimes(2), WAIT_MS);
  });

  it('is not offered when whoever started the app has not said how', async () => {
    app = skipDiskFlushes(await startApp({ dataDir: tempDir('data'), port: 0, webDir: null }));
    expect((await post()).status).toBe(400);
  });
});
