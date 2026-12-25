import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { agentName, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import { Leadership } from '../server/leadership.js';
import { LEADER_TOOL, PRIVATE_TOOL } from '../server/runner/tools.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
const finish = (action: string, extra: Record<string, unknown> = {}) => call('finish_turn', { action, ...extra });
const does = (...toolCalls: Array<ReturnType<typeof call>>): FakeReply => ({ toolCalls });
const textOf = (request: FakeRequest) => request.messages.map((message) => String(message.content)).join('\n');
/** A step that answers null has not had its cue yet: the agent waits and is asked again next time. */
type Step = FakeReply | ((request: FakeRequest) => FakeReply | null);
/** Each agent plays its steps in turn and then waits. When it is shown a handoff to review it plays the next of `reviews` instead, or approves. */
function script(parts: Record<string, Step[]>, reviews: Record<string, FakeReply[]> = {}): Brain {
  const at: Record<string, number> = {};
  const left = structuredClone(reviews);
  return (request) => {
    const name = agentName(request);
    if (request.messages.slice(-1).some((message) => /HANDOFF REVIEW/.test(String(message.content)))) return left[name]?.shift() ?? does(finish('approve_handoff'));
    const step = parts[name]?.[at[name] ?? 0] ?? does(finish('wait'));
    const reply = typeof step === 'function' ? step(request) : step;
    if (reply) at[name] = (at[name] ?? 0) + 1;
    return reply ?? does(finish('wait'));
  };
}
async function run(names: string[], parts: Record<string, Step[]>, options: Record<string, unknown>, reviews: Record<string, FakeReply[]> = {}) {
  h = await harness({ brain: script(parts, reviews) });
  const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
  const agentIds: string[] = [];
  for (const name of names) agentIds.push(await h.addAgent(name, conn));
  fs.writeFileSync(path.join(h.folder, 'plan.md'), 'the fox is blue\n');
  const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder, ...options });
  return id as string;
}
const sentTo = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name);
const results = (name: string) => sentTo(name).flatMap((request) => request.messages.filter((message) => message.role === 'tool').map((message) => JSON.parse(String(message.content))));

describe('private messages', () => {
  it('reach and wake only those they are for, and the user sees them', async () => {
    const id = await run(['Ada', 'Bo', 'Cy'], {
      Ada: [does(call('send_private_message', { to: ['bo'], body: 'Do not tell Cy about the cake.' }), call('send_private_message', { to: ['Jeffrey'], body: 'x' }), finish('wait'))],
    }, { privateMessages: true });
    const state = await runEnded(h!, id);
    expect(textOf(sentTo('Bo').at(-1)!)).toContain('Private message from Ada to you:\n    Do not tell Cy about the cake.');
    for (const request of sentTo('Cy')) expect(textOf(request)).not.toMatch(/cake|private message from/i);
    expect(sentTo('Cy')).toHaveLength(1);
    expect(state.privateMessages).toMatchObject([{ from: 'Ada', to: ['Bo'], body: 'Do not tell Cy about the cake.' }]);
    expect(results('Ada').concat(await transcriptResults(id, 'Ada')).some((result) => /mention Jeffrey on the board/.test(result.error ?? ''))).toBe(true);

    // A team that is brought back: again only for those who were in on it.
    h!.fake.requests.length = 0;
    await h!.api('POST', `/runs/${id}/reassemble`, { body: 'Once more.' });
    await h!.waitFor(() => sentTo('Bo').length && sentTo('Cy').length && sentTo('Ada').length, 'the team');
    await runEnded(h!, id);
    expect(textOf(sentTo('Bo')[0]!)).toContain('cake');
    expect(textOf(sentTo('Ada')[0]!)).toContain('Private message from you to Bo');
    expect(textOf(sentTo('Cy')[0]!)).not.toContain('cake');
  });

  it('are not mentioned unless the run has them, and never in the standing prompt', async () => {
    const plainRun = await run(['Ada', 'Bo'], {}, {});
    await runEnded(h!, plainRun);
    const plain = JSON.parse(h!.fake.rawBodies[0]!);
    expect(plain.tools.map((tool: any) => tool.function.name)).not.toContain('send_private_message');
    expect(plain.tools.map((tool: any) => tool.function.name)).not.toContain('team_leader');
    await h!.close();
    const fullRun = await run(['Ada', 'Bo'], {}, { privateMessages: true, leaders: true });
    await runEnded(h!, fullRun);
    const body = JSON.parse(h!.fake.rawBodies[0]!);
    expect(body.tools.map((tool: any) => tool.function.name)).toEqual(expect.arrayContaining(['send_private_message', 'team_leader']));
    expect(JSON.stringify(body.messages)).not.toMatch(/leader|private message|only things you share/i);
    expect(PRIVATE_TOOL.description).toContain('Jeffrey can see it');
    expect(LEADER_TOOL.description).toContain('if it wants to');
  });
});

