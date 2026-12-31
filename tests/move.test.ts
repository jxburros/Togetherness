import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { startApp, type RunningApp } from '../server/app.js';
import { archiveEnd, fileEnd, fileHeader, tarFiles } from '../server/tar.js';
import { harness, runEnded, skipDiskFlushes, tempDir, type Harness } from './helpers.js';

let h: Harness | null = null;
let other: RunningApp | null = null;
afterEach(async () => {
  await h?.close();
  await other?.close();
  h = null;
  other = null;
});

const get = async (app: RunningApp, route: string) => (await fetch(`${app.url}/api${route}`)).json() as any;
const download = async (app: RunningApp, query: string) => {
  const response = await fetch(`${app.url}/api/move/file?${query}`);
  return { status: response.status, data: Buffer.from(await response.arrayBuffer()) };
};
const send = async (app: RunningApp, data: Buffer, query: Record<string, string>, headers: Record<string, string> = {}) => {
  const response = await fetch(`${app.url}/api/move?${new URLSearchParams(query)}`, { method: 'POST', headers: { 'Content-Type': 'application/gzip', ...headers }, body: new Uint8Array(data) });
  return { status: response.status, body: await response.json() as any };
};
const start = async (dataDir: string, server = false) => skipDiskFlushes(await startApp({ dataDir, port: 0, webDir: null, browser: null, ...(server ? { server: {} } : {}) }));

/** A copy with one finished run in the home folder, a designated folder outside it, a key and a setup. */
async function old() {
  h = await harness();
  const home = tempDir('home');
  const project = tempDir('project');
  await h.api('PUT', '/folders/home', { path: home });
  const { id: named } = await h.api('POST', '/folders', { name: 'Project', path: project });
  const connection = await h.addConnection('Main', { apiKey: 'sk-very-secret' });
  const agents = [await h.addAgent('Ada', connection), await h.addAgent('Bo', connection), await h.addAgent('Cy', connection)];
  const { id: run } = await h.api('POST', '/runs', { directive: 'Do it.', agentIds: agents, newFolder: true });
  const state = await runEnded(h, run);
  fs.mkdirSync(path.join(project, 'deep', '.git'), { recursive: true });
  fs.writeFileSync(path.join(project, 'deep', '.git', 'config'), 'git');
  fs.writeFileSync(path.join(project, 'é long name '.padEnd(140, 'x')), Buffer.from([0, 1, 2, 255]));
  fs.writeFileSync(path.join(project, 'empty.txt'), '');
  fs.mkdirSync(path.join(project, 'node_modules'));
  fs.writeFileSync(path.join(project, 'node_modules', 'a.js'), 'x');
  await h.api('POST', '/setups', { name: 'Usual', form: { directive: 'x', agentIds: agents, place: named } });
  return { home, project, run, state, agents };
}

describe('the archive', () => {
  it('gives back what was put in, however it is cut into pieces, and notices when it is cut off', async () => {
    const files: Array<[string, Buffer]> = [['a', Buffer.alloc(0)], [`${'ü'.repeat(120)}/b.bin`, Buffer.alloc(1500, 7)], ['c', Buffer.alloc(512, 1)]];
    const whole = Buffer.concat([...files.flatMap(([name, data]) => [fileHeader(name, data.length, 1_700_000_000_500, name === 'c'), data, fileEnd(data.length)]), archiveEnd()]);
    const read = async (data: Buffer, size: number) => {
      const found: Array<[string, Buffer, boolean]> = [];
      const pieces = Array.from({ length: Math.ceil(data.length / size) }, (_, i) => data.subarray(i * size, (i + 1) * size));
      for await (const file of tarFiles(Readable.from(pieces))) {
        const parts: Buffer[] = [];
        for await (const part of file.content) parts.push(part);
        found.push([file.name, Buffer.concat(parts), file.runnable]);
        expect(file.mtimeMs).toBe(1_700_000_000_500);
      }
      return found;
    };
    for (const size of [1, 700, 100_000]) expect(await read(whole, size)).toEqual(files.map(([name, data]) => [name, data, name === 'c']));
    await expect(read(whole.subarray(0, 3000), 512)).rejects.toThrow(/not complete/);
  });
});

