import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { teamBrain, type Brain } from '../server/fake-provider.js';
import { openCommand, openFolder } from '../server/open-folder.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness;
let home: string;
let ids: string[];

async function setUp(brain: Brain = teamBrain) {
  h = await harness({ brain });
  home = tempDir('home');
  ids = [await h.addAgent('Ada', await h.addConnection('Fake'))];
}
beforeEach(() => setUp());
afterEach(() => h.close());

const useHome = () => h.api('PUT', '/folders/home', { path: home });
const start = async (where: Record<string, unknown>) => (await h.api<{ id: string }>('POST', '/runs', { directive: 'Build a page.', agentIds: ids, ...where })).id;
const finished = async (where: Record<string, unknown> = { newFolder: true }) => runEnded(h, await start(where));
const exported = async (id: string) => Buffer.from(await (await fetch(`${h.app.url}/api/runs/${id}/export`)).arrayBuffer());

/** Every file under a folder with its content. */
function contents(folder: string): Record<string, string> {
  return Object.fromEntries(fs.readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name)).sort().map((file) => [path.relative(folder, file), fs.readFileSync(file, 'utf8')]));
}

describe('a new folder for a run', () => {
  it('needs a home folder, and is made in it with the run\'s number', async () => {
    await expect(start({ newFolder: true })).rejects.toThrow(/home folder first/);
    await useHome();
    fs.mkdirSync(path.join(home, 'run-1'));
    const { run } = await finished();
    expect(run.folder).toBe(path.join(home, 'run-1-2'));
    expect(run.place).toMatchObject({ own: true, designated: null, clearedAt: null, canClear: true, canDesignate: true });
    expect(Object.keys(contents(run.folder)).length).toBeGreaterThan(0);
  });

  it('is not made for a run that is refused', async () => {
    await useHome();
    await expect(start({ newFolder: true, maxCalls: -1 })).rejects.toThrow();
    await expect(start({ newFolder: true, directive: '' })).rejects.toThrow();
    expect(fs.readdirSync(home)).toEqual([]);
  });

  it('says so when the home folder is gone', async () => {
    await useHome();
    fs.rmdirSync(home);
    expect((await h.api('GET', '/folders')).home).toEqual({ path: home, exists: false });
    await expect(start({ newFolder: true })).rejects.toThrow(/home folder .* cannot be used/);
  });
});

