import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { agentName, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { SPACE_TOOL, TOOL_SCHEMAS, toolsFor } from '../server/runner/tools.js';
import { GUIDE, MAX_WAKES, Space, spaceMarkdown, spaceOf } from '../server/space.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

/** A workspace on its own, with what it told whom. */
function make(...agents: string[]) {
  const db = new Db(':memory:');
  const told: Array<{ to: string; message: string; wakes: boolean }> = [];
  const present = [...agents];
  const hooks = { log: () => undefined, tell: (to: string, message: string, wakes: boolean) => { told.push({ to, message, wakes }); }, present: () => present, postExists: (id: number) => id === 1 };
  const space = new Space(db, new EventHub(), 'run', agents, hooks);
  const act = (agent: string, ...steps: Array<Record<string, unknown>>): any => space.call(agent, { steps });
  const ok = (agent: string, ...steps: Array<Record<string, unknown>>): any => { const result = act(agent, ...steps); expect(result).toMatchObject({ ok: true }); return result.results; };
  const open = (agent: string, what?: string): any => space.call(agent, what === undefined ? {} : { open: what });
  return { db, space, act, ok, open, told, present, view: () => spaceOf(db, 'run'), values: (id: number) => spaceOf(db, 'run').objects.flatMap((object) => object.entries).find((entry) => entry.id === id)?.values };
}

const set = (values: Record<string, string>) => Object.entries(values).map(([field, value]) => ({ field, value }));
const things = { do: 'make', object: 'things', fields: [{ name: 'what', type: 'text' }, { name: 'who', type: 'agent' }, { name: 'state', type: 'choice', choices: ['a', 'b'] }] };

describe('what agents are told', () => {
  it('says in the tool only that there is a workspace, and suggests no use anywhere', () => {
    expect(SPACE_TOOL.description).toBe("Your team's shared workspace. With no arguments, opens it.");
    expect(`${JSON.stringify(SPACE_TOOL)}${GUIDE.join(' ')}`).not.toMatch(/check.?list|to-?do|task|kanban|poll|vote|claim|lock|queue|budget|for example|e\.g\./i);
    expect(toolsFor({ look: false, diary: false, globalBoard: false })).toEqual(TOOL_SCHEMAS);
  });

  it('explains the blocks once, when an agent opens it, and again after its conversation was cut', () => {
    const { open, act, space } = make('Ada', 'Bo');
    expect(open('Ada')).toEqual({ ok: true, objects: [], guide: GUIDE });
    expect(open('Ada').guide).toBeUndefined();
    // Someone who starts without opening it gets the explanation with the first mistake.
    expect(act('Bo', { do: 'dance' })).toMatchObject({ ok: false, guide: GUIDE });
    space.forget('Ada');
    expect(open('Ada').guide).toEqual(GUIDE);
  });
});

describe('blocks', () => {
  it('holds typed entries and refuses what does not fit', () => {
    const { ok, act, values, open } = make('Ada', 'Bo');
    ok('Ada', { ...things, fields: [...things.fields, { name: 'done', type: 'yes_no' }, { name: 'n', type: 'number' }, { name: 'see', type: 'link' }] });
    expect(ok('Ada', { do: 'add', object: 'Things', values: { what: 'x', who: '$me', state: 'B', done: true, n: 3, see: 'src//app.js:4' } })).toEqual([{ added: 'E1' }]);
    expect(values(1)).toEqual({ what: 'x', who: 'Ada', state: 'b', done: true, n: 3, see: 'src/app.js:4' });
    for (const [field, value] of [['who', 'Zed'], ['state', 'c'], ['done', 'maybe'], ['n', 'many'], ['see', '#99'], ['see', 'E99'], ['nope', '1']] as const) {
      expect(act('Bo', { do: 'change', entry: 'E1', values: set({ [field]: value }) }).ok, `${field} ${value}`).toBe(false);
    }
    ok('Bo', { do: 'change', entry: 'E1', values: set({ what: '', see: '#1' }) });
    expect(values(1)).toMatchObject({ see: '#1' });
    expect(values(1)).not.toHaveProperty('what');
    const opened = open('Bo', 'e1');
    expect(opened).toMatchObject({ entry: 'E1', by: 'Ada', changed_by: 'Bo' });
    expect(opened.history).toHaveLength(2);
    expect(act('Bo', { do: 'make', object: 'E7', fields: [{ name: 'a', type: 'text' }] }).ok).toBe(false);
    expect(act('Bo', { do: 'make', object: 'x', fields: [{ name: '__proto__', type: 'text' }] }).ok).toBe(false);
    ok('Bo', { do: 'make', object: 'odd', fields: [{ name: 'constructor', type: 'text' }] }, { do: 'add', object: 'odd' });
    expect(open('Bo', 'odd').entries).toEqual([{ entry: 'E2', by: 'Bo', values: {} }]);
  });

  it('carries out all steps of a call or none', () => {
    const { act, view } = make('Ada');
    expect(act('Ada', things, { do: 'add', object: 'things', values: set({ who: 'Zed' }) }).error).toMatch(/^Nothing was done, because step 2 failed/);
    expect(view()).toMatchObject({ objects: [], events: [] });
  });

  it('lets only one agent through a condition, and records the one held back', () => {
    const { ok, act, values, view } = make('Ada', 'Bo');
    const take = { do: 'use', object: 'things', name: 'take', entry: 'E1' };
    expect(ok('Ada', things, { do: 'action', object: 'things', name: 'take', steps: [{ do: 'change', if: [{ field: 'who', is: 'empty' }], entry: '$entry', values: set({ who: '$me' }) }] }, { do: 'add', object: 'things' }, { do: 'add', object: 'things' })[1]).toEqual({ defined: 'take', takes: ['entry'] });
    ok('Bo', take);
    expect(act('Ada', take)).toMatchObject({ ok: false, error: expect.stringContaining('who is Bo') });
    expect(values(1)).toEqual({ who: 'Bo' });
    // Without naming an entry, the first that fits.
    expect(ok('Ada', { do: 'change', object: 'things', if: [{ field: 'who', is: 'empty' }], values: set({ who: '$me' }) })).toEqual([{ changed: 'E2' }]);
    expect(act('Ada', { do: 'change', object: 'things', if: [{ field: 'who', is: 'empty' }], values: set({ who: '$me' }) }).ok).toBe(false);
    expect(view().events.filter((event) => event.verb === 'held')).toHaveLength(2);
    expect(view().uses.find((use) => use.block === 'action')).toEqual({ block: 'action', count: 2, agents: ['Ada', 'Bo'] });
  });

  it('checks an action when it is made and asks for what it needs when it is used', () => {
    const { ok, act, values } = make('Ada');
    ok('Ada', things);
    const action = (steps: unknown) => ({ do: 'action', object: 'things', name: 'n', steps });
    expect(act('Ada', action([{ do: 'use', name: 'n' }])).error).toMatch(/can be made of/);
    expect(act('Ada', action([{ do: 'change', values: set({ nope: '1' }) }])).ok).toBe(false);
    ok('Ada', action([{ do: 'add', values: set({ what: '$text', who: '$me' }) }]));
    expect(act('Ada', { do: 'use', object: 'things', name: 'n' }).error).toContain('text');
    expect(act('Ada', { do: 'use', object: 'things', name: 'n', entry: 'E1', values: { text: 'hi' } }).error).toContain('does not take: entry');
    ok('Ada', { do: 'use', object: 'things', name: 'n', values: { $text: 'costs $5' } });
    expect(values(1)).toEqual({ what: 'costs $5', who: 'Ada' });
  });

  it('wakes who a watch names when something comes about, never the one who did it', () => {
    const { ok, told } = make('Ada', 'Bo');
    ok('Ada', things, { do: 'add', object: 'things', values: set({ who: 'Ada', state: 'a' }) }, { do: 'add', object: 'things', values: set({ who: 'Bo', state: 'a' }) },
      { do: 'watch', object: 'things', name: 'b', if: [{ field: 'state', is: 'equal', value: 'b' }], wake: ['$who'] },
      { do: 'watch', object: 'things', name: 'every', if: [{ field: 'state', is: 'equal', value: 'b' }], when: 'all' });
    ok('Ada', { do: 'change', entry: 'E1', values: set({ state: 'b' }) });
    expect(told).toEqual([]);
    ok('Ada', { do: 'change', entry: 'E2', values: set({ state: 'b' }) });
    expect(told).toEqual([{ to: 'Bo', message: expect.stringContaining('E2 now fits'), wakes: true }]);
    // Still so after another change: not news.
    ok('Ada', { do: 'change', entry: 'E2', values: set({ what: 'x' }) });
    expect(told).toHaveLength(1);
    ok('Bo', { do: 'change', entry: 'E1', values: set({ state: 'a' }) });
    ok('Bo', { do: 'change', entry: 'E1', values: set({ state: 'b' }) });
    expect(told.slice(1).map(({ to, message }) => [to, message.split(' ')[0]])).toEqual([['Ada', '"b"'], ['Ada', '"every"']]);
  });

  it('stops waking an agent that has been woken often, but still tells it', () => {
    const { ok, told } = make('Ada', 'Bo');
    ok('Bo', things, { do: 'add', object: 'things' }, { do: 'watch', object: 'things', name: 'any' });
    for (let i = 0; i < MAX_WAKES + 2; i += 1) ok('Ada', { do: 'change', entry: 'E1', values: set({ what: String(i) }) });
    expect(told.map((entry) => entry.wakes)).toEqual([...Array(MAX_WAKES).fill(true), false, false]);
  });

  it('selects, sorts and counts in views', () => {
    const { ok, open } = make('Ada', 'Bo');
    ok('Ada', { do: 'make', object: 'x', fields: [{ name: 'n', type: 'number' }, { name: 'c', type: 'choice', choices: ['p', 'q'] }] },
      ...[[3, 'p'], [10, 'q'], [5, 'p']].map(([n, c]) => ({ do: 'add', object: 'x', values: { n, c } })), { do: 'add', object: 'x' },
      { do: 'view', object: 'x', name: 'top', if: [{ field: 'n', is: 'more', value: '3' }], sort_by: 'n', descending: true },
      { do: 'view', object: 'x', name: 'counts', count_by: 'c' }, { do: 'view', object: 'x', name: 'mine', if: [{ field: 'by', is: 'equal', value: '$me' }] });
    expect(open('Bo', 'top').entries.map((entry: any) => entry.values.n)).toEqual([10, 5]);
    expect(open('Bo', 'x/counts')).toMatchObject({ total: 4, counts: [{ value: 'p', count: 2 }, { value: 'q', count: 1 }, { value: 'nothing', count: 1 }] });
    expect(open('Bo', 'mine').entries).toEqual([]);
    expect(open('Ada', 'mine').entries).toHaveLength(4);
  });
});

describe('sealed entries', () => {
  const sealed = { do: 'make', object: 's', sealed: true, fields: [{ name: 'word', type: 'text' }] };

  it('keeps every way in shut until all have added one, then opens for everyone', () => {
    const { ok, act, open, told, space } = make('Ada', 'Bo', 'Cy');
    ok('Ada', sealed, { do: 'add', object: 's', values: { word: 'SECRET' } }, { do: 'view', object: 's', name: 'v', if: [{ field: 'word', is: 'contains', value: 'SECRET' }] }, { do: 'watch', object: 's', name: 'w', if: [{ field: 'word', is: 'not_empty' }], wake: ['Cy'] });
    const attempts = [open('Bo'), open('Bo', 's'), open('Bo', 'v'), open('Bo', 'E1'), act('Bo', { do: 'change', entry: 'E1', values: { word: 'x' } }), act('Bo', { do: 'remove', entry: 'E1' }), act('Bo', { do: 'change', object: 's', if: [{ field: 'word', is: 'contains', value: 'S' }], values: { word: 'x' } })];
    // The agent's own search text comes back in the view's description, so look only at values.
    expect(JSON.stringify(attempts.map((attempt) => [attempt.entries, attempt.history, attempt.error]))).not.toContain('SECRET');
    expect(attempts.slice(3).every((attempt) => !attempt.ok)).toBe(true);
    // Only that something changed. (Bo has just opened it, so for Bo it is not news.)
    expect(space.news('Bo')).toEqual([]);
    expect(space.news('Cy').join()).toBe('- "s": made or changed by Ada');
    expect(open('Ada', 's').entries[0].values.word).toBe('SECRET');
    ok('Bo', { do: 'add', object: 's', values: { word: 'two' } });
    expect(told).toEqual([]);
    ok('Cy', { do: 'add', object: 's', values: { word: 'three' } });
    expect(open('Bo', 's').entries.map((entry: any) => entry.values.word)).toEqual(['SECRET', 'two', 'three']);
    expect(told.map((entry) => entry.to)).toEqual(['Ada', 'Bo']);
  });

  it('does not wait for an agent that has dropped out, or for a team that has stopped', () => {
    const first = make('Ada', 'Bo');
    first.ok('Ada', sealed, { do: 'add', object: 's' });
    first.present.splice(1);
    first.space.someoneLeft();
    expect(first.view().objects[0]!.seal).toBe('opened');
    const second = make('Ada', 'Bo');
    second.ok('Ada', sealed);
    expect(second.space.idle()).toBe(false);
    second.ok('Ada', { do: 'add', object: 's' });
    expect(second.space.idle()).toBe(true);
    expect(second.told.map((entry) => entry.to)).toEqual(['Ada']);
    expect(second.space.idle()).toBe(false);
  });
});

describe('timers', () => {
  it('runs out after turns without a change, once per change', () => {
    const { ok, space, values, told } = make('Ada', 'Bo');
    space.turn(1);
    ok('Ada', things, { do: 'add', object: 'things', values: { who: 'Bo' } }, { do: 'timer', object: 'things', name: 't', if: [{ field: 'who', is: 'not_empty' }], after_turns: 3, values: { state: 'b' }, wake: ['$who'] });
    space.turn(3);
    ok('Bo', { do: 'change', entry: 'E1', values: { what: 'x' } });
    space.turn(5);
    expect(values(1)).not.toHaveProperty('state');
    space.turn(6);
    expect(values(1)).toMatchObject({ state: 'b' });
    expect(told).toEqual([{ to: 'Bo', message: expect.stringContaining('ran out for E1'), wakes: true }]);
    space.turn(50);
    expect(told).toHaveLength(1);
  });

  it('runs out when the team has stopped, and two timers that undo each other cannot go on for ever', () => {
    const { ok, space, told, values } = make('Ada');
    ok('Ada', things, { do: 'add', object: 'things', values: { state: 'a' } },
      { do: 'timer', object: 'things', name: 'x', if: [{ field: 'state', is: 'equal', value: 'a' }], after_turns: 1, values: { state: 'b' } },
      { do: 'timer', object: 'things', name: 'y', if: [{ field: 'state', is: 'equal', value: 'b' }], after_turns: 1, values: { state: 'a' } });
    expect(space.idle()).toBe(false);
    expect(values(1)).toEqual({ state: 'a' });
    // A watch might wake somebody, so now they do run out.
    ok('Ada', { do: 'watch', object: 'things', name: 'w', if: [{ field: 'what', is: 'not_empty' }] });
    expect(space.idle()).toBe(false);
    ok('Ada', { do: 'timer', object: 'things', name: 'z', after_turns: 100, wake: ['Ada'] });
    expect(space.idle()).toBe(true);
    expect(told).toHaveLength(1);
  });
});

describe('quantities', () => {
  it('can be moved but never made or lost', () => {
    const { ok, act, values, view } = make('Ada', 'Bo');
    const move = (amount: unknown, from: string, to: string, extra = {}) => ({ do: 'move', object: 'q', field: 'units', amount, from, to, ...extra });
    ok('Ada', { do: 'make', object: 'q', fields: [{ name: 'who', type: 'agent' }, { name: 'units', type: 'quantity', total: 10 }] }, { do: 'add', object: 'q', values: { who: 'Ada' } }, { do: 'add', object: 'q', values: { who: 'Bo' } }, move(6, 'pool', 'E1'), move('2', 'E1', 'E2'));
    const total = () => view().objects[0]!.pool.units! + view().objects[0]!.entries.reduce((sum, entry) => sum + Number(entry.values.units ?? 0), 0);
    expect([values(1)!.units, values(2)!.units, total()]).toEqual([4, 2, 10]);
    for (const bad of [move(5, 'E1', 'E2'), move(-1, 'E1', 'E2'), move(0.5, 'E1', 'E2'), move(1, 'E1', 'E1'), { do: 'change', entry: 'E1', values: { units: 99 } }, { do: 'add', object: 'q', values: { units: 1 } }, { do: 'make', object: 'q', fields: [{ name: 'units', type: 'quantity', total: 5 }] }]) expect(act('Bo', bad).ok, JSON.stringify(bad)).toBe(false);
    expect(act('Bo', move(1, 'E1', 'E2', { if: [{ field: 'who', is: 'equal', value: '$me' }] })).ok).toBe(false);
    ok('Bo', { do: 'remove', entry: 'E1' });
    expect([view().objects[0]!.pool.units, total()]).toEqual([8, 10]);
    expect(spaceMarkdown(view())).toContain('8 units in the pool');
  });
});

// ---- on a run ------------------------------------------------------------

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

type Call = { name: string; arguments: Record<string, unknown> };
const wait: Call = { name: 'finish_turn', arguments: { action: 'wait' } };
const space = (args: Record<string, unknown> = {}): Call => ({ name: 'shared_workspace', arguments: args });
const by = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name);
const said = (request: FakeRequest) => JSON.stringify(request.messages);
let script: Record<string, Call[][]> = {};
const scripted: Brain = (request) => {
  // Bo acts once Ada has asked for it, whenever that is.
  if (agentName(request) === 'Bo' && said(request).includes('Bo, go on.') && !request.messages.some((message) => message.role === 'tool' && message.content?.includes('"changed":"E1"'))) return { toolCalls: [space({ steps: [{ do: 'change', entry: 'E1', values: set({ state: 'b' }) }] })] };
  return { toolCalls: script[agentName(request)]?.shift() ?? [wait] };
};

