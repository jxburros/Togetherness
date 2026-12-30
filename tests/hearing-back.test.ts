import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { agentName, type Brain } from '../server/fake-provider.js';
import { Leadership, leadershipOf, leadershipView } from '../server/leadership.js';
import { findName } from '../server/names.js';
import { checkArguments, SPACE_TOOL, TOOL_SCHEMAS } from '../server/runner/tools.js';
import { Space, spaceMarkdown, spaceOf } from '../server/space.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { busy, call, does, finish, resultsOf, script, sentTo, textOf } from './script.js';

/** What 78 real runs showed agents believing that was not so, or being held up by. See RUN-FINDINGS.md. */

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function team(names: string[], brain: Brain, options: Record<string, unknown> = {}) {
  h = await harness({ brain });
  const conn = await h.addConnection('Fake', { maxConcurrent: 5 });
  const agentIds: string[] = [];
  for (const name of names) agentIds.push(await h.addAgent(name, conn));
  const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder, ...options });
  return id as string;
}
const post = (body: string, extra: Record<string, unknown> = {}) => call('post_message', { body, ...extra });
const write = (file: string, content: string) => call('write_file', { path: file, content });
const errors = async (id: string, name: string) => (await resultsOf(h!, id, name)).filter((result) => result.ok === false).map((result) => String(result.error));
const board = (state: any) => state.posts.map((one: any) => one.body).join('\n');

describe('names', () => {
  it('are found by whole words that fit only one of them', () => {
    const names = ['Intern May Lynn', 'Intern Ralph', 'Boss Bo', 'Boss Bill', 'Bo'];
    expect(findName(names, 'May Lynn')).toBe('Intern May Lynn');
    expect(findName(names, ' @ralph ')).toBe('Intern Ralph');
    // The whole name comes before a part of another.
    expect(findName(names, 'bo')).toBe('Bo');
    for (const wrong of ['Boss', 'Intern', 'May Ralph', 'Lyn', 'Bil', '', '@', null, undefined]) expect(findName(names, wrong), String(wrong)).toBeUndefined();
  });

  it('may be short in mentions, private messages and votes, and not when two agents could be meant', async () => {
    const id = await team(['Intern May Lynn', 'Boss Bo', 'Boss Bill'], script({
      'Boss Bo': [does(post('Look at this.', { mentions: ['May Lynn'] }), call('send_private_message', { to: ['Lynn'], body: 'PSST' }), post('And you?', { mentions: ['Boss'] }), finish('wait'))],
    }), { privateMessages: true });
    const state = await runEnded(h!, id);
    expect(state.privateMessages.map((message: any) => message.to)).toEqual([['Intern May Lynn']]);
    expect(sentTo(h!, 'Intern May Lynn').map(textOf).join('\n')).toContain('Look at this.');
    expect(await errors(id, 'Boss Bo')).toContainEqual(expect.stringMatching(/Nobody on this run is called "Boss"\. Agents: /));
  });
});

describe('arguments', () => {
  const edits = [{ old_text: 'a', new_text: 'b' }];
  const check = (name: string, args: Record<string, unknown>) => checkArguments({ id: '1', name, arguments: args } as any, [...TOOL_SCHEMAS, SPACE_TOOL]) as any;

  it('are read when a list came as text, and shown as they should be when it cannot be read', () => {
    expect(check('edit_file', { path: 'a', base_revision: '1', edits: JSON.stringify(edits) }).args.edits).toEqual(edits);
    // As real models sent it.
    const broken = check('edit_file', { path: 'a', base_revision: '1', edits: '[{"old_text">  .skip {", "new_text">  .visually-hidden {"}]' });
    expect(broken).toMatchObject({ ok: false, error: 'Nothing was done: edits was sent as text that cannot be read as a list. Send it as a list, not in quotation marks: edits: [{"old_text": "...", "new_text": "..."}]' });
    // Text that is meant as text stays text.
    expect(check('write_file', { path: 'a.json', content: '[1]' }).args.content).toBe('[1]');
  });

  it('of the shared workspace are one step when they were written as one, and never passed over', () => {
    const add = { do: 'add', object: 'things', values: [{ field: 'what', value: 'x' }] };
    expect(check('shared_workspace', { ...add, open: 'things' }).args).toEqual({ open: 'things', steps: [add] });
    const action = { do: 'action', object: 'things', name: 'take', steps: [{ do: 'remove' }] };
    expect(check('shared_workspace', action).args).toEqual({ steps: [action] });
    expect(check('shared_workspace', { object: 'things', values: [] })).toMatchObject({ ok: false, error: expect.stringMatching(/^Nothing was done: object, values belong inside a step\./) });
    expect(check('shared_workspace', { ...add, steps: [add] })).toMatchObject({ ok: false });
    expect(check('shared_workspace', {}).args).toEqual({});
    expect(check('shared_workspace', { steps: [add] }).args).toEqual({ steps: [add] });
  });
});