describe('clearing', () => {
  it('deletes the folder and keeps the run, its files and its export', async () => {
    await useHome();
    const { run, files } = await finished();
    const before = await exported(run.id);
    const plan = await h.api('GET', `/runs/${run.id}/clear`);
    expect(plan).toMatchObject({ lost: [], lostCount: 0, kept: files.length });
    await h.api('POST', `/runs/${run.id}/clear`, { token: plan.token });
    expect(fs.readdirSync(home)).toEqual([]);

    const after = await h.api('GET', `/runs/${run.id}`);
    expect(after.run.place).toMatchObject({ canClear: false, canDesignate: false });
    expect(after.run.place.clearedAt).toBeGreaterThan(0);
    expect(after.files.every((file: any) => file.disk === 'cleared')).toBe(true);
    expect(after.unresolved.join()).not.toMatch(/outside/);
    expect((await h.api('GET', `/runs/${run.id}/file?path=${encodeURIComponent(files[0].path)}`)).content.length).toBeGreaterThan(0);
    // The zip stores its files' names and contents; only what says the folder was cleared may differ.
    for (const file of files) expect(before.includes(`files/${file.path}`) && (await exported(run.id)).includes(`files/${file.path}`)).toBe(true);
    await expect(h.api('POST', `/runs/${run.id}/restore`, {})).rejects.toThrow(/cleared/);
    await expect(h.api('GET', `/runs/${run.id}/clear`)).rejects.toThrow(/already/);
  });

  it('names what the records do not have, and refuses if that changed since', async () => {
    await useHome();
    const outside = tempDir('outside');
    fs.writeFileSync(path.join(outside, 'precious.txt'), 'keep me');
    const { run, files } = await finished();
    fs.appendFileSync(path.join(run.folder, files[0].path), 'mine');
    fs.mkdirSync(path.join(run.folder, '.git'));
    fs.writeFileSync(path.join(run.folder, '.git', 'HEAD'), 'ref');
    fs.symlinkSync(outside, path.join(run.folder, 'link'), 'junction');
    const plan = await h.api('GET', `/runs/${run.id}/clear`);
    expect(Object.fromEntries(plan.lost.map((file: any) => [file.path, file.why]))).toEqual({ [files[0].path]: 'changed', '.git/HEAD': 'added', link: 'added' });

    fs.writeFileSync(path.join(run.folder, 'late.pdf'), '%PDF');
    await expect(h.api('POST', `/runs/${run.id}/clear`, { token: plan.token })).rejects.toThrow(/changed since/);
    await expect(h.api('POST', `/runs/${run.id}/clear`, {})).rejects.toThrow(/changed since/);
    expect(fs.existsSync(run.folder)).toBe(true);

    await h.api('POST', `/runs/${run.id}/clear`, { token: (await h.api('GET', `/runs/${run.id}/clear`)).token });
    expect(fs.existsSync(run.folder)).toBe(false);
    // What a link pointed to is untouched.
    expect(contents(outside)).toEqual({ 'precious.txt': 'keep me' });
  });

  it('is only for folders made for one run', async () => {
    await useHome();
    const chosen = await finished({ folder: h.folder });
    expect(chosen.run.place).toMatchObject({ own: false, canClear: false, canDesignate: true });
    await expect(h.api('GET', `/runs/${chosen.run.id}/clear`)).rejects.toThrow(/Only a folder the app made/);

    const own = await finished();
    const inside = path.join(own.run.folder, 'deeper');
    fs.mkdirSync(inside);
    const second = await finished({ folder: inside });
    await expect(h.api('GET', `/runs/${own.run.id}/clear`)).rejects.toThrow(new RegExp(`Run ${second.run.number} worked in it too`));
    expect(fs.existsSync(inside)).toBe(true);
  });

  it('leaves alone whatever took the folder\'s place', async () => {
    await useHome();
    const outside = tempDir('outside');
    fs.writeFileSync(path.join(outside, 'precious.txt'), 'keep me');
    const { run } = await finished();
    fs.rmSync(run.folder, { recursive: true });
    fs.symlinkSync(outside, run.folder, 'junction');
    const plan = await h.api('GET', `/runs/${run.id}/clear`);
    await expect(h.api('POST', `/runs/${run.id}/clear`, { token: plan.token })).rejects.toThrow(/Something else/);
    expect(contents(outside)).toEqual({ 'precious.txt': 'keep me' });
  });

  it('is undone for a team that is brought back', async () => {
    await useHome();
    const { run } = await finished();
    const before = contents(run.folder);
    await h.api('POST', `/runs/${run.id}/clear`, { token: (await h.api('GET', `/runs/${run.id}/clear`)).token });

    // A message the board refuses leaves the run cleared and makes no folder.
    await expect(h.api('POST', `/runs/${run.id}/reassemble`, { body: '' })).rejects.toThrow();
    expect(fs.readdirSync(home)).toEqual([]);

    fs.mkdirSync(run.folder);
    fs.writeFileSync(path.join(run.folder, 'notes.txt'), 'mine');
    await h.api('POST', `/runs/${run.id}/reassemble`, { body: 'How did it go?' });
    const back = await runEnded(h, run.id);
    expect(back.run.folder).toBe(`${run.folder}-2`);
    expect(back.run.place).toMatchObject({ clearedAt: null, canClear: true });
    expect(contents(back.run.folder)).toMatchObject(before);
    expect(contents(run.folder)).toEqual({ 'notes.txt': 'mine' });
  });
});

describe('folders of finished runs', () => {
  it('are listed with what is in them, and cleared several at once', async () => {
    await useHome();
    const [first, second, third] = [await finished(), await finished(), await finished()];
    await finished({ folder: h.folder });
    await h.api('POST', `/runs/${third.run.id}/designate`, { name: 'Kept' });
    fs.writeFileSync(path.join(second.run.folder, 'mine.txt'), 'mine');
    expect((await h.api('GET', '/folders')).leftovers).toBe(2);
    const list = await h.api('GET', '/folders/leftovers');
    expect(list.map((entry: any) => [entry.id, entry.plan.lostCount])).toEqual([[first.run.id, 0], [second.run.id, 1]]);
    expect(list[1].plan.bytes).toBe(list[0].plan.bytes + 4);

    fs.writeFileSync(path.join(second.run.folder, 'late.txt'), 'late');
    const { results } = await h.api('POST', '/folders/leftovers/clear', { runs: [second, first, third].map(({ run }) => ({ id: run.id, token: list.find((entry: any) => entry.id === run.id)?.plan.token })) });
    expect(results.map((result: any) => result.error)).toEqual([expect.stringMatching(/changed since/), null, expect.stringMatching(/designated/)]);
    expect(fs.readdirSync(home).sort()).toEqual(['Kept', 'run-2']);
    expect((await h.api('GET', '/folders')).leftovers).toBe(1);
  });

  it('are left as they are when their drive is not there', async () => {
    await useHome();
    const { run } = await finished();
    fs.renameSync(home, `${home}-away`);
    expect((await h.api('GET', '/folders')).leftovers).toBe(0);
    const { token } = await h.api('GET', `/runs/${run.id}/clear`);
    await expect(h.api('POST', `/runs/${run.id}/clear`, { token })).rejects.toThrow(/cannot be found/);
    expect((await h.api('GET', `/runs/${run.id}`)).run.place.clearedAt).toBeNull();
    fs.renameSync(`${home}-away`, home);
  });
});

