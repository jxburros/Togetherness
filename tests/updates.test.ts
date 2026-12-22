import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startApp, type RunningApp } from '../server/app.js';
import { compareVersions, installedVersion, readRelease } from '../server/updates.js';
import { unzipTo, zip } from '../server/zip.js';
import { skipDiskFlushes, tempDir, WAIT_MS } from './helpers.js';

const current = installedVersion();
const release = (data: Buffer, extra: Record<string, unknown> = {}, asset: Record<string, unknown> = {}) => ({
  tag_name: 'v99.0.0', draft: false, prerelease: false, body: 'Better.\n\n<!-- release-source:abc -->\n', published_at: '2026-01-01T00:00:00Z',
  assets: [{ name: 'Togetherness-99.0.0.zip', size: data.length, digest: `sha256:${crypto.createHash('sha256').update(data).digest('hex')}`, browser_download_url: 'https://github.com/jxburros/Togetherness/releases/download/v99.0.0/Togetherness-99.0.0.zip', ...asset }],
  ...extra,
});
const good = zip([
  { name: 'Togetherness/launcher.mjs', data: 'not for updates' },
  { name: 'Togetherness/versions/99.0.0/package.json', data: '{"version":"99.0.0"}' },
  { name: 'Togetherness/versions/99.0.0/dist/server/index.js', data: '// app' },
]);

let app: RunningApp | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await app?.close();
  app = undefined;
});

async function open(description: unknown, download: Buffer | (() => Promise<Response>), installed = true) {
  const installDir = tempDir('install');
  fs.mkdirSync(path.join(installDir, 'versions'));
  const restart = vi.fn();
  app = skipDiskFlushes(await startApp({ dataDir: tempDir('data'), port: 0, webDir: null, updates: { installDir: installed ? installDir : null, restart } }));
  const { url } = app;
  await fetch(`${url}/api/updates`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: '{"auto":false}' });
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    if (String(input).startsWith(url)) return real(input, init);
    if (String(input).startsWith('https://api.github.com/')) return description === null ? new Response('{}', { status: 404 }) : new Response(JSON.stringify(description));
    return typeof download === 'function' ? download() : new Response(new Uint8Array(download));
  });
  const send = async (route: string) => {
    const response = await fetch(`${url}/api${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    return { status: response.status, body: await response.json() as any };
  };
  const status = async () => (await fetch(`${url}/api/updates`)).json() as any;
  return { installDir, restart, send, status, settled: () => vi.waitFor(async () => { const now = await status(); expect(['idle', 'restarting']).toContain(now.phase); return now; }, WAIT_MS) };
}

describe('updating from GitHub releases', () => {
  it('unpacks the new version beside the old one, points at it and restarts', async () => {
    const t = await open(release(good), good);
    await t.send('/updates/check');
    expect(await t.status()).toMatchObject({ current, installed: true, available: { version: '99.0.0', notes: 'Better.' } });
    expect((await t.send('/updates/install')).status).toBe(200);
    await vi.waitFor(() => expect(t.restart).toHaveBeenCalledOnce(), WAIT_MS);
    expect(JSON.parse(fs.readFileSync(path.join(t.installDir, 'current.json'), 'utf8'))).toEqual({ version: '99.0.0', previous: current });
    expect(fs.readdirSync(path.join(t.installDir, 'versions'))).toEqual(['99.0.0']);
    expect(fs.existsSync(path.join(t.installDir, 'launcher.mjs'))).toBe(false);
    // Nothing may start while it is about to restart.
    expect((await t.send('/runs')).body.error).toMatch(/updating/);
  });

  it.each([
    ['a download that does not match its checksum', release(good), Buffer.from(good).fill(0, 40, 50), /does not match the checksum/],
    ['a download longer than announced', release(good), Buffer.concat([good, good]), /larger than GitHub said/],
    ['an incomplete package', null, zip([{ name: 'Togetherness/versions/99.0.0/package.json', data: '{"version":"99.0.0"}' }]), /not a complete copy/],
  ])('leaves the app alone after %s', async (_name, description, download, message) => {
    const t = await open(description ?? release(download), download);
    await t.send('/updates/check');
    await t.send('/updates/install');
    const after = await t.settled();
    expect(after.error).toMatch(message);
    expect(after.error).toMatch(/this version is unchanged/);
    expect(t.restart).not.toHaveBeenCalled();
    expect(fs.readdirSync(t.installDir)).toEqual(['versions']);
    expect(fs.readdirSync(path.join(t.installDir, 'versions'))).toEqual([]);
  });

  it('never replaces a copy that runs from source', async () => {
    const t = await open(release(good), good, false);
    await t.send('/updates/check');
    expect(await t.status()).toMatchObject({ installed: false, available: { version: '99.0.0' } });
    expect((await t.send('/updates/install')).body.error).toMatch(/runs from source/);
  });

  it('says so when there is no release, and offers nothing that is not newer', async () => {
    let t = await open(null, good);
    await t.send('/updates/check');
    expect(await t.status()).toMatchObject({ available: null, error: null });
    expect((await t.send('/updates/install')).body.error).toMatch(/no newer version/);
    await app!.close();
    vi.unstubAllGlobals();
    t = await open(release(good, { tag_name: 'v0.0.1' }, { name: 'Togetherness-0.0.1.zip' }), good);
    await t.send('/updates/check');
    expect((await t.status()).available).toBeNull();
  });

  it('accepts only complete, stable releases of this repository', () => {
    expect(readRelease(release(good)).version).toBe('99.0.0');
    expect(() => readRelease(release(good, { prerelease: true }))).toThrow();
    expect(() => readRelease(release(good, { tag_name: 'v99.0.0-beta.1' }))).toThrow();
    expect(() => readRelease(release(good, { assets: [] }))).toThrow(/has no/);
    expect(() => readRelease(release(good, {}, { browser_download_url: 'https://github.com/someone/else/releases/download/v99.0.0/x.zip' }))).toThrow(/checked/);
    expect(() => readRelease(release(good, {}, { digest: null }))).toThrow(/checked/);
    expect(() => readRelease(release(good, {}, { size: 1e12 }))).toThrow(/size/);
  });

  it('orders versions by number', () => {
    expect(['0.10.0', '0.9.9', '1.0.0', '0.2.0'].sort(compareVersions)).toEqual(['0.2.0', '0.9.9', '0.10.0', '1.0.0']);
  });

  it('keeps an archive inside its folder', () => {
    const target = path.join(tempDir('zip'), 'out');
    for (const name of ['../x', 'a/../../x', '/x', 'C:/x', 'a\\..\\x']) expect(() => unzipTo(zip([{ name, data: 'x' }]), target)).toThrow(/unsafe/);
    unzipTo(zip([{ name: 'p/ünï/a.txt', data: 'hello' }, { name: 'p/empty', data: '' }, { name: 'q/b', data: 'no' }]), target, 'p/');
    expect(fs.readdirSync(target).sort()).toEqual(['empty', 'ünï']);
    expect(fs.readFileSync(path.join(target, 'ünï', 'a.txt'), 'utf8')).toBe('hello');
  });
});