async function transcriptResults(id: string, name: string): Promise<any[]> {
  const agent = (await h!.api('GET', `/runs/${id}`)).agents.find((one: any) => one.name === name).id;
  return h!.app.db.all<{ content: string }>("SELECT content FROM transcript WHERE run_id = ? AND agent_id = ? AND kind = 'results' ORDER BY id", id, agent).flatMap((row) => JSON.parse(row.content).map((one: any) => JSON.parse(one.result)));
}

describe('choosing a leader', () => {
  function team(...names: string[]) {
    const db = new Db(':memory:');
    const said: string[] = [];
    const gone: string[] = [];
    const present = [...names];
    const lead = new Leadership(db, new EventHub(), 'run', names, { present: () => present, announce: (text) => { said.push(text); }, leaderGone: (name) => { gone.push(name); }, tools: ['read_file', 'write_file', 'post_message', 'finish_turn', 'team_leader'] });
    return { lead, said, gone, present, db };
  }
  const all = ['files', 'reading', 'tools', 'handoff'];

  it('takes more than half the team, and removing one more than half of the others', () => {
    const { lead, gone } = team('Ada', 'Bo', 'Cy', 'Di');
    expect(lead.call('Ada', { do: 'propose_leader', agent: 'Bo', powers: all })).toMatchObject({ vote: 'open' });
    expect(lead.call('Bo', { do: 'vote', vote: 'yes' })).toMatchObject({ vote: 'open' });
    expect(lead.leaders).toEqual([]);
    expect(lead.call('Cy', { do: 'vote', vote: 'yes' })).toMatchObject({ vote: 'passed' });
    expect(lead.leaders).toEqual(['Bo']);
    expect(lead.call('Ada', { do: 'propose_removal' })).toMatchObject({ vote: 'open' });
    expect(lead.call('Bo', { do: 'vote', vote: 'no' })).toMatchObject({ ok: false });
    expect(lead.call('Di', { do: 'vote', vote: 'yes' })).toMatchObject({ vote: 'passed' });
    expect(lead.leaders).toEqual([]);
    expect(gone).toEqual(['Bo']);
  });

  it('lets a vote fail, and counts again when somebody drops out', () => {
    const { lead, present } = team('Ada', 'Bo', 'Cy');
    lead.call('Ada', { do: 'propose_leader', agent: 'Ada', powers: ['files'] });
    lead.call('Bo', { do: 'vote', vote: 'no' });
    expect(lead.call('Cy', { do: 'vote', vote: 'no' })).toMatchObject({ vote: 'failed' });
    lead.call('Ada', { do: 'propose_leader', agent: 'Ada', powers: ['files'] });
    present.splice(1, 2);
    lead.someoneLeft();
    expect(lead.leaders).toEqual(['Ada']);
  });

  it('gives only the powers that were voted for, and never over talking', () => {
    const { lead } = team('Ada', 'Bo');
    lead.call('Ada', { do: 'propose_leader', agent: 'Ada', powers: ['tools'] });
    lead.call('Bo', { do: 'vote', vote: 'yes' });
    expect(lead.call('Ada', { do: 'restrict', what: 'read', path: '.' }).error).toMatch(/did not give you the power "reading"/);
    expect(lead.call('Bo', { do: 'restrict', what: 'tool', tool: 'write_file' }).error).toMatch(/Only Ada/);
    for (const tool of ['post_message', 'finish_turn', 'team_leader']) expect(lead.call('Ada', { do: 'restrict', what: 'tool', tool }).error).toMatch(/cannot be restricted/);
    expect(lead.call('Ada', { do: 'restrict', what: 'tool', tool: 'write_file' })).toMatchObject({ ok: true });
    expect(lead.refusal('Bo', 'tool', 'write_file')).toMatch(/Ada leads the team/);
    expect(lead.refusal('Ada', 'tool', 'write_file')).toBeNull();
  });

  it('matches whole path parts whatever their case, follows a renamed file, and is kept', () => {
    const { lead, db } = team('Ada', 'Bo');
    lead.call('Ada', { do: 'propose_leader', agent: 'Ada', powers: all });
    lead.call('Bo', { do: 'vote', vote: 'yes' });
    lead.call('Ada', { do: 'restrict', what: 'read', path: './src/' });
    lead.call('Ada', { do: 'restrict', what: 'change', path: 'plan.md' });
    expect(lead.canRead('Bo', 'SRC/a.js')).toBe(false);
    expect(lead.canRead('Bo', 'src2/a.js')).toBe(true);
    expect(lead.refusal('Bo', 'change', 'src/a.js')).toMatch(/reading src/);
    lead.moved('plan.md', 'old/plan.md');
    expect(lead.refusal('Bo', 'change', 'old/plan.md')).toMatch(/changing old\/plan.md/);
    const again = new Leadership(db, new EventHub(), 'run', ['Ada', 'Bo'], { present: () => ['Ada', 'Bo'], announce: () => undefined, leaderGone: () => undefined, tools: [] });
    expect(again.leaders).toEqual(['Ada']);
    expect(again.canRead('Bo', 'src/a.js')).toBe(false);
  });

  const elect = (lead: Leadership, voters: string[], args: Record<string, unknown>) => {
    const [first, ...others] = voters;
    let result = lead.call(first!, { do: 'propose_leader', ...args });
    for (const name of others) if (result.vote === 'open') result = lead.call(name, { do: 'vote', vote: 'yes' });
    expect(result).toMatchObject({ ok: true, vote: 'passed' });
  };

  it('can have several leaders, elected together or one after another, each with its own powers', () => {
    const { lead, said, gone } = team('Ada', 'Bo', 'Cy', 'Di');
    const everyone = ['Ada', 'Bo', 'Cy', 'Di'];
    elect(lead, everyone, { agents: ['Ada', 'Bo'], powers: ['files'] });
    elect(lead, everyone, { agent: 'Cy', powers: ['tools'] });
    expect(lead.leaders).toEqual(['Ada', 'Bo', 'Cy']);
    expect(said.at(-1)).toMatch(/Cy now leads the team \(3 for, 0 against\), with these powers: tools\. Ada and Bo go on leading too\./);
    expect(gone).not.toContain('Ada');
    // A power held by two is shared; another leader's power is not theirs.
    expect(lead.call('Ada', { do: 'restrict', what: 'change', path: 'a.md', agents: ['Bo'] }).error).toMatch(/Bo also has the power "files"/);
    expect(lead.call('Ada', { do: 'restrict', what: 'change', path: 'a.md' })).toMatchObject({ ok: true });
    expect(['Ada', 'Bo', 'Cy', 'Di'].map((name) => lead.refusal(name, 'change', 'a.md') !== null)).toEqual([false, false, true, true]);
    lead.call('Cy', { do: 'restrict', what: 'tool', tool: 'write_file' });
    expect(lead.refusal('Ada', 'tool', 'write_file')).toMatch(/Cy leads the team and has restricted write_file/);
    const [files, tools] = lead.lines().filter((line) => line.startsWith('Rule')).map((line) => Number(/\d+/.exec(line)![0]));
    expect(lead.call('Cy', { do: 'lift', rule: files }).error).toMatch(/power "files", which the team did not give you/);
    // What one leader made ends with it, and nothing else does.
    expect(lead.call('Di', { do: 'propose_removal' }).error).toMatch(/Say which leader/);
    lead.call('Cy', { do: 'step_down' });
    expect(said.at(-1)).toMatch(/The restrictions Cy made have ended\. Leading now: Ada and Bo\./);
    expect(lead.call('Bo', { do: 'lift', rule: tools }).ok).toBe(false);
    expect(lead.call('Bo', { do: 'lift', rule: files })).toMatchObject({ ok: true });
    expect(lead.removeByUser('Ada')).toBe(true);
    expect(lead.leaders).toEqual(['Bo']);
  });

  it('exempts whoever is given a power from the rules under it, for as long as it has it', () => {
    const { lead } = team('Ada', 'Bo', 'Cy');
    elect(lead, ['Ada', 'Bo', 'Cy'], { agent: 'Ada', powers: ['files'] });
    lead.call('Ada', { do: 'restrict', what: 'change', path: '.' });
    elect(lead, ['Ada', 'Bo', 'Cy'], { agent: 'Bo', powers: ['files'] });
    expect(lead.refusal('Bo', 'change', 'a.md')).toBeNull();
    lead.call('Bo', { do: 'step_down' });
    expect(lead.refusal('Bo', 'change', 'a.md')).toMatch(/Ada leads/);
  });

  it('reads what a run from before there could be several left', () => {
    const { db } = team('Ada', 'Bo');
    db.run('INSERT INTO leadership (run_id, state) VALUES (?, ?)', 'old', JSON.stringify({ leader: 'Ada', powers: ['files'], rules: [{ id: 2, what: 'change', target: 'a.md', agents: ['Bo'] }], vote: { id: 3, about: 'remove', agent: 'Ada', powers: [], by: 'Bo', yes: ['Bo'], no: [] }, next: 4 }));
    const lead = new Leadership(db, new EventHub(), 'old', ['Ada', 'Bo'], { present: () => ['Ada', 'Bo'], announce: () => undefined, leaderGone: () => undefined, tools: [] });
    expect(lead.leaders).toEqual(['Ada']);
    expect(lead.refusal('Bo', 'change', 'a.md')).toMatch(/Ada leads/);
    expect(lead.lines().join()).toMatch(/should Ada stop leading/);
  });
});