describe('moving to another computer', () => {
  it('brings runs, agents, folders and keys along, and the work can go on', async () => {
    const { project, run, state, agents } = await old();
    const plan = await h!.api('GET', '/move');
    expect(plan).toMatchObject({ keys: 1, variables: [], missing: [], canSendKeys: true, libraries: 0 });
    expect(plan.folders.find((folder: any) => folder.name === 'Project')).toMatchObject({ path: project, runs: [], files: 3, skipped: 1 });
    expect(plan.folders.find((folder: any) => folder.runs.includes(1))).toBeTruthy();
    const { status, data } = await download(h!.app, 'keys=1');
    expect(status).toBe(200);

    const dataDir = tempDir('server-data');
    const into = path.join(tempDir('server'), 'Work');
    other = await start(dataDir);
    const sent = await send(other, data, { into });
    expect(sent).toMatchObject({ status: 200, body: { runs: 1, agents: 3, folders: 2, keys: true, needKeys: [], notMoved: [] } });
    // Nothing is replaced until the app starts again.
    expect((await get(other, '/runs')).total).toBe(0);
    await other.close();
    other = await start(dataDir);

    const moved = await get(other, `/runs/${run}`);
    expect(moved.run.folder).toBe(path.join(into, path.basename(state.run.folder)));
    expect(moved.posts).toEqual(state.posts);
    expect(moved.files.map((file: any) => [file.path, file.disk])).toEqual(state.files.map((file: any) => [file.path, 'as_written']));
    const folders = await get(other, '/folders');
    expect(folders.home).toEqual({ path: into, exists: true });
    const place = path.join(into, path.basename(project));
    expect(folders.folders).toMatchObject([{ name: 'Project', path: place, exists: true }]);
    expect(fs.readFileSync(path.join(place, 'deep', '.git', 'config'), 'utf8')).toBe('git');
    expect(fs.readFileSync(path.join(place, 'é long name '.padEnd(140, 'x')))).toEqual(Buffer.from([0, 1, 2, 255]));
    expect(fs.existsSync(path.join(place, 'node_modules'))).toBe(false);
    // The stand-in provider runs on the computer itself, like Ollama. Its connection came along, and says that what it reached may not be here.
    expect(sent.body.local).toEqual([{ connection: 'Main', models: ['fake-team'], decision: [] }]);
    expect((await get(other, '/setups'))[0]).toMatchObject({ name: 'Usual', notes: [expect.stringMatching(/^Main reached a program on the computer this was moved from, and has not been tested here\. Ada, Bo, Cy need a model from it\./)], form: { agentIds: agents } });
    expect(other.db.get<{ api_key: string }>('SELECT api_key FROM secrets')!.api_key).toBe('sk-very-secret');
    expect(fs.readdirSync(dataDir).filter((name) => /^(arriv|moving)/.test(name))).toEqual([]);
    expect(fs.readdirSync(dataDir).some((name) => /^before-move-.*\.sqlite$/.test(name))).toBe(true);

    // The team comes back on the new computer.
    const again = await fetch(`${other.url}/api/runs/${run}/reassemble`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: 'Go on.' }) });
    expect(again.status).toBe(200);
    await h!.waitFor(async () => (await get(other!, `/runs/${run}`)).run.status === 'ended', 'the team on the new computer');
  });

  it('leaves out the keys and folders it is told to, and takes nothing that belongs to the old computer', async () => {
    const { run, project } = await old();
    h!.app.db.setSetting('access.password', { salt: 'old', hash: 'old' });
    h!.app.db.run("INSERT INTO outside_tools (id,name,command,args,endings,off,served,checked_at,created_at) VALUES ('t', 'Tool', '/bin/sh', '[]', '[]', '[]', '[]', 0, 0)");
    const { folders } = await h!.api('GET', '/move');
    const { data } = await download(h!.app, `without=${folders.map((folder: any) => folder.id).join(',')}`);
    const plain = zlib.gunzipSync(data);
    expect(plain.includes('sk-very-secret')).toBe(false);
    expect(plain.includes('"salt":"old"')).toBe(false);

    const dataDir = tempDir('server-data');
    const into = tempDir('server');
    other = await start(dataDir);
    other.db.setSetting('access.password', { salt: 'mine', hash: 'mine' });
    expect((await send(other, data, { into })).body).toMatchObject({ keys: false, needKeys: ['Main'], folders: 0, notMoved: expect.arrayContaining([project]) });
    await other.close();
    other = await start(dataDir);
    expect(other.db.getSetting('access.password', null)).toEqual({ salt: 'mine', hash: 'mine' });
    expect((await get(other, '/tools')).tools ?? []).toEqual([]);
    expect(other.db.get('SELECT 1 FROM outside_tools')).toBeUndefined();
    expect((await get(other, '/folders')).folders).toEqual([]);
    // Its records make the folder again when the team is brought back.
    expect((await get(other, `/runs/${run}`)).run.place.clearedAt).not.toBeNull();
  });

  it('refuses what is damaged, cut off or something else, and changes nothing', async () => {
    await old();
    const { data } = await download(h!.app, 'keys=1');
    const dataDir = tempDir('server-data');
    const into = tempDir('server');
    other = await start(dataDir);
    const flipped = Buffer.from(data);
    flipped[flipped.length - 3000] = flipped[flipped.length - 3000]! ^ 0xff;
    for (const bad of [data.subarray(0, data.length - 2000), data.subarray(0, 200), flipped, Buffer.from('hello'), zlib.gzipSync('hello')]) {
      const { status, body } = await send(other, bad, { into });
      expect(status).toBe(400);
      expect(body.error).toMatch(/Nothing was changed|not a file made with/);
    }
    const evil = (name: string) => {
      const about = Buffer.from(JSON.stringify({ format: 'togetherness-move', version: 1, app: '0.0.1', platform: 'linux', madeAt: 0, keys: false, home: null, folders: ['/a/b'] }));
      return zlib.gzipSync(Buffer.concat([fileHeader('move.json', about.length, 0), about, fileEnd(about.length), fileHeader(name, 1, 0), Buffer.from('x'), fileEnd(1), archiveEnd()]));
    };
    for (const name of ['folders/0/../../../out', '/etc/x', 'folders/1/x', 'running.lock', 'folders/0', 'libraries/../port']) expect((await send(other, evil(name), { into })).status, name).toBe(400);
    expect((await send(other, data, { into: 'relative' })).body.error).toMatch(/whole path/);
    expect((await send(other, data, { into: path.join(dataDir, 'x') })).body.error).toMatch(/own data folder/);
    expect(fs.readdirSync(into)).toEqual([]);
    expect(fs.readdirSync(dataDir).filter((name) => /^(arriv|moving)/.test(name))).toEqual([]);
    // A page of another site cannot send one, and nothing replaces existing work unasked.
    expect((await send(other, data, { into }, { Origin: 'http://evil.example' })).status).toBe(403);
    expect((await send(h!.app, data, { into })).body.error).toMatch(/already/);
  });

  it('is not possible during a run', async () => {
    h = await harness({ brain: () => ({ text: 'Hm.', delayMs: 2000 }) as any });
    const connection = await h.addConnection('Main');
    const id = await h.addAgent('Ada', connection);
    const { id: run } = await h.api('POST', '/runs', { directive: 'x', agentIds: [id], folder: h.folder });
    expect((await download(h.app, '')).status).toBe(400);
    // Nor while one is paused: it could be resumed, and would then go on in two places.
    await h.api('POST', `/runs/${run}/pause`);
    await h.waitFor(async () => (await h!.api('GET', `/runs/${run}`)).run.status === 'paused', 'the run to pause');
    expect((await download(h.app, '')).status).toBe(400);
    await h.api('POST', `/runs/${run}/stop`);
  });
});
