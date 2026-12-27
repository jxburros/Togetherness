import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { agentName, callsMade, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { offered } from '../server/runner/features.js';
import { namesOf, toolsOf } from './script.js';
import { TOOL_SCHEMAS, checkArguments, toolsFor } from '../server/runner/tools.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

type Call = { name: string; arguments: Record<string, unknown> };
const call = (name: string, args: Record<string, unknown> = {}): Call => ({ name, arguments: args });
const wait = call('finish_turn', { action: 'wait' });
const said = (request: FakeRequest) => JSON.stringify(request.messages);
const by = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name);
const state = (id: string) => h!.api('GET', `/runs/${id}`);

/** Each agent sends its responses in turn, then waits. Set `script` before each run. */
let script: Record<string, Call[][]> = {};
const scripted: Brain = (request) => {
  const next = script[agentName(request)]?.shift();
  return { toolCalls: next ?? [wait] };
};

async function setup(...names: string[]) {
  script = {};
  h = await harness({ brain: scripted });
  const conn = await h.addConnection('Fake');
  const ids: string[] = [];
  for (const name of names) ids.push(await h.addAgent(name, conn));
  return ids;
}

const begin = (agentIds: string[], extra: Record<string, unknown> = {}) => h!.api<{ id: string }>('POST', '/runs', { directive: 'Build.', agentIds, folder: tempDir('work'), ...extra });
const board = async (name = 'Commons') => (await h!.api<{ id: string }>('POST', '/global-boards', { name })).id;

/** The results of one agent's calls to a tool on the latest runs, in order. */
function results(name: string, tool: string, requests = by(name)): any[] {
  const last = requests.at(-1)!;
  const ids = new Map(last.messages.flatMap((message) => (message.tool_calls ?? []).map((made) => [made.id, made.function.name] as const)));
  return last.messages.filter((message) => message.role === 'tool' && ids.get(message.tool_call_id!) === tool).map((message) => JSON.parse(message.content!));
}

describe('with both off', () => {
  it('changes nothing agents are told or offered', async () => {
    expect(toolsFor({ look: false, diary: false, globalBoard: false })).toEqual(TOOL_SCHEMAS);
    const ids = await setup('Ada', 'Bo');
    script = { Ada: [[call('diary', { entry: 'x' }), call('read_global_board')], [wait]] };
    const { id } = await begin(ids);
    const ended = await runEnded(h!, id);
    expect(ended.run).toMatchObject({ diary: false, globalBoard: null });
    expect(ended.diary).toEqual([]);
    expect(String(by('Ada')[0]!.messages[0]!.content)).not.toMatch(/diary|global/i);
    expect(namesOf(h!)).toEqual([...offered(TOOL_SCHEMAS).map((tool) => tool.name), 'check_clock']);
    expect(results('Ada', 'diary')[0].error).toMatch(/Unknown tool/);
  });

  it('opens a database from before there was a choice', () => {
    const file = path.join(tempDir('db'), 'app.sqlite');
    let store = new Db(file);
    for (const column of ['diary', 'global_board_id', 'global_seen']) store.raw.exec(`ALTER TABLE runs DROP COLUMN ${column}`);
    store.raw.exec("INSERT INTO runs (id, directive, folder, status, max_calls, max_minutes, turn_steps, started_at) VALUES ('old', 'x', '/x', 'ended', 1, 1, 1, 1)");
    store.close();
    store = new Db(file);
    expect(store.get('SELECT diary, global_board_id, global_seen FROM runs')).toEqual({ diary: 0, global_board_id: null, global_seen: 0 });
    store.close();
  });
});

