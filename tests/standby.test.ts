import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { FakeReply } from '../server/fake-provider.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { call, does, finish, resultsOf, script, sentTo, textOf, when, type Step } from './script.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; });

async function run(team: string[], standby: string[], parts: Record<string, Step[]>, options: Record<string, unknown> = {}, reviews: Record<string, FakeReply[]> = {}) {
  h = await harness({ brain: script(parts, reviews) });
  const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
  const ids: Record<string, string> = {};
  for (const name of [...team, ...standby]) ids[name] = await h.addAgent(name, conn);
  for (const file of ['plan.md', 'secret.md', 'docs/guides/a.md', 'docs/legal/l.md', 'src/s.js']) {
    fs.mkdirSync(path.dirname(path.join(h.folder, file)), { recursive: true });
    fs.writeFileSync(path.join(h.folder, file), `${file}\n`);
  }
  const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: team.map((name) => ids[name]), standbyIds: standby.map((name) => ids[name]), folder: h.folder, ...options });
  return { id: id as string, ids, conn };
}
const write = (file: string) => call('write_file', { path: file, content: 'x' });
const errors = async (id: string, name: string) => (await resultsOf(h!, id, name))
  // Ending a turn is left out, also when the turn was kept open because something in it was refused.
  .filter((result) => JSON.stringify(result) !== '{"ok":true}' && !/^Your turn has not ended/.test(String(result.error))).map((result) => (result.ok === false ? String(result.error) : 'ok'));
const board = (state: any) => state.posts.map((post: any) => post.body).join('\n');