describe('a turn', () => {
  it('stays open once when something in the same reply was refused, and says what', async () => {
    const id = await team(['Ada', 'Bo'], script({
      Ada: [does(post('Hello.', { mentions: ['Zed'] }), finish('wait', { note: 'Posted.' })), (request) => (/has not ended/.test(textOf(request)) ? does(post('Hello, Bo.', { mentions: ['Bo'] }), finish('wait')) : null)],
      // Ends anyway: it is asked once, not for ever.
      Bo: [does(post('x', { mentions: ['Zed'] }), finish('wait')), does(post('x', { mentions: ['Zed'] }), finish('wait'))],
    }));
    const state = await runEnded(h!, id);
    expect((await errors(id, 'Ada'))[1]).toBe('Your turn has not ended, because post_message in this same response was refused and did not happen. The result above says why. Do it again if it is still needed, then call finish_turn.');
    expect(state.posts.filter((one: any) => one.author === 'Ada').map((one: any) => one.body)).toEqual(['Hello, Bo.']);
    expect((await errors(id, 'Bo')).filter((error) => /has not ended/.test(error))).toHaveLength(1);
  });

  it('ends all the same when only looking something up failed, or no reply is left', async () => {
    const id = await team(['Ada', 'Bo'], script({ Ada: [does(call('read_file', { path: 'none.md' }), finish('wait'))], Bo: [does(post('x', { mentions: ['Zed'] }), finish('wait'))] }), { turnSteps: 1 });
    await runEnded(h!, id);
    expect([...await errors(id, 'Ada'), ...await errors(id, 'Bo')].filter((error) => /has not ended/.test(error))).toEqual([]);
  });

  it('that goes on without doing anything becomes a wait the second time', async () => {
    const id = await team(['Ada'], (request) => (request.messages.length > 12 ? does(finish('wait')) : does(finish('continue'))));
    const state = await runEnded(h!, id);
    expect(state.run.outcome).toBe('idle');
    expect(sentTo(h!, 'Ada')).toHaveLength(2);
    expect((await resultsOf(h!, id, 'Ada')).at(-1)).toMatchObject({ ok: true, note: expect.stringMatching(/it ends as "wait"/) });
  });

  it('that does something may go on as often as it likes', async () => {
    let n = 0;
    const id = await team(['Ada'], () => { n += 1; return n % 2 ? does(finish('continue')) : n < 10 ? does(busy, finish('continue')) : does(finish('wait')); });
    await runEnded(h!, id);
    expect(n).toBe(10);
  });
});

describe('files', () => {
  it('with a null character are refused before anything is written', async () => {
    const id = await team(['Ada'], script({ Ada: [does(write('odd.txt', 'a\0b'), finish('wait'))] }));
    await runEnded(h!, id);
    expect(await errors(id, 'Ada')).toContainEqual(expect.stringMatching(/odd\.txt was not written: the content has a null character/));
    expect(fs.existsSync(path.join(h!.folder, 'odd.txt'))).toBe(false);
  });
});

describe('the opening round', () => {
  it('gives an agent whose first post was refused its place again, and names the board of the team', async () => {
    h = await harness({ brain: script({
      Ada: [does(call('post_to_global_board', { title: 'Hi', body: 'I take the parser.' }), finish('wait', { note: 'Posted my opening.' })), does(post('I take the parser.'), finish('wait'))],
      Bo: [does(post('x'.repeat(601)), finish('wait', { note: 'Posted my opening.' })), does(post('I take the tests.'), finish('wait'))],
    }) });
    const conn = await h.addConnection('Fake');
    const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const board = await h.api('POST', '/global-boards', { name: 'Commons' });
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder, postingOrder: agentIds, globalBoardId: board.id });
    const state = await runEnded(h, id);
    expect(state.posts.filter((one: any) => one.kind === 'post').map((one: any) => one.body)).toEqual(['I take the parser.', 'I take the tests.']);
    expect((await errors(id, 'Ada'))[0]).toBe('Not posted. This is the global board, which stays after the run for other teams. A first post to your own team is made with post_message. You can post here once the opening round is over.');
    // Neither needed a second chance: both posted in their own place.
    expect(state.activity.some((entry: any) => /second chance/.test(entry.summary))).toBe(false);
  });
});