describe('opening a folder', () => {
  it('hands the path over in the way each system reads it', () => {
    expect(openCommand('C:\\a, b', 'win32', { SystemRoot: 'C:\\Windows' })).toEqual({ program: 'C:\\Windows\\explorer.exe', args: ['"C:\\a, b"'], verbatim: true });
    expect(openCommand('/x/y.app', 'darwin', {})).toEqual({ program: '/usr/bin/open', args: ['-a', 'Finder', '/x/y.app'] });
    expect(openCommand('/x', 'linux', {})).toBeNull();
  });

  it('starts the program, and says so when it cannot', async () => {
    const mark = path.join(tempDir('open'), 'opened');
    await openFolder(h.folder, (folder) => ({ program: process.execPath, args: ['-e', 'fs.writeFileSync(process.argv[1], process.argv[2])', mark, folder] }));
    await h.waitFor(() => fs.existsSync(mark) && fs.readFileSync(mark, 'utf8') === h.folder, 'the program');
    await expect(openFolder(h.folder, () => ({ program: path.join(h.folder, 'missing'), args: [] }))).rejects.toThrow(/could not be opened/);
    await expect(openFolder(h.folder, () => null)).rejects.toThrow(/no file manager/);
    await expect(openFolder(path.join(h.folder, 'gone'))).rejects.toThrow(/not there/);
  });
});

describe('designated folders', () => {
  it('turns a run\'s folder into one, renames it, and later runs find what is there', async () => {
    await useHome();
    const { run } = await finished();
    const before = contents(run.folder);
    await expect(h.api('POST', `/runs/${run.id}/designate`, { name: 'a/b' })).rejects.toThrow(/on disk/);
    await h.api('POST', `/runs/${run.id}/designate`, { name: 'Lounge', note: 'Anything goes' });
    const lounge = path.join(home, 'Lounge');
    expect(fs.readdirSync(home)).toEqual(['Lounge']);
    expect(contents(lounge)).toEqual(before);

    const now = await h.api('GET', `/runs/${run.id}`);
    expect(now.run).toMatchObject({ folder: lounge, place: { designated: 'Lounge', canClear: false, canDesignate: false } });
    expect(now.files.every((file: any) => file.disk === 'as_written')).toBe(true);
    await expect(h.api('GET', `/runs/${run.id}/clear`)).rejects.toThrow(/designated folder "Lounge"/);

    const { folders } = await h.api('GET', '/folders');
    expect(folders).toMatchObject([{ name: 'Lounge', note: 'Anything goes', path: lounge, exists: true, runs: 1 }]);
    const next = await finished({ folderId: folders[0].id });
    expect(next.run.folder).toBe(lounge);

    // Off the list, it still holds the work of two runs.
    await h.api('DELETE', `/folders/${folders[0].id}`);
    expect(fs.existsSync(lounge)).toBe(true);
    await expect(h.api('GET', `/runs/${run.id}/clear`)).rejects.toThrow(/worked in it too/);
  });

  it('adds existing folders where they are and makes new ones in the home folder', async () => {
    await useHome();
    await h.api('POST', '/folders', { name: 'Project: X', path: h.folder });
    await h.api('POST', '/folders', { name: 'Songs' });
    expect(fs.readdirSync(home)).toEqual(['Songs']);
    await expect(h.api('POST', '/folders', { name: 'songs' })).rejects.toThrow(/already/);
    await expect(h.api('POST', '/folders', { name: 'Again', path: h.folder })).rejects.toThrow(/already designated/);
    await expect(h.api('POST', '/folders', { name: 'Home', path: home })).rejects.toThrow(/home folder/);
    await expect(h.api('POST', '/folders', { name: 'Data', path: h.dataDir })).rejects.toThrow(/data folder/);
    await expect(h.api('PUT', '/folders/home', { path: path.join(home, 'Songs') })).rejects.toThrow(/designated folder "Songs"/);
    const { folders } = await h.api('GET', '/folders');
    expect(folders.map((folder: any) => folder.name)).toEqual(['Project: X', 'Songs']);
    await h.api('PATCH', `/folders/${folders[1].id}`, { name: 'Music' });
    expect(fs.readdirSync(home)).toEqual(['Songs']);
  });
});

describe('while a run is going', () => {
  it('its folder cannot be decided on, and others can start beside it', async () => {
    await h.close();
    await setUp(() => ({ text: '', toolCalls: [], delayMs: 0 }) as never);
    await useHome();
    const first = await start({ newFolder: true });
    await h.api('POST', `/runs/${first}/pause`);
    const second = await start({ newFolder: true });
    await h.api('POST', `/runs/${second}/stop`);
    await expect(h.api('GET', `/runs/${first}/clear`)).rejects.toThrow(/still going/);
    await expect(h.api('POST', `/runs/${first}/designate`, { name: 'Early' })).rejects.toThrow(/still going/);
    expect(fs.readdirSync(home).sort()).toEqual(['run-1', 'run-2']);
    await h.api('POST', `/runs/${first}/stop`);
  });
});