async function start(moves: typeof script, extra: Record<string, unknown> = {}) {
  script = moves;
  h = await harness({ brain: scripted });
  const conn = await h.addConnection('Fake');
  const ids = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
  const { id } = await h.api<{ id: string }>('POST', '/runs', { directive: 'Build.', agentIds: ids, folder: tempDir('work'), sharedSpace: true, postingOrder: ids, ...extra });
  return id;
}

describe('on a run', () => {
  it('is mentioned nowhere but among the tools until there is something in it', async () => {
    const id = await start({});
    const ended = await runEnded(h!, id);
    expect(ended.space).toEqual({ files: [], objects: [], uses: [], events: [] });
    for (const request of h!.fake.requests) expect(said(request)).not.toMatch(/shared.workspace/i);
    const system = String(by('Ada')[0]!.messages[0]!.content);
    expect(system).not.toMatch(/workspace|only things you share/i);
    expect((by('Ada')[0]!.tools as any[]).map((tool) => tool.function.name)).toContain('shared_workspace');
  });

  it('is not there when it is off', async () => {
    const id = await start({ Ada: [[space()]] }, { sharedSpace: false });
    const ended = await runEnded(h!, id);
    expect(ended.run.sharedSpace).toBe(false);
    expect(ended.space).toBeNull();
    expect((by('Ada')[0]!.tools as any[]).map((tool) => tool.function.name)).toEqual(TOOL_SCHEMAS.map((tool) => tool.name));
  });

  it('stays shut during the opening round, wakes a waiting agent, and reaches the user, the export and a team brought back', async () => {
    const post: Call = { name: 'post_message', arguments: { body: 'Hello.' } };
    const id = await start({
      Ada: [[space({ steps: [things] }), post], [space({ steps: [things, { do: 'add', object: 'things' }, { do: 'watch', object: 'things', name: 'w', if: [{ field: 'state', is: 'equal', value: 'b' }] }] }), { name: 'post_message', arguments: { body: 'Bo, go on.', mentions: ['Bo'] } }], [wait]],
      Bo: [[post]],
    });
    const ended = await runEnded(h!, id);
    expect(said(by('Ada').at(-1)!)).toContain('The shared workspace can be changed once the opening round is over');
    expect(said(by('Ada').at(-1)!)).toMatch(/From the shared workspace:.*E1 now fits/);
    expect(said(by('Bo').at(-1)!)).toContain('- \\"things\\": made or changed by Ada');
    expect(ended.space.events.map((event: any) => event.verb)).toEqual(['made', 'added', 'defined', 'changed', 'fired']);
    expect(ended.activity.filter((entry: any) => entry.kind === 'space')).toHaveLength(5);
    const zip = Buffer.from(await (await fetch(`${h!.app.url}/api/runs/${id}/export`)).arrayBuffer());
    expect(zip.includes('workspace.md')).toBe(true);

    const before = h!.fake.requests.length;
    script = { Ada: [[space({ open: 'things' })]], Bo: [[wait]] };
    await h!.api('POST', `/runs/${id}/reassemble`, { body: 'Hello again.' });
    await runEnded(h!, id);
    const after = h!.fake.requests.slice(before).map(said).join();
    expect(after).toContain('is as the team left it and holds: things.');
    expect(after).toMatch(/entry\\+":\\+"E1/);
  });

  it('opens a database from before there was one', () => {
    const file = path.join(tempDir('db'), 'app.sqlite');
    let store = new Db(file);
    store.raw.exec('ALTER TABLE runs DROP COLUMN shared_space');
    store.close();
    store = new Db(file);
    expect(store.all<{ name: string }>('PRAGMA table_info(runs)').map((row) => row.name)).toContain('shared_space');
    store.close();
  });
});