describe('votes', () => {
  const leadership = (names: string[]) => {
    const said: string[] = [];
    const hooks = { announce: (text: string) => { said.push(text); }, present: () => names, leaderGone: () => undefined } as any;
    const db = new Db(':memory:');
    const made = new Leadership(db, new EventHub(), 'run', names, hooks);
    return { said, act: (agent: string, args: Record<string, unknown> = {}): any => made.call(agent, args), view: () => leadershipView(leadershipOf(db, 'run'), names) };
  };

  it('given after the outcome is certain are put on record and change nothing', () => {
    const { act, view, said } = leadership(['Ada', 'Bo', 'Cy', 'Di', 'Ed']);
    act('Ada', { do: 'propose_leader', agent: 'Ada', powers: ['reading'] });
    act('Bo', { do: 'vote', vote: 'yes' });
    expect(act('Cy', { do: 'vote', vote: 'yes' })).toMatchObject({ ok: true, vote: 'passed' });
    expect(act('Di', { do: 'vote', vote: 'no' })).toMatchObject({ ok: true, vote: 'passed', late: true, note: expect.stringMatching(/^This vote had already passed: should Ada lead the team, .*Your no is on record and does not change the outcome\. It now stands at 3 for, 1 against\.$/) });
    expect(act('Di', { do: 'vote', vote: 'yes' })).toMatchObject({ ok: false, error: expect.stringMatching(/you voted no/) });
    expect(view()).toMatchObject({ vote: null, decided: { outcome: 'passed', yes: ['Ada', 'Bo', 'Cy'], no: ['Di'], after: ['Di'] } });
    expect(view().leaders).toHaveLength(1);
    expect(act('Ed').now).toContainEqual(expect.stringMatching(/The last vote passed: .*No: Di\. Voted after it was decided: Di\./));
    expect(said).toHaveLength(2);
  });

  it('are refused when there never was one', () => {
    expect(leadership(['Ada', 'Bo']).act('Ada', { do: 'vote', vote: 'yes' })).toMatchObject({ ok: false, error: 'No vote is open.' });
  });
});