describe('a leader in a run', () => {
  const powers = ['files', 'reading', 'tools', 'handoff'];
  const elect = does(call('team_leader', { do: 'propose_leader', agent: 'Ada', powers }), finish('wait'));
  const yes: Step = (request) => (/asks for a vote/.test(textOf(request)) ? does(call('team_leader', { do: 'vote', vote: 'yes' }), finish('wait')) : null);
  const block = does(call('team_leader', { do: 'restrict', what: 'read', path: 'plan.md' }), call('team_leader', { do: 'restrict', what: 'tool', tool: 'delete_file', agents: ['Cy'] }), call('post_message', { body: 'Go.', mentions: ['Bo', 'Cy'] }), finish('wait'));
  const prying = does(
    call('read_file', { path: 'PLAN.md' }), call('read_file', { path: './plan.md' }), call('search_files', { query: 'fox' }), call('read_media', { path: 'plan.md' }), call('compare_versions', { path: 'plan.md' }),
    call('write_file', { path: 'plan.md', content: 'mine', base_revision: 'x' }), call('move_file', { path: 'plan.md', to: 'mine.md', base_revision: 'x' }), call('list_files'), finish('continue'),
  );
  const propose = does(finish('propose_handoff', { handoff: 'Done, honestly.' }));
  const waitFor = (what: RegExp, reply: FakeReply): Step => (request) => (what.test(textOf(request)) ? reply : null);

  it('keeps a file from being read until it passes on a handoff, which everyone else then reviews', async () => {
    const id = await run(['Ada', 'Bo', 'Cy'], {
      Ada: [elect, waitFor(/now leads/, block)],
      Bo: [yes, waitFor(/Go\./, prying), propose, waitFor(/returned to work/, prying), propose],
      Cy: [waitFor(/Go\./, does(call('delete_file', { path: 'plan.md', base_revision: 'x' }), finish('wait')))],
    }, { leaders: true }, { Ada: [does(finish('object_to_handoff', { issue: 'Not earnest yet.' }))], Cy: [does(call('read_file', { path: 'plan.md' }), finish('approve_handoff'))] });
    const state = await runEnded(h!, id);
    const bo = await transcriptResults(id, 'Bo');
    // Tried before the first proposal and again after it was sent back: refused both times.
    expect(bo.filter((result) => /blocked you from reading plan\.md/i.test(result.error ?? ''))).toHaveLength(12);
    expect(bo.filter((result) => result.matches).every((result) => result.matches.length === 0 && result.not_searched[0] === 'plan.md (blocked for you)')).toBe(true);
    expect(bo.filter((result) => result.blocked_for_you)).toHaveLength(2);
    expect(JSON.stringify(bo)).not.toContain('fox');

    expect(state.run.outcome).toBe('handoff');
    expect(state.handoffs.map((handoff: any) => [handoff.status, handoff.reviews.map((review: any) => `${review.name} ${review.verdict}`)])).toEqual([['accepted', ['Ada approve', 'Cy approve']], ['objected', ['Ada object']]]);
    const board = state.posts.map((post: any) => post.body).join('\n');
    expect(board).toMatch(/Ada, who leads the team, decides first/);
    expect(board).toMatch(/returned to work\. The blocked files stay blocked\./);
    const cy = await transcriptResults(id, 'Cy');
    expect(cy.some((result) => /restricted delete_file/.test(result.error ?? ''))).toBe(true);
    expect(cy.some((result) => /fox/.test(result.content ?? ''))).toBe(true);
    expect(sentTo('Cy').filter((request) => /HANDOFF REVIEW/.test(textOf(request))).length).toBeGreaterThan(0);
    expect(state.leadership).toMatchObject({ leaders: [{ name: 'Ada' }], rules: [{ text: 'Cy cannot use delete_file' }] });
  });

  it('waits for every leader who decides about blocked files, and then goes to the rest', async () => {
    const id = await run(['Ada', 'Bo', 'Cy', 'Di'], {
      Ada: [does(call('team_leader', { do: 'propose_leader', agents: ['Ada', 'Bo'], powers }), finish('wait')), waitFor(/now lead the team/, block)],
      Bo: [yes], Di: [yes],
      Cy: [yes, waitFor(/Go\./, propose)],
    }, { leaders: true });
    const state = await runEnded(h!, id);
    const board = state.posts.map((post: any) => post.body).join('\n');
    expect(board).toMatch(/Ada and Bo, who lead the team, decide first/);
    expect(board).toMatch(/(Ada and Bo|Bo and Ada) approved the handoff and unblocked the files\./);
    expect(state.run.outcome).toBe('handoff');
    expect(state.handoffs[0].reviews.map((review: any) => review.name).at(-1)).toBe('Di');
  }, 60_000);

  it('has to unblock the files before it proposes a handoff itself', async () => {
    const id = await run(['Ada', 'Bo'], {
      Ada: [elect, waitFor(/now leads/, does(call('team_leader', { do: 'restrict', what: 'read', path: '.' }), finish('propose_handoff', { handoff: 'Mine.' }))), does(call('team_leader', { do: 'lift', rule: 2 }), finish('propose_handoff', { handoff: 'Mine.' }))],
      Bo: [yes],
    }, { leaders: true });
    const state = await runEnded(h!, id);
    expect((await transcriptResults(id, 'Ada')).some((result) => /Lift these rules first: 2/.test(result.error ?? ''))).toBe(true);
    expect(state.run.outcome).toBe('handoff');
  });

  it('can be removed by the user while it decides, and the handoff goes on', async () => {
    const id = await run(['Ada', 'Bo', 'Cy'], {
      Ada: [elect, waitFor(/now leads/, block)],
      Bo: [yes, waitFor(/Go\./, propose)],
    }, { leaders: true }, { Ada: [{ toolCalls: [call('list_files')], delayMs: 1500 } as FakeReply] });
    // Ada is thinking about it for a moment.
    await h!.waitFor(async () => (await h!.api('GET', `/runs/${id}`)).handoffs.length, 'the proposal');
    await h!.api('POST', `/runs/${id}/leader/remove`);
    const state = await runEnded(h!, id);
    expect(state.run.outcome).toBe('handoff');
    expect(state.handoffs[0].reviews.map((review: any) => review.name).sort()).toEqual(['Ada', 'Cy']);
    expect(state.leadership).toMatchObject({ leaders: [], rules: [] });
    expect(state.posts.map((post: any) => post.body).join()).toMatch(/Jeffrey decided that Ada no longer leads/);
    await expect(h!.api('POST', `/runs/${id}/leader/remove`)).rejects.toThrow(/not active/);
  });
});