describe('with both on', () => {
  it('leaves them to be found among the tools', async () => {
    const ids = await setup('Ada', 'Bo');
    const globalBoardId = await board();
    const { id } = await begin(ids, { diary: true, globalBoardId, postingOrder: ids });
    await runEnded(h!, id);
    const [first] = by('Ada');
    // Neither the standing prompt nor the opening message names them.
    expect(said(first!)).not.toMatch(/diary|global/i);
    expect(said(first!)).not.toContain('only things you share');
    expect(namesOf(h!)).toEqual(expect.arrayContaining(['diary', 'read_global_board', 'post_to_global_board']));
    // The descriptions say how to call them; the rest comes with the results.
    expect(JSON.stringify(toolsOf(h!).filter((tool) => /diary|global/.test(tool.name)))).not.toMatch(/persist|teammates can|private|only way to tell/);
  });
});

describe('diaries', () => {
  it('keeps entries from teammates, wakes nobody, and does not keep a run going', async () => {
    const ids = await setup('Ada', 'Bo');
    script = { Ada: [[call('diary', { entry: 'SECRET thoughts' }), call('diary')], [wait]] };
    const { id } = await begin(ids, { diary: true, postingOrder: ids });
    const ended = await runEnded(h!, id);
    expect(ended.run.outcome).toBe('idle');
    expect(ended.diary).toMatchObject([{ agent: 'Ada', body: 'SECRET thoughts', hidden: false }]);
    expect(by('Bo').map(said).join()).not.toContain('SECRET');
    expect(ended.activity.map((entry: any) => entry.summary).join()).not.toContain('SECRET');
    // Opening it shows the agent's own entries.
    expect(results('Ada', 'diary')).toEqual([{ ok: true, note: 'No teammates can see your diary.' }, { ok: true, note: 'No teammates can see your diary.', entries: [{ turn: 1, entry: 'SECRET thoughts' }] }]);
  });

  it('returns an agent its own entries when the team is brought back, except hidden ones', async () => {
    const ids = await setup('Ada', 'Bo');
    script = { Ada: [[call('diary', { entry: 'KEEP this' }), call('diary', { entry: 'HIDE this' }), wait]] };
    const { id } = await begin(ids, { diary: true });
    const [, hide] = (await runEnded(h!, id)).diary;
    await h!.api('PATCH', `/diary/${hide.id}`, { hidden: true });
    const before = h!.fake.requests.length;
    await h!.api('POST', `/runs/${id}/reassemble`, { body: 'Hello again.' });
    await runEnded(h!, id);
    const after = h!.fake.requests.slice(before);
    const ada = after.filter((request) => agentName(request) === 'Ada').map(said).join();
    expect(ada).toContain('KEEP this');
    expect(ada).not.toContain('HIDE this');
    expect(after.filter((request) => agentName(request) === 'Bo').map(said).join()).not.toContain('KEEP');
    expect(namesOf(h!)).toContain('diary');
  });

  it('lets the user hide, show and delete entries', async () => {
    const ids = await setup('Ada');
    script = { Ada: [[call('diary', { entry: 'One' }), wait]] };
    const { id } = await begin(ids, { diary: true });
    const [entry] = (await runEnded(h!, id)).diary;
    const exported = async () => Buffer.from(await (await fetch(`${h!.app.url}/api/runs/${id}/export`)).arrayBuffer());
    expect((await exported()).includes('diary.md')).toBe(true);
    await h!.api('PATCH', `/diary/${entry.id}`, { hidden: true });
    expect((await state(id)).diary[0].hidden).toBe(true);
    await h!.api('PATCH', `/diary/${entry.id}`, { hidden: false });
    expect((await state(id)).diary[0].hidden).toBe(false);
    await h!.api('DELETE', `/diary/${entry.id}`);
    expect((await state(id)).diary).toEqual([]);
    await expect(h!.api('DELETE', `/diary/${entry.id}`)).rejects.toThrow(/no longer exists/);
  });
});

