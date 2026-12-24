import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { agentName, type Brain } from '../server/fake-provider.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
const wait = { toolCalls: [call('finish_turn', { action: 'wait' })] };
const list = (query = '') => h!.api('GET', `/runs${query}`);
const names = async (query: string) => (await list(query)).runs.map((run: any) => run.title);

async function done(agentIds: string[], directive: string, title: string, extra: Record<string, unknown> = {}) {
  const { id } = await h!.api('POST', '/runs', { directive, agentIds, folder: fs.mkdtempSync(path.join(h!.folder, 'w-')), ...extra });
  await h!.api('PATCH', `/runs/${id}`, { title });
  await runEnded(h!, id);
  return id as string;
}

describe('the list of runs', () => {
  it('finds, sorts and archives runs', async () => {
    h = await harness({ brain: () => wait });
    const conn = await h.addConnection('Fake');
    const [ada, bo] = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const first = await done([ada], 'Bake a cake.', 'Cake');
    await done([ada, bo], 'Write a poem about 100% of the sea.', 'Poem');
    await done([ada], 'Build a boat.', 'Boat');
    expect(await names('')).toEqual(['Boat', 'Poem', 'Cake']);
    expect(await names('?sort=oldest')).toEqual(['Cake', 'Poem', 'Boat']);
    expect(await names('?sort=name')).toEqual(['Boat', 'Cake', 'Poem']);
    // Two agents cost more than one.
    expect((await names('?sort=cost'))[0]).toBe('Poem');
    expect(await names('?q=sea%20bo')).toEqual(['Poem']);
    expect(await names('?q=%25')).toEqual(['Poem']);
    expect(await names('?q=run%201')).toEqual(expect.arrayContaining(['Cake']));
    expect(await list('?limit=1')).toMatchObject({ total: 3, archived: 0, runs: [{ title: 'Boat', handoff: null, asks: 0 }] });

    await h.api('POST', `/runs/${first}/archive`);
    expect(await names('')).toEqual(['Boat', 'Poem']);
    expect(await names('?archived=1')).toEqual(['Cake']);
    expect((await list()).archived).toBe(1);
    // It can still be opened, and coming back to work puts it on the list again.
    expect((await h.api('GET', `/runs/${first}`)).run.archived).toBe(true);
    await h.api('POST', `/runs/${first}/reassemble`, { body: 'Another one.' });
    expect(await names('')).toContain('Cake');
    await runEnded(h, first);
  });

  it('deletes a run with everything it wrote, but not what it cost, its files or its number', async () => {
    const brain: Brain = (request) => (request.messages.some((message) => message.role === 'tool') ? wait : { toolCalls: [call('write_file', { path: 'a.txt', content: 'one' }), call('post_message', { body: JSON.stringify(request.messages).includes('PINEAPPLE') ? 'PINEAPPLE' : 'Hello.' }), call('finish_turn', { action: 'wait' })] });
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const ada = await h.addAgent('Ada', conn);
    const { id: board } = await h.api('POST', '/global-boards', { name: 'Wall' });
    const id = await done([ada], 'PINEAPPLE please.', 'PINEAPPLE', { globalBoardId: board, diary: true });
    const other = await done([ada], 'Something else.', 'Other');
    const { folder } = (await h.api('GET', `/runs/${id}`)).run;
    const tally = (await h.api('GET', '/connections'))[0].cap.tally;
    expect(tally).toBeGreaterThan(0);

    await h.api('DELETE', `/runs/${id}`);
    await expect(h.api('GET', `/runs/${id}`)).rejects.toThrow(/Unknown run/);
    await expect(h.api('DELETE', `/runs/${id}`)).rejects.toThrow(/Unknown run/);
    expect(await names('')).toEqual(['Other']);
    expect((await h.api('GET', `/agents/${ada}`)).history).toHaveLength(1);
    expect((await h.api('GET', '/connections'))[0].cap.tally).toBeCloseTo(tally);
    expect(fs.readFileSync(path.join(folder, 'a.txt'), 'utf8')).toBe('one');
    // Nothing it said is left in any table.
    for (const { name } of h.app.db.all<{ name: string }>("SELECT name FROM sqlite_master WHERE type = 'table'")) {
      expect(JSON.stringify(h.app.db.all(`SELECT * FROM "${name}"`)), name).not.toContain('PINEAPPLE');
    }
    expect((await h.api('GET', `/runs/${other}`)).posts.length).toBeGreaterThan(0);
    expect((await h.api('GET', '/global-boards'))[0].runs).toBe(0);
    const { id: next } = await h.api('POST', '/runs', { directive: 'Go.', agentIds: [ada], folder: h.folder });
    expect((await runEnded(h, next)).run.number).toBe(3);
  });

  it('says which runs wait for the user, and does not put away one that is going', async () => {
    let asked = false;
    h = await harness({ brain: () => { if (asked) return wait; asked = true; return { toolCalls: [call('post_message', { body: 'Red or blue?', mentions: ['Jeffrey'], ask: 'choice', choices: ['Red', 'Blue'] }), call('finish_turn', { action: 'wait' })] }; } });
    const ada = await h.addAgent('Ada', await h.addConnection('Fake'));
    const { id } = await h.api('POST', '/runs', { directive: 'Ask.', agentIds: [ada], folder: h.folder });
    await h.waitFor(async () => (await list()).runs[0].asks === 1, 'the question');
    await h.waitFor(async () => (await list()).runs[0].pauseReason === 'question', 'the pause');
    await expect(h.api('POST', `/runs/${id}/archive`)).rejects.toThrow(/still going/);
    await expect(h.api('DELETE', `/runs/${id}`)).rejects.toThrow(/still going/);
    await h.api('POST', `/runs/${id}/posts/1/respond`, { choice: 'Red' });
    await runEnded(h, id);
    expect((await list()).runs[0]).toMatchObject({ asks: 0, pauseReason: null });
  });

  it('shows how a handoff begins in plain words, and what each agent and model cost', async () => {
    const brain: Brain = (request) => (agentName(request) === 'Ada' && !request.messages.some((message) => message.role === 'tool')
      ? { toolCalls: [call('finish_turn', { action: 'propose_handoff', handoff: '# Done\n\nThe **page** is in [index.html](index.html).\n\n- It works.', outstanding: [] })] } : wait);
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    await h.api('PUT', `/connections/${conn}/models`, { model: 'other', inputRate: 5, outputRate: 5 });
    const ada = await h.addAgent('Ada', conn);
    const id = await done([ada], 'Go.', 'Page');
    expect((await list()).runs[0].handoff).toEqual({ by: 'Ada', accepted: true, text: 'Done: The page is in index.html. It works.' });
    const state = await h.api('GET', `/runs/${id}`);
    expect(state.costs).toEqual([expect.objectContaining({ agentId: ada, agent: 'Ada', model: 'fake-team', currency: 'USD', calls: state.run.callsUsed })]);
    expect(state.costs[0].cost).toBeCloseTo(state.spent[0].cost);
  });
});
