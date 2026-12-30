import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentName, type Brain, type FakeReply, type FakeRequest } from '../server/fake-provider.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { busy, call, does, everythingSent, finish, resultsOf, sentTo, textOf } from './script.js';

let h: Harness | undefined;
afterEach(async () => { await h?.close(); h = undefined; vi.unstubAllEnvs(); });

const state = (id: string) => h!.api('GET', `/runs/${id}`);
const until = (id: string, check: (view: any) => unknown, label: string) => h!.waitFor(async () => { const view = await state(id); return check(view) ? view : null; }, label);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** A run in which an agent cannot go on does not end by itself: it pauses for the user once nobody else has anything left to do. */
async function settled(id: string) {
  const view = await until(id, (now) => now.run.status === 'ended' || now.run.pauseReason === 'blocked', 'the run to end or to wait for the user');
  if (view.run.status !== 'ended') await h!.api('POST', `/runs/${id}/stop`);
  return runEnded(h!, id);
}
const board = (view: any) => view.posts.map((post: any) => post.body).join('\n');

/** Agents by name, each on a connection of its own unless two share one. */
async function team(brain: Brain, members: Record<string, string>) {
  h = await harness({ brain });
  const connections: Record<string, string> = {};
  const ids: Record<string, string> = {};
  for (const [name, connection] of Object.entries(members)) {
    connections[connection] ??= await h.addConnection(connection, { maxConcurrent: 1 });
    ids[name] = await h.addAgent(name, connections[connection]!);
  }
  fs.writeFileSync(path.join(h.folder, 'plan.md'), 'the plan\n');
  return { ids, connections };
}
const start = (agentIds: string[], extra: Record<string, unknown>) => h!.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h!.folder, ...extra });
/** Each agent answers by how many requests it has had, or by what it has been told. */
const byCount = (parts: Record<string, (n: number, request: FakeRequest) => FakeReply>): Brain => {
  const counts: Record<string, number> = {};
  return (request) => { const name = agentName(request); counts[name] = (counts[name] ?? 0) + 1; return parts[name]?.(counts[name]!, request) ?? does(finish('wait')); };
};