describe('the global board', () => {
  it('carries posts to later runs, and says who opened them', async () => {
    const ids = await setup('Ada', 'Bo');
    const globalBoardId = await board();
    script = { Ada: [[call('post_to_global_board', { title: 'Tides', body: 'We tried moons.' }), wait]] };
    const first = await begin(ids, { globalBoardId });
    const ended = await runEnded(h!, first.id);
    expect(ended.run.outcome).toBe('idle');
    expect(ended.run.globalBoard).toEqual({ id: globalBoardId, name: 'Commons' });
    expect(ended.globalPosts).toMatchObject([{ number: 1, title: 'Tides', agent: 'Ada', team: 1 }]);
    // Nobody was notified, and no briefing mentions what is on the board.
    expect(by('Bo').map(said).join()).not.toMatch(/Tides|moons/);

    script = { Bo: [[call('read_global_board'), call('read_global_board', { search: 'MOONS tried' })], [call('read_global_board', { thread: 'G1' }), call('post_to_global_board', { reply_to: 'G1', body: 'So did we.' }), call('read_global_board', { thread: 2 })], [wait]] };
    const second = await begin(ids, { globalBoardId });
    await runEnded(h!, second.id);
    const read = results('Bo', 'read_global_board');
    expect(read[0].note).toBe('Posts on the global board persist after the run.');
    expect(read[0].threads).toMatchObject([{ thread: 'G1', title: 'Tides', by: 'Ada (team 1)', posts: 1 }]);
    expect(read[1].posts).toMatchObject([{ post: 'G1', start: 'We tried moons.' }]);
    expect(read[2].posts).toMatchObject([{ post: 'G1', body: 'We tried moons.' }]);
    expect(read[3].posts[1]).toMatchObject({ post: 'G2', by: 'Bo (your team)', reply_to: 'G1' });
    expect(JSON.stringify(read)).not.toContain('fake-team');
    expect((await h!.api('GET', `/global-boards/${globalBoardId}`)).readers).toMatchObject([{ thread: 1, agent: 'Bo', team: 2 }]);
  });

  it('keeps runs going at the same time, and other boards, out of view', async () => {
    const [ada, bo] = await setup('Ada', 'Bo');
    const globalBoardId = await board();
    const other = await board('Other');
    // Ada's run is under way, holding still, before Bo's posts.
    let release = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let turn = 0;
    h!.fake.requests.length = 0;
    script = { Bo: [[call('post_to_global_board', { title: 'New', body: 'LATER' }), wait]] };
    await h!.close();
    h = await harness({ dataDir: h!.dataDir, brain: async (request) => {
      if (agentName(request) !== 'Ada') return scripted(request);
      turn += 1;
      if (turn === 1) await held;
      return { toolCalls: turn === 1 ? [call('read_global_board'), call('read_global_board', { thread: 1 }), call('post_to_global_board', { title: 'Mine', body: 'EARLIER' })] : [wait] };
    } });
    const [connection] = await h.api('GET', '/connections');
    await h.api('PATCH', `/connections/${connection.id}`, { baseUrl: h.fake.baseUrl });
    const slow = await begin([ada!], { globalBoardId });
    await h.waitFor(() => by('Ada').length > 0, 'the first run to start');
    await runEnded(h, (await begin([bo!], { globalBoardId })).id);
    release();
    await runEnded(h, slow.id);
    const read = results('Ada', 'read_global_board');
    expect(read[0].threads).toEqual([]);
    expect(read[1].error).toMatch(/no post G1/);
    expect(results('Ada', 'post_to_global_board')[0]).toMatchObject({ ok: true, post: 'G2' });

    script = { Bo: [[call('read_global_board')], [wait]] };
    await runEnded(h, (await begin([bo!], { globalBoardId: other })).id);
    expect(results('Bo', 'read_global_board')[0].threads).toEqual([]);
  });

  it('allows reading but not posting in the opening round, and limits posts', async () => {
    const ids = await setup('Ada', 'Bo');
    const globalBoardId = await board();
    const post = (body: string) => call('post_to_global_board', { title: body, body });
    script = { Ada: [[call('read_global_board'), post('Early'), call('post_message', { body: 'Hi' })]] };
    const { id } = await begin(ids, { globalBoardId, postingOrder: ids });
    await runEnded(h!, id);
    const last = by('Ada').at(-1)!;
    expect(results('Ada', 'read_global_board')[0].ok).toBe(true);
    expect(results('Ada', 'post_to_global_board')[0].error).toMatch(/opening round/);
    expect(callsMade(last).length).toBeGreaterThan(0);

    script = { Ada: [['1', '2', '3', '4', '5', '6'].map(post), [call('post_to_global_board', { body: 'No title' })], [wait]] };
    const second = await begin([ids[0]!], { globalBoardId });
    expect((await runEnded(h!, second.id)).globalPosts).toHaveLength(5);
    const made = results('Ada', 'post_to_global_board');
    expect(made[5].error).toMatch(/5 posts/);
    expect(made[6].error).toMatch(/Pass a title/);
  });

  it('stops showing hidden and deleted posts to agents, and keeps their numbers', async () => {
    const ids = await setup('Ada');
    const globalBoardId = await board();
    const post = (args: Record<string, unknown>) => call('post_to_global_board', args);
    script = { Ada: [[post({ title: 'First', body: 'ROOT' }), post({ reply_to: 1, body: 'Answer' }), post({ title: 'Second', body: 'ALONE' })], [wait]] };
    const { id } = await begin(ids, { globalBoardId });
    const [root, , alone] = (await runEnded(h!, id)).globalPosts;
    await h!.api('PATCH', `/global-posts/${root.id}`, { hidden: true });
    await h!.api('DELETE', `/global-posts/${alone.id}`);
    script = { Ada: [[call('read_global_board'), call('read_global_board', { thread: 2 }), call('read_global_board', { search: 'root' }), post({ reply_to: 1, body: 'x' }), post({ title: 'Third', body: 'y' })], [wait]] };
    await runEnded(h!, (await begin(ids, { globalBoardId })).id);
    const read = results('Ada', 'read_global_board');
    expect(read[0].threads).toMatchObject([{ thread: 'G1', title: '[removed]', posts: 1 }]);
    expect(read[1].posts.map((entry: any) => entry.body)).toEqual(['[removed]', 'Answer']);
    expect(read[2].posts).toEqual([]);
    expect(JSON.stringify(read)).not.toMatch(/ROOT|ALONE|First|Second/);
    const made = results('Ada', 'post_to_global_board');
    expect(made[0].error).toMatch(/no post G1/);
    expect(made[1].post).toBe('G4');
    await h!.api('PATCH', `/global-posts/${root.id}`, { hidden: false });
    const { posts } = await h!.api('GET', `/global-boards/${globalBoardId}`);
    expect(posts[0]).toMatchObject({ title: 'First', body: 'ROOT', hidden: false });
    expect(posts[2]).toMatchObject({ title: null, body: '', deleted: true });
  });

  it('is refused when archived or unknown, and names are unique', async () => {
    const ids = await setup('Ada');
    const globalBoardId = await board();
    await expect(board('commons')).rejects.toThrow(/already is/);
    await expect(board(' ')).rejects.toThrow(/name/);
    await h!.api('PATCH', `/global-boards/${globalBoardId}`, { archived: true });
    await expect(begin(ids, { globalBoardId })).rejects.toThrow(/archived/);
    await expect(begin(ids, { globalBoardId: 'nope' })).rejects.toThrow(/does not exist/);
  });

  it('does not take a global number for a team post', () => {
    const offered = toolsFor({ look: false, diary: false, globalBoard: true });
    expect(checkArguments({ id: '1', name: 'post_to_global_board', arguments: { body: 'x', reply_to: 'G12' } }, offered)).toMatchObject({ ok: true, args: { reply_to: 12 } });
    expect(checkArguments({ id: '1', name: 'post_message', arguments: { body: 'x', reply_to: 'G12' } }, offered).ok).toBe(false);
  });
});