describe('a handoff', () => {
  it('that was objected to can be replaced by anyone, before every review is in', async () => {
    const calls: Record<string, number> = {};
    const id = await team(['Ada', 'Bo', 'Cy'], (request) => {
      const name = agentName(request);
      const n = calls[name] = (calls[name] ?? 0) + 1;
      const asked = /HANDOFF REVIEW: (Ada|Bo) proposed handoff #(\d)/.exec(String(request.messages.at(-1)!.content))?.[2];
      if (asked === '2') return does(finish('approve_handoff'));
      if (name === 'Ada') return n === 1 ? does(write('app.js', '1\n'), finish('propose_handoff', { handoff: 'First.' })) : does(finish('wait'));
      // Cy is still reading the first one when Bo has objected and written a better one.
      if (name === 'Cy') return asked === '1' ? { delayMs: 1200, ...does(call('list_files')) } : does(finish('wait'));
      if (asked === '1') return does(finish('object_to_handoff', { issue: 'It says nothing.' }));
      return calls.objected || !sentTo(h!, 'Bo').some((one) => /HANDOFF REVIEW/.test(textOf(one))) ? does(finish('wait')) : (calls.objected = 1, does(finish('propose_handoff', { handoff: 'Second, by Bo.' })));
    });
    // Bo's turn ended with the objection, so something has to bring Bo back.
    await h!.waitFor(async () => /Bo objected to handoff #1/.test(board(await h!.api('GET', `/runs/${id}`))), 'the objection');
    await h!.api('POST', `/runs/${id}/posts`, { body: 'Bo, please write it yourself.', mentions: ['Bo'] });
    const state = await runEnded(h!, id);
    expect(state.run.outcome).toBe('handoff');
    expect(state.handoffs.find((one: any) => one.body === 'Second, by Bo.')).toMatchObject({ status: 'accepted' });
    expect(await errors(id, 'Bo')).toEqual([]);
    expect(board(state)).toMatch(/Bo objected to handoff #1: It says nothing\.\n\nAnyone on the team can propose a corrected handoff now; the first one replaces this one\. Still reviewing: Cy\./);
  });

  /** Ada proposes, Bo approves at once, and then Cy changes something before approving. */
  const changed = async (cy: ReturnType<typeof call>, handoff = 'It is done: app.js.') => {
    const again: string[] = [];
    let changedIt = false;
    const id = await team(['Ada', 'Bo', 'Cy'], (request) => {
      const name = agentName(request);
      const text = textOf(request);
      const last = String(request.messages.at(-1)!.content);
      if (name === 'Ada') return sentTo(h!, 'Ada').length > 1 ? does(finish('wait')) : does(write('app.js', 'one\n'), write('other.js', 'x\n'), finish('propose_handoff', { handoff }));
      if (!/HANDOFF REVIEW/.test(text)) return { delayMs: 60, ...does(finish('wait')) };
      if (name === 'Bo') { if (/after you approved/.test(last)) again.push(last); return does(finish('approve_handoff')); }
      if (changedIt) return does(finish('approve_handoff'));
      changedIt = true;
      return { delayMs: 500, ...does(cy, finish('approve_handoff')) };
    });
    const state = await runEnded(h!, id);
    expect(state.run.outcome).toBe('handoff');
    return { state, again, id };
  };

  it('keeps its approvals when notes or a new file that nothing mentions come in', async () => {
    for (const file of ['status.md', 'scratch/probe.js']) {
      const { state, again } = await changed(write(file, 'Nothing to do with it.\n'));
      expect(again, file).toEqual([]);
      expect(state.handoffs[0].reviews.map((one: any) => one.name), file).toEqual(['Bo', 'Cy']);
      expect(board(state)).not.toMatch(/Asked about the change/);
      expect(h!.app.db.all<{ summary: string }>('SELECT summary FROM activity').map((row) => row.summary).join('\n')).toMatch(/Nothing in the handoff or the other files mentions it, so the approval of Bo still counts\./);
      await h!.close();
      h = undefined;
    }
  });

  it('asks about the change alone when a file that belongs to it changes', async () => {
    const { state, again } = await changed(write('status.md', 'Now it matters.\n'), 'It is done: app.js. What is left is in status.md.');
    expect(again).toHaveLength(1);
    const review = again[0]!;
    expect(review).toContain('Everything else is as it was when you approved it: only the change is left to look at.');
    const list = review.slice(review.indexOf('Changed since you approved it:'));
    expect(list).toMatch(/- status\.md: created by Cy/);
    // The rest of the run's files are not listed again.
    expect(list).not.toMatch(/app\.js|other\.js/);
    expect(board(state)).toMatch(/Cy changed status\.md while handoff #1 was under review\. Asked about the change: Bo\./);
  });
});

describe('anonymous entries', () => {
  function make(...agents: string[]) {
    const db = new Db(':memory:');
    const told: string[] = [];
    const space = new Space(db, new EventHub(), 'run', agents, { log: () => undefined, tell: (to, message) => { told.push(`${to}: ${message}`); }, present: () => agents, postExists: () => false });
    return { told, view: () => spaceOf(db, 'run'), act: (agent: string, ...steps: Array<Record<string, unknown>>): any => space.call(agent, { steps }), open: (agent: string, what?: string): any => space.call(agent, what ? { open: what } : {}), news: (agent: string) => space.news(agent) };
  }
  const agents = ['Ada', 'Bo', 'Cy', 'Di'];
  const box = { do: 'make', object: 'box', anonymous: true, fields: [{ name: 'pick', type: 'text' }] };
  const add = (value: string) => ({ do: 'add', object: 'box', values: [{ field: 'pick', value }] });

  it('never tell agents who added which, before or after they open, and tell the user', () => {
    const { act, open, view, told, news } = make(...agents);
    act('Ada', box, { do: 'watch', object: 'box', name: 'w', if: [{ field: 'pick', is: 'contains', value: 'of' }], wake: ['Ada'] }, { do: 'watch', object: 'box', name: 'any', wake: ['Ada'] });
    for (const name of agents.slice(0, 3)) expect(act(name, add(`of-${name}`)).ok).toBe(true);
    // Sealed: one's own, and how many others there are, with no number or name to tie to what is read later.
    const sealed = open('Bo', 'box');
    expect(sealed).toMatchObject({ anonymous: true, sealed: expect.stringMatching(/Still to add one: Di/) });
    expect(sealed.entries.filter((entry: any) => entry.sealed)).toEqual([{ sealed: true }, { sealed: true }]);
    expect(sealed.entries.find((entry: any) => entry.values)).toMatchObject({ by: 'Bo', values: { pick: 'of-Bo' } });
    act('Di', add('of-Di'));

    const opened = open('Ada', 'box');
    expect(opened.entries.map((entry: any) => entry.values.pick).sort()).toEqual(['of-Ada', 'of-Bo', 'of-Cy', 'of-Di']);
    for (const entry of opened.entries) {
      expect(Object.keys(entry).sort()).toEqual(['entry', 'values']);
      // The numbers they were added under are gone.
      expect(Number(entry.entry.slice(1))).toBeGreaterThan(4);
      expect(open('Ada', entry.entry)).toEqual({ ok: true, object: 'box', ...entry });
    }
    expect(open('Ada', 'E1').ok).toBe(false);
    const heard = told.filter((line) => line.startsWith('Ada'));
    expect(heard.some((line) => /now fits/.test(line))).toBe(true);
    expect(heard.join('\n')).not.toMatch(/, by /);
    expect(news('Ada').join('\n')).not.toMatch(/of-/);

    const [object] = view().objects;
    expect(object).toMatchObject({ seal: 'opened', anonymous: true });
    for (const entry of object!.entries) expect(entry.values.pick).toBe(`of-${entry.by}`);
    expect(spaceMarkdown(view())).toContain('Anonymous: agents were not told who added which entry.');
  });

  it('come in a random order', () => {
    const orders = new Set<string>();
    for (let round = 0; round < 40; round += 1) {
      const { act, open } = make(...agents);
      act('Ada', box);
      for (const name of agents) act(name, add(name));
      orders.add(open('Ada', 'box').entries.map((entry: any) => entry.values.pick).join());
    }
    expect(orders.size).toBeGreaterThan(5);
  });

  it('are one for each agent, cannot be asked about by author, and stay as they are once open', () => {
    const { act, open } = make('Ada', 'Bo');
    act('Ada', box, add('a'));
    expect(act('Ada', add('again'))).toMatchObject({ ok: false, error: expect.stringMatching(/takes one entry from each agent\. Yours is E1; you can change it until it opens/) });
    expect(act('Ada', { do: 'change', entry: 'E1', values: [{ field: 'pick', value: 'b' }] }).ok).toBe(true);
    for (const step of [
      { do: 'view', object: 'box', name: 'v', count_by: 'by' }, { do: 'view', object: 'box', name: 'v', sort_by: 'changed_by' }, { do: 'view', object: 'box', name: 'v', if: [{ field: 'by', value: 'Ada' }] },
      { do: 'watch', object: 'box', name: 'w', wake: ['$by'] }, { do: 'timer', object: 'box', name: 't', after_turns: 1, if: [{ field: 'by', value: 'Ada' }], wake: ['Ada'] },
    ]) expect(act('Bo', step), JSON.stringify(step)).toMatchObject({ ok: false, error: expect.stringMatching(/"box" is anonymous, so "(by|changed_by)" cannot be used with it/) });
    expect(act('Bo', { do: 'view', object: 'box', name: 'tally', count_by: 'pick' }).ok).toBe(true);
    act('Bo', add('b'));
    expect(open('Bo', 'tally').counts).toEqual([{ value: 'b', count: 2 }]);
    const [first] = open('Ada', 'box').entries;
    expect(act('Ada', { do: 'change', entry: first.entry, values: [{ field: 'pick', value: 'c' }] })).toMatchObject({ ok: false, error: expect.stringMatching(/can no longer be changed/) });
    expect(act('Ada', { do: 'remove', object: 'box', if: [{ field: 'pick', value: 'b' }] }).ok).toBe(false);
    expect(act('Ada', add('late')).ok).toBe(false);
    // An object that agents could already see into cannot become anonymous.
    act('Ada', { do: 'make', object: 'plain', fields: [{ name: 'a', type: 'text' }] });
    expect(act('Ada', { do: 'make', object: 'plain', anonymous: true, fields: [{ name: 'b', type: 'text' }] }).ok).toBe(false);
  });
});