describe('an agent that stops without warning', () => {
  it('still leaves a package, put together from what the team shares, with no model call, and gives no access', async () => {
    const { ids } = await team(byCount({
      Lea: (n, request) => (n === 1 ? does(call('team_leader', { do: 'propose_leader', agent: 'Lea', powers: ['files'] }), finish('wait'))
        : /now leads/.test(textOf(request)) && !/which port/.test(textOf(request)) ? does(call('team_leader', { do: 'restrict', what: 'change', path: 'src', agents: ['Bo'] }), call('post_message', { body: 'Ada, which port?', mentions: ['Ada'], ask: 'choice', choices: ['80', '8080'] }), finish('wait')) : does(finish('wait'))),
      // Its first turn goes well. Once it has been asked something, its provider refuses its requests as invalid, for good.
      Ada: (n, request) => (n === 1 ? { text: 'ADA-THOUGHT: nobody sees this.', toolCalls: [call('write_file', { path: 'src/ada.js', content: 'ADA-FILE-CONTENT' }), call('diary', { entry: 'DIARY-SECRET' }), call('send_private_message', { to: ['Lea'], body: 'PRIVATE-SECRET' }), call('post_message', { body: 'I take the parser.' }), finish('wait')] }
        : /which port/.test(textOf(request)) ? { status: 400, error: { message: 'No such model.' } } : does(finish('wait'))),
      Bo: (_n, request) => {
        const text = textOf(request);
        const asked = /#(\d+) from Lea: Ada, which port/.exec(text);
        if (asked && !/"recorded"/.test(text)) return does(call('write_file', { path: 'src/bo.js', content: 'x' }), call('respond_to_post', { post_id: Number(asked[1]), choice: '80' }), finish('wait'));
        return /asks for a vote/.test(text) && !/"vote":"/.test(text) ? does(call('team_leader', { do: 'vote', vote: 'yes' }), finish('wait')) : does(finish('wait'));
      },
    }), { Lea: 'One', Ada: 'Two', Bo: 'One' });
    const { id } = await start([ids.Lea!, ids.Ada!, ids.Bo!], { leaders: true, diary: true, privateMessages: true, takeover: { mode: 'agent', to: ids.Bo } });
    const view = await settled(id);

    expect(view.takeovers).toMatchObject([{ from: 'Ada', to: 'Bo', writtenBy: 'app', givenBackAt: null }]);
    const [{ package: text }] = view.takeovers;
    expect(text).toContain('Ada did not write this. It is put together from the record.');
    expect(text).toMatch(/Files Ada changed:\n- src\/ada\.js, last at /);
    expect(text).toMatch(/Questions that waited for Ada's answer:\n- #\d+ from Lea: Ada, which port\?/);
    expect(text).toMatch(/Ada's last post, #\d+:\nI take the parser\./);
    // Only what is shared: never its diary, its private messages, what it thought, or what is in a file.
    expect(text).not.toMatch(/DIARY-SECRET|PRIVATE-SECRET|ADA-THOUGHT|ADA-FILE-CONTENT/);
    expect(board(view)).toMatch(/\*\*Ada's work goes to Bo\.\*\* Two failed for fake-team: invalid_request/);
    expect(JSON.stringify(sentTo(h!, 'Bo').map(textOf))).not.toMatch(/DIARY-SECRET|PRIVATE-SECRET|ADA-THOUGHT/);

    // No model call was made for it: Ada's own requests, the last of them refused, and nothing else on its connection.
    const requests = h!.app.db.all<{ status: string; purpose: string | null }>('SELECT status, purpose FROM requests WHERE agent_id = ? ORDER BY rowid', ids.Ada!);
    expect(requests.at(-1)).toEqual({ status: 'error', purpose: null });
    expect(requests.slice(0, -1).every((row) => row.status === 'done' && row.purpose === null)).toBe(true);
    expect(requests).toHaveLength(sentTo(h!, 'Ada').length);
    expect(h!.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM requests WHERE purpose IS NOT NULL')!.n).toBe(0);

    // The question moved to whoever took over, who keeps its own access and gets no more.
    const bo = await resultsOf(h!, id, 'Bo');
    expect(bo.map((result) => (result.ok === false ? String(result.error) : 'ok'))).toEqual(expect.arrayContaining([expect.stringMatching(/Lea leads the team and has blocked you from changing src/)]));
    expect(view.posts.find((post: any) => post.body === 'Ada, which port?')).toMatchObject({ ask: { of: ['Bo'], waitingOn: [] }, responses: [{ author: 'Bo', choice: '80' }] });
    // Both timelines get a mark.
    expect((await h!.api('GET', `/agents/${ids.Ada}`)).history[0].takeovers).toMatchObject([{ passedTo: 'Bo' }]);
    expect((await h!.api('GET', `/agents/${ids.Bo}`)).history[0].takeovers).toMatchObject([{ tookOverFrom: 'Ada' }]);
  });

  it('goes to the team when nobody is named, to a standby agent that is activated for it, and to the second choice when the first cannot', async () => {
    const down = new Set(['Ada']);
    const { ids } = await team(byCount({
      // Ada's provider gives up a moment after Bo's, so that it is known by then whether Bo can take anything.
      Ada: (_n, request) => (request.messages.some((message) => message.role === 'assistant') ? { status: 400 } : { delayMs: 400, ...does(busy, finish('continue')) }),
      Bo: () => (down.has('Bo') ? { status: 400 } : does(finish('wait'))),
      Ed: () => does(call('write_file', { path: 'ed.md', content: 'x' }), finish('wait')),
    }), { Ada: 'One', Bo: 'Two', Cy: 'Three', Ed: 'Three' });
    const first = await settled((await start([ids.Ada!, ids.Bo!, ids.Cy!], { takeover: { mode: 'team' } })).id);
    expect(first.takeovers).toMatchObject([{ from: 'Ada', to: null, writtenBy: 'app' }]);
    expect(board(first)).toMatch(/\*\*Ada's work is open for anyone to pick up\.\*\*/);
    // Wait, as it always was: the announcement and nothing else.
    const plain = await settled((await start([ids.Ada!, ids.Bo!, ids.Cy!], {})).id);
    expect(plain.takeovers).toEqual([]);
    expect(board(plain)).toMatch(/What Ada was doing waits for Ada: this run passes no work on\./);
    expect(JSON.parse(h!.fake.rawBodies.at(-1)!).tools.map((tool: any) => tool.function.name)).not.toContain('pass_work');

    // The first choice cannot go on either, so it goes to the second: a standby agent, limited as if Ada had activated it.
    down.add('Bo');
    const { id } = await start([ids.Ada!, ids.Bo!, ids.Cy!], { standbyIds: [ids.Ed], takeover: { mode: 'team', agents: { [ids.Ada!]: { mode: 'agent', to: ids.Bo, then: ids.Ed } } } });
    const second = await settled(id);
    expect(second.takeovers.find((entry: any) => entry.from === 'Ada')).toMatchObject({ to: 'Ed' });
    expect(second.agents.find((agent: any) => agent.name === 'Ed')).toMatchObject({ standby: true, activatedBy: 'Ada', task: { takeover: true } });
    expect(textOf(sentTo(h!, 'Ed')[0]!)).toMatch(/You were on standby and have been activated by Ada, to take over work\./);
    expect(fs.existsSync(path.join(h!.folder, 'ed.md'))).toBe(true);
    // Bo's own work goes where the run sends it: to the team.
    expect(second.takeovers.find((entry: any) => entry.from === 'Bo')).toMatchObject({ to: null });
    await expect(start([ids.Ada!, ids.Bo!], { takeover: { mode: 'agent', to: 'nobody' } })).rejects.toThrow(/not on this run/);
    await expect(start([ids.Ada!, ids.Bo!], { takeover: { mode: 'agent' } })).rejects.toThrow(/choose the agent the work should go to/i);
  });
});

describe('work that was taken over', () => {
  it('is with one agent, also when the first one comes back, until it is given back', async () => {
    vi.stubEnv('TOGETHERNESS_RECOVER_MS', '250');
    let down = false;
    let giveBack = false;
    const { ids } = await team(byCount({
      // Bo keeps busy, so that the run goes on while Ada is away and after it is back.
      Bo: (n, request) => (n === 1 ? does(call('post_message', { body: 'Who does the parser?', mentions: ['Ada'] }), finish('continue'))
        : giveBack ? (/given_back_to/.test(textOf(request)) ? does(finish('wait')) : does(call('pass_work', { done: 'The outline.', not_done: 'The parser itself.', to: 'Ada' }), finish('wait')))
          : { delayMs: 40, ...does(busy, finish('continue')) }),
      Ada: (n) => {
        if (n === 1) { down = true; return does(call('mark_post', { post_id: 1, mark: 'on_it' }), finish('continue')); }
        return down ? { status: 401 } : does(finish('wait'));
      },
    }), { Bo: 'One', Ada: 'Two' });
    // A provider that does not answer is still being tried, so its agent is away only after a while.
    const { id } = await start([ids.Bo!, ids.Ada!], { postsAs: 'alerts', maxCalls: 5000, takeover: { mode: 'agent', to: ids.Bo, awayMinutes: 0.01 } });
    const announced = await until(id, (view) => /Ada cannot continue/.test(board(view)), 'the announcement');
    expect(board(announced)).toMatch(/If Ada is still away after 0\.01 minutes of the run, its work is passed on\./);
    const taken = await until(id, (view) => view.takeovers.length, 'the takeover');
    expect(taken.takeovers).toMatchObject([{ from: 'Ada', to: 'Bo' }]);
    expect(taken.takeovers[0].package).toMatch(/Posts Ada had marked as on it:\n- #1 from Bo: Who does the parser\?/);
    const marks = (view: any) => view.posts.find((post: any) => post.id === 1).marks.map((mark: any) => `${mark.author} ${mark.kind}`);
    expect(marks(taken)).toEqual(['Bo on_it']);

    // Ada's provider answers again. Ada is told who has its work, and the work stays where it is.
    down = false;
    const back = await until(id, (view) => /Ada is back/.test(board(view)), 'Ada to be back');
    expect(marks(back)).toEqual(['Bo on_it']);
    expect(sentTo(h!, 'Ada').map(textOf).join('\n')).toMatch(/While you could not continue, your work was passed on to Bo in #\d+\. It stays there unless it is given back to you, so that it is not done twice\./);
    expect(back.takeovers).toHaveLength(1);

    giveBack = true;
    const ended = await runEnded(h!, id);
    expect(ended.takeovers).toHaveLength(1);
    expect(ended.takeovers[0].givenBackAt).toBeGreaterThan(0);
    expect(marks(ended)).toEqual(['Ada on_it']);
    expect(board(ended)).toMatch(/\*\*Bo gave Ada's work back to Ada\.\*\*\n\nIn Bo's own words:\nDone: The outline\.\nNot done: The parser itself\./);
  });

  it('can be passed on by the agent itself while a few calls are left, and then is not passed on again', async () => {
    const { ids, connections } = await team(byCount({
      Ada: (_n, request) => (/pass_work hands on/.test(textOf(request)) && !/passed_to/.test(textOf(request))
        ? does(call('pass_work', { done: 'Half the parser.', not_done: 'The other half.', watch_for: 'Tabs.', files: ['plan.md'], posts: [] }), finish('continue')) : does(busy, finish('continue'))),
    }), { Ada: 'One', Bo: 'Two' });
    await h!.api('POST', `/connections/${connections.One}/allowances`, { name: 'Free', models: ['fake-team'], period: 'day', requests: 3 });
    const { id } = await start([ids.Ada!, ids.Bo!], { takeover: { mode: 'team' } });
    const view = await settled(id);
    // The app counts free usage, so it can see the end coming.
    expect(textOf(sentTo(h!, 'Ada')[0]!)).toMatch(/About 3 more calls are open to you before your free usage "Free" is used up\. pass_work hands on what you are doing/);
    expect(view.takeovers).toMatchObject([{ from: 'Ada', to: null, writtenBy: 'agent' }]);
    expect(view.takeovers[0].package).toMatch(/In Ada's own words:\nDone: Half the parser\.\nNot done: The other half\.\nWatch for: Tabs\.\nFiles: plan\.md/);
    expect(board(view)).toMatch(/Ada cannot continue/);
    expect(sentTo(h!, 'Ada')).toHaveLength(3);
  });

  it('gets a last turn on what was kept back of the free usage, to pass the work on', async () => {
    const { ids, connections } = await team(byCount({
      Ada: (_n, request) => (/except for what was kept back/.test(textOf(request)) ? does(call('pass_work', { not_done: 'Everything after the outline.' }), finish('wait')) : does(busy, finish('continue'))),
    }), { Ada: 'One', Bo: 'Two' });
    await h!.api('POST', `/connections/${connections.One}/allowances`, { name: 'Free', models: ['fake-team'], period: 'day', requests: 10, reserve: 0.8 });
    const view = await runEnded(h!, (await start([ids.Ada!, ids.Bo!], { takeover: { mode: 'team' } })).id);
    expect(view.takeovers).toMatchObject([{ from: 'Ada', to: null, writtenBy: 'agent' }]);
    expect(view.takeovers[0].package).toContain('Not done: Everything after the outline.');
    // Two calls within what is free, and one more on the margin.
    expect(sentTo(h!, 'Ada')).toHaveLength(3);
    expect(h!.app.db.all<{ free_share: number }>('SELECT free_share FROM requests WHERE agent_id = ?', ids.Ada!).map((row) => row.free_share)).toEqual([1, 1, 1]);
  });

  it('can be passed on by Jeffrey from the run', async () => {
    const { ids } = await team(byCount({ Ada: (n) => (n === 1 ? does(call('post_message', { body: 'Shall I go on?', mentions: ['Jeffrey'], ask: 'yes_no' }), finish('wait')) : does(finish('wait'))) }), { Ada: 'One', Bo: 'Two' });
    const { id } = await start([ids.Ada!, ids.Bo!], {});
    await until(id, (view) => view.run.pauseReason === 'question', 'the question');
    await expect(h!.api('POST', `/runs/${id}/takeovers`, { from: 'Nobody' })).rejects.toThrow(/Choose whose work/);
    await h!.api('POST', `/runs/${id}/takeovers`, { from: 'Ada', to: 'Bo' });
    await expect(h!.api('POST', `/runs/${id}/takeovers`, { from: 'Ada' })).rejects.toThrow(/passed on already/);
    await h!.api('POST', `/runs/${id}/resume`);
    const view = await runEnded(h!, id);
    expect(view.takeovers).toMatchObject([{ from: 'Ada', to: 'Bo', reason: 'Jeffrey passed it on.' }]);
    expect(textOf(sentTo(h!, 'Ada').at(-1)!)).toMatch(/Jeffrey passed your work on to Bo in #\d+/);
  });
});

describe('waiting is not being gone', () => {
  it('never takes over an agent that waits for answers or has nothing to do, also when its provider goes away and comes back meanwhile, nor while the run is paused', async () => {
    vi.stubEnv('TOGETHERNESS_RECOVER_MS', '200');
    let down = false;
    let answer = false;
    const { ids } = await team(byCount({
      // Ada asks and sleeps until it is answered. Idle has nothing to do at all. Both are on the connection that goes away.
      Ada: (n) => (n === 1 ? does(call('post_message', { body: 'Ready?', mentions: ['Bo'], ask: 'yes_no' }), finish('wait', { until_answered: 1, minutes: 5 })) : does(finish('wait'))),
      Idle: () => does(finish('wait')),
      // Cy is at work on the same connection when it goes away.
      Cy: (n) => { if (n === 3) down = true; return down ? { status: 401 } : does(busy, n < 3 || !answer ? finish('continue') : finish('wait')); },
      Bo: (_n, request) => (answer && !/"recorded"/.test(textOf(request)) ? does(call('respond_to_post', { post_id: 1, choice: 'Yes' }), finish('wait')) : { delayMs: 30, ...does(busy, finish(answer ? 'wait' : 'continue')) }),
    }), { Ada: 'One', Idle: 'One', Cy: 'One', Bo: 'Two' });
    const { id } = await start([ids.Ada!, ids.Idle!, ids.Cy!, ids.Bo!], { takeover: { mode: 'team', awayMinutes: 0.02 }, maxCalls: 2000 });
    await until(id, (view) => /Cy cannot continue/.test(board(view)), 'Cy to be found away');
    // The run's time stands still while it is paused, so nobody's work goes on.
    await h!.api('POST', `/runs/${id}/pause`);
    await sleep(1600);
    expect((await state(id)).takeovers).toEqual([]);
    await h!.api('POST', `/runs/${id}/resume`);
    // Cy had work and could not do it: after a while that goes on. The two that were only waiting are left alone.
    const taken = await until(id, (view) => view.takeovers.length, 'the takeover of Cy');
    expect(taken.takeovers.map((entry: any) => entry.from)).toEqual(['Cy']);
    down = false;
    await until(id, (view) => /Cy is back/.test(board(view)), 'Cy to be back');
    answer = true;
    const ended = await runEnded(h!, id);
    expect(ended.takeovers.map((entry: any) => entry.from)).toEqual(['Cy']);
    expect(board(ended)).not.toMatch(/(Ada|Idle) cannot continue/);
    // The one with nothing to do read the news only once its provider was back: it never made a request that failed.
    expect(h!.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM requests WHERE agent_id IN (?, ?) AND status != 'done'", ids.Ada!, ids.Idle!)!.n).toBe(0);
  }, 90_000);

  it('never takes over an agent that stands in a queue, is limited in its rate or takes long over a reply', async () => {
    let slow = 0;
    const { ids } = await team(byCount({
      // Slow takes long, then is told to wait by its provider. Queued stands in line behind it on the same connection.
      Slow: (n) => { slow = n; return n === 1 ? { delayMs: 900, ...does(busy, finish('continue')) } : n === 2 ? { status: 429, headers: { 'retry-after-ms': '700' } } as FakeReply : does(finish('wait')); },
      Queued: () => does(finish('wait')),
    }), { Slow: 'One', Queued: 'One' });
    const { id } = await start([ids.Slow!, ids.Queued!], { takeover: { mode: 'team', awayMinutes: 0.002 } });
    const view = await runEnded(h!, id);
    expect(slow).toBe(3);
    expect(view.takeovers).toEqual([]);
    expect(board(view)).not.toMatch(/cannot continue/);
    expect(everythingSent(h!)).not.toMatch(/its work is passed on/);
  });
});