describe('a standby agent that nobody activates', () => {
  it('makes no calls and changes no vote, review, shared workspace or ending', async () => {
    const add = { do: 'add', object: 's', values: [{ field: 'word', value: 'mine' }] };
    const { id, ids } = await run(['Ada', 'Bo', 'Cy'], ['Ed', 'Flo'], {
      Ada: [does(
        call('team_leader', { do: 'propose_leader', agent: 'Ada', powers: ['files'] }),
        call('shared_workspace', { steps: [{ do: 'make', object: 's', sealed: true, fields: [{ name: 'word', type: 'text' }] }, add] }),
        call('shared_workspace', { steps: [{ do: 'watch', object: 's', name: 'w', wake: ['Ed'] }] }),
        call('post_message', { body: 'Hello Ed.', mentions: ['Ed'] }),
        call('post_message', { body: 'Add yours.', mentions: ['Bo', 'Cy'] }),
        finish('wait'),
      )],
      Bo: [when(/Add yours/, does(call('team_leader', { do: 'vote', vote: 'yes' }), call('shared_workspace', { steps: [add] }), finish('wait')))],
      Cy: [when(/Add yours/, does(call('shared_workspace', { steps: [add] }), finish('propose_handoff', { handoff: 'Done.' })))],
    }, { leaders: true, sharedSpace: true });
    const state = await runEnded(h!, id);

    // Three vote, so two are enough. With the two on standby it would have taken three.
    expect(board(state)).toMatch(/Ada now leads the team \(2 for, 0 against\)/);
    // Only the team reviews, and the run ends as if nobody stood by.
    expect(state.run.outcome).toBe('handoff');
    expect(state.handoffs[0].reviews.map((review: any) => `${review.name} ${review.verdict}`).sort()).toEqual(['Ada approve', 'Bo approve']);
    // Sealed entries opened without waiting for them, and nothing in the workspace can name them.
    expect(JSON.stringify(state.space)).toContain('"seal":"opened"');
    const ada = await errors(id, 'Ada');
    expect(ada.filter((error) => /Ed/.test(error))).toHaveLength(2);
    expect(ada.find((error) => /Nobody on this run is called "Ed"/.test(error))).toBeTruthy();

    for (const name of ['Ed', 'Flo']) expect(sentTo(h!, name)).toHaveLength(0);
    expect(h!.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM requests WHERE agent_id IN (?, ?)', ids.Ed!, ids.Flo!)!.n).toBe(0);
    expect(state.agents.filter((agent: any) => agent.standby)).toMatchObject([{ name: 'Ed', activatedBy: null, calls: 0, state: 'standby' }, { name: 'Flo', activatedBy: null, calls: 0 }]);
    // Having stood by is no run of theirs, and does not lock them.
    expect((await h!.api<any[]>('GET', '/agents')).filter((agent) => agent.name === 'Ed')).toMatchObject([{ runs: 0, locked: false }]);
    // The list of runs shows who took part.
    expect((await h!.api('GET', '/runs')).runs[0].agents.map((agent: any) => agent.name)).toEqual(['Ada', 'Bo', 'Cy']);
  });

  it('is not offered where it could not work, and is told apart from the team', async () => {
    h = await harness({ brain: script({}) });
    const conn = await h.addConnection('Fake');
    const [ada, ed] = [await h.addAgent('Ada', conn), await h.addAgent('Ed', conn)];
    const start = (body: Record<string, unknown>) => h!.api('POST', '/runs', { directive: 'x', folder: h!.folder, agentIds: [ada], ...body });
    await expect(start({ standbyIds: [ada] })).rejects.toThrow(/either on the team or on standby/);
    // On a run that may only use what is free, an agent without free usage cannot stand by.
    await h.api('POST', `/connections/${conn}/allowances`, { name: 'Free', models: ['fake-team'], period: 'day', requests: 50 });
    await h.api('PUT', `/connections/${conn}/models`, { model: 'paid', inputRate: 1, outputRate: 1 });
    const paid = (await h.api('POST', '/agents', { name: 'Pat', connectionId: conn, model: 'paid' })).id;
    await expect(start({ standbyIds: [paid], spending: 'free_only' })).rejects.toThrow(/Pat cannot stand by: .*no free usage/);
    // Without standby agents there is no tool for them.
    await runEnded(h, (await start({})).id);
    expect(JSON.parse(h.fake.rawBodies[0]!).tools.map((tool: any) => tool.function.name)).not.toContain('activate');
    await runEnded(h, (await start({ standbyIds: [ed] })).id);
    const tool = JSON.parse(h.fake.rawBodies.at(-1)!).tools.find((one: any) => one.function.name === 'activate');
    // It says what activating does, and not when to do it.
    expect(tool.function.description).not.toMatch(/should|when you|if you need|help/i);
    expect(JSON.stringify(JSON.parse(h.fake.rawBodies.at(-1)!).messages)).not.toMatch(/standby|Ed\b/);
  });
});

describe('an activated agent', () => {
  it('can have the same access or less, never more, whatever the order of activating, lifting and making exceptions', async () => {
    const { id } = await run(['Lea', 'Ada'], ['Ed', 'Flo'], {
      Lea: [
        does(call('team_leader', { do: 'propose_leader', agent: 'Lea', powers: ['files', 'reading', 'standby'] }), finish('wait')),
        when(/now leads/, does(
          call('team_leader', { do: 'restrict', what: 'change', path: 'docs/legal', agents: ['Ada'] }),
          // A rule can name an agent before it is activated.
          call('team_leader', { do: 'restrict', what: 'read', path: 'secret.md', agents: ['Ed'] }),
          call('post_message', { body: 'Go.', mentions: ['Ada'] }), finish('wait'),
        )),
        when(/Flo is done/, does(
          call('team_leader', { do: 'lift', rule: 2 }),
          call('team_leader', { do: 'except', agent: 'Ed', what: 'change', path: 'src' }),
          call('post_message', { body: 'Lifted.', mentions: ['Ed', 'Flo'] }), finish('wait'),
        )),
      ],
      Ada: [
        when(/asks for a vote/, does(call('team_leader', { do: 'vote', vote: 'yes' }), finish('wait'))),
        when(/Go\./, does(
          call('activate'),
          // An impossible task is refused before anything is spent.
          call('activate', { agent: 'Flo', task: 'Read the law.', files: ['docs/legal/l.md'], read_only: ['src'] }),
          call('activate', { agent: 'Ed', task: 'Fix the guides.', files: ['docs/guides/a.md:1'], posts: [1], change_only: ['docs/guides'] }),
          call('activate', { agent: 'Ed', task: 'And more.' }),
          finish('wait'),
        )),
        when(/Ed is done/, does(call('activate', { agent: 'Ed', lift_limits: true }), call('post_message', { body: 'Free.', mentions: ['Ed', 'Flo'] }), finish('wait'))),
      ],
      Ed: [
        does(write('docs/guides/b.md'), write('docs/legal/x.md'), write('src/x.js'), call('read_file', { path: 'secret.md' }), call('activate', { agent: 'Flo', task: 'Help me.', change_only: ['.'] }), finish('wait')),
        when(/Lifted\./, does(write('docs/legal/x.md'), write('src/x.js'), call('post_message', { body: 'Ed is done.', mentions: ['Ada'] }), finish('wait'))),
        when(/Free\./, does(write('docs/legal/x.md'), call('read_file', { path: 'secret.md' }), finish('wait'))),
      ],
      Flo: [
        does(write('src/y.js'), write('docs/legal/z.md'), write('docs/guides/c.md'), call('post_message', { body: 'Flo is done.', mentions: ['Lea'] }), finish('wait')),
        when(/Lifted\./, does(write('docs/legal/z.md'), finish('wait'))),
        when(/Free\./, does(write('src/y.js'), finish('wait'))),
      ],
    }, { leaders: true, profiles: { standby: { description: true } } });
    const state = await runEnded(h!, id);

    const ada = await resultsOf(h!, id, 'Ada');
    // With everything off for standby agents but the description, the list holds names and that.
    expect(ada.find((result) => result.standby)).toMatchObject({ standby: [{ name: 'Ed' }, { name: 'Flo' }] });
    expect(await errors(id, 'Ada')).toEqual(expect.arrayContaining([
      expect.stringMatching(/Not activated, and nothing was spent: Flo could not read docs\/legal\/l\.md, which is outside what you narrowed it to/),
      expect.stringMatching(/Ed was activated already and is on the team\. Mention Ed on the board/),
    ]));
    expect(ada.find((result) => result.activated === 'Ed').access.join(' ')).toMatch(/Ed can change only docs\/guides, as Ada narrowed it/);

    // It starts with what any agent starts with, plus the task and what it was pointed at. Its instructions are its own.
    const first = textOf(sentTo(h!, 'Ed')[0]!);
    expect(first).toMatch(/You were on standby and have been activated by Ada\. You are on the team from now on\.\n\nYour task:\nFix the guides\.\n\nFiles it is about: docs\/guides\/a\.md:1/);
    expect(first).toContain('This is your opening turn. Your teammates have already started.');
    expect(String(sentTo(h!, 'Ed')[0]!.messages[0]!.content)).not.toContain('Fix the guides');

    // 1. While Ada is blocked from docs/legal, so is whoever Ada activates; what Ada narrowed holds; a rule that names Ed holds.
    // 2. Lifting the rule frees both, but not what Ada narrowed. Leadership's exception lets Ed into src whoever activated it.
    // 3. Only when Ada ends the narrowing can Ed change the rest. The rule about Ed itself never moved.
    expect(await errors(id, 'Ed')).toEqual([
      'ok', expect.stringMatching(/Lea leads the team and has blocked you from changing docs\/legal\. This reaches you because Ada, who activated you, is held by it\./), expect.stringMatching(/Ada activated you and narrowed what you can do, so you cannot change src\/x\.js/), expect.stringMatching(/blocked you from reading secret\.md/), 'ok',
      expect.stringMatching(/narrowed what you can do, so you cannot change docs\/legal\/x\.md/), 'ok', 'ok',
      'ok', expect.stringMatching(/blocked you from reading secret\.md/),
    ]);
    // One standby agent activated by another is held by everything that holds the first.
    expect(await errors(id, 'Flo')).toEqual([
      expect.stringMatching(/Ada activated the agent that activated you and narrowed what it can do, so you cannot change src\/y\.js/), expect.stringMatching(/This reaches you because Ed, who activated you, is held by it/), 'ok', 'ok',
      expect.stringMatching(/narrowed what it can do, so you cannot change docs\/legal\/z\.md/),
      'ok',
    ]);
    // The board says who activated whom, for what, and with what access.
    expect(board(state)).toMatch(/\*\*Ada activated Ed\*\*, which was on standby and is on the team from now on\. Task: Fix the guides\.\n\nFiles: docs\/guides\/a\.md:1\n\nPosts: #1\n\nAccess: Rule 2: Ada, Ed cannot change docs\/legal \(Ed through Ada\)\. Rule 3: Ed cannot read secret\.md\. Ed can change only docs\/guides, as Ada narrowed it\./);
    expect(state.agents.filter((agent: any) => agent.standby).map((agent: any) => [agent.name, agent.activatedBy, agent.task.task])).toEqual([['Ed', 'Ada', 'Fix the guides.'], ['Flo', 'Ed', 'Help me.']]);
    expect(state.leadership.exceptions).toMatchObject([{ text: 'Ed can change src, whoever activates it' }]);
  });

  it('is held by a rule for everyone that was made before it came, and by the user only by his settings and the rules', async () => {
    const { id } = await run(['Lea', 'Ada'], ['Ed'], {
      Lea: [
        does(call('team_leader', { do: 'propose_leader', agent: 'Lea', powers: ['files'] }), finish('wait')),
        when(/now leads/, does(call('team_leader', { do: 'restrict', what: 'change', path: 'docs' }), call('post_message', { body: 'Shall we go on?', mentions: ['Jeffrey'], ask: 'yes_no' }), finish('wait'))),
      ],
      Ada: [when(/asks for a vote/, does(call('team_leader', { do: 'vote', vote: 'yes' }), finish('wait')))],
      Ed: [does(write('docs/guides/b.md'), write('src/x.js'), finish('wait'))],
    }, { leaders: true });
    await h!.waitFor(async () => (await h!.api('GET', `/runs/${id}`)).run.pauseReason === 'question', 'the question');
    await expect(h!.api('POST', `/runs/${id}/activate`, { agent: 'Ada', task: 'x' })).rejects.toThrow(/Ada is on the team already/);
    await expect(h!.api('POST', `/runs/${id}/activate`, { agent: 'Ed' })).rejects.toThrow(/Say what Ed is activated for/);
    await h!.api('POST', `/runs/${id}/activate`, { agent: 'Ed', task: 'Check the guides.' });
    const post = (await h!.api('GET', `/runs/${id}`)).posts.find((one: any) => one.ask?.waitingOn.includes('Jeffrey'));
    await h!.api('POST', `/runs/${id}/posts/${post.id}/respond`, { choice: 'Yes' });
    const state = await runEnded(h!, id);
    expect(textOf(sentTo(h!, 'Ed')[0]!)).toContain('You were on standby and have been activated by Jeffrey.');
    // "Everyone" includes those who come later.
    expect(await errors(id, 'Ed')).toEqual([expect.stringMatching(/Lea leads the team and has blocked you from changing docs/), 'ok']);
    // The rule said so when it was made, while Ed could still join.
    expect(board(state)).toMatch(/made rule 2: Ada, and whoever joins the team later, cannot change docs\./);
    expect(board(state)).toMatch(/\*\*Jeffrey activated Ed\*\*.*\n\nAccess: Rule 2: Ada, Ed cannot change docs\./);

    // A team that is brought back keeps those it had activated.
    await h!.api('POST', `/runs/${id}/reassemble`, { body: 'Once more.', mentions: ['Ed'] });
    const again = await runEnded(h!, id);
    expect(again.agents.find((agent: any) => agent.name === 'Ed')).toMatchObject({ standby: true, activatedBy: 'Jeffrey', state: 'waiting' });
    expect(textOf(sentTo(h!, 'Ed').at(-1)!)).toContain('Once more.');
  });

  it('wakes only for what is addressed to it, and has a say from the next vote on', async () => {
    const { id } = await run(['Ada', 'Bo'], ['Ed'], {
      Ada: [
        does(call('team_leader', { do: 'propose_leader', agent: 'Ada', powers: ['files'] }), call('activate', { agent: 'Ed', task: 'Stand ready.' }), finish('wait')),
        when(/Ed is ready/, does(call('post_message', { body: 'A note for nobody in particular.' }), call('post_message', { body: 'Another one.' }), finish('wait'))),
      ],
      Bo: [when(/Ed is ready/, does(call('team_leader', { do: 'vote', vote: 'yes' }), finish('wait')))],
      Ed: [does(call('team_leader', { do: 'vote', vote: 'yes' }), call('post_message', { body: 'Ed is ready.', mentions: ['Ada', 'Bo'] }), finish('wait'))],
    }, { leaders: true, digestSeconds: 0 });
    const state = await runEnded(h!, id);
    // The vote was open before it joined.
    expect(await errors(id, 'Ed')).toEqual([expect.stringMatching(/This vote was open before you joined the team\. You have a say from the next one on\./), 'ok']);
    expect(board(state)).toMatch(/Ada now leads the team \(2 for, 0 against\)/);
    // Posts that name nobody wake the team on this run, and not the agent that was activated: it took one turn.
    expect(state.agents.find((agent: any) => agent.name === 'Ed').turns).toBe(1);
    expect(state.agents.find((agent: any) => agent.name === 'Bo').turns).toBeGreaterThan(1);
    expect(state.run.outcome).toBe('idle');
  });

  it('reviews a handoff only after the team gave it approval, and not one already under review', async () => {
    const { id } = await run(['Ada', 'Bo'], ['Ed'], {
      Ada: [does(call('team_leader', { do: 'propose_leader', agent: 'Ada', powers: ['handoff'] }), call('team_leader', { do: 'give_approval', agent: 'Ed' }), finish('wait')),
        when(/now leads/, does(call('activate', { agent: 'Ed', task: 'Help.' }), finish('wait')))],
      Bo: [when(/asks for a vote/, does(call('team_leader', { do: 'vote', vote: 'yes' }), finish('wait'))), when(/Ed is here/, does(finish('propose_handoff', { handoff: 'First.' }))), when(/returned to work/, does(finish('propose_handoff', { handoff: 'Second.' })))],
      Ed: [does(write('notes.md'), call('post_message', { body: 'Ed is here.', mentions: ['Bo'] }), finish('wait'))],
    }, { leaders: true }, { Ada: [does(call('team_leader', { do: 'give_approval', agent: 'Ed' }), finish('object_to_handoff', { issue: 'More.' }))] });
    const state = await runEnded(h!, id);
    // Still on standby, it cannot be given approval.
    expect((await errors(id, 'Ada'))[1]).toMatch(/Only an agent with the power "handoff"|Ed is still on standby/);
    expect(state.handoffs.map((handoff: any) => [handoff.status, handoff.reviews.map((review: any) => `${review.name} ${review.verdict}`).sort()])).toEqual([['accepted', ['Ada approve', 'Ed approve']], ['objected', ['Ada object']]]);
    const reviewed = sentTo(h!, 'Ed').flatMap((request) => request.messages).filter((message) => /HANDOFF REVIEW/.test(String(message.content))).map((message) => /handoff #(\d+)/.exec(String(message.content))![1]);
    expect([...new Set(reviewed)]).toEqual(['2']);
    expect(board(state)).toMatch(/Ada, who decides about the handoff, gave Ed approval: from the next handoff on, Ed reviews handoffs like everyone else\./);
    expect(state.leadership.approvers).toEqual(['Ed']);
  });
});
