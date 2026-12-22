import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentName, callsMade, teamBrain, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { ProviderGate } from '../server/runner/gate.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await h?.close();
  h = undefined;
});

const call = (name: string, args: Record<string, unknown> = {}) => ({ name, arguments: args });
const finish = (action: string, extra: Record<string, unknown> = {}) => call('finish_turn', { action, ...extra });
const write = (file: string, content = 'x') => call('write_file', { path: file, content });
const said = (request: FakeRequest) => JSON.stringify(request.messages);
const by = (name: string) => h!.fake.requests.filter((request) => agentName(request) === name);
const start = (agentIds: string[], folder = h!.folder, extra: Record<string, unknown> = {}) => h!.api<{ id: string }>('POST', '/runs', { directive: 'Build.', agentIds, folder, ...extra });
const state = (id: string) => h!.api('GET', `/runs/${id}`);
const when = (id: string, check: (view: any) => boolean, label: string) => h!.waitFor(async () => { const view = await state(id); return check(view) ? view : null; }, label);

describe('several runs at once', () => {
  it('runs two teams side by side, sharing the connection\'s places', async () => {
    let now = 0;
    let most = 0;
    const brain: Brain = async (request) => {
      most = Math.max(most, now += 1);
      await new Promise((resolve) => setTimeout(resolve, 5));
      now -= 1;
      return teamBrain(request);
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake', { maxConcurrent: 2 });
    const team = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)];
    const other = tempDir('other');
    const first = await start(team);
    const second = await start(team, other);
    expect((await h.api('GET', '/runs')).activeRunIds).toEqual([first.id, second.id]);
    for (const { id } of [first, second]) expect((await runEnded(h, id)).run.outcome).toBe('handoff');
    expect(most).toBe(2);
    expect(fs.existsSync(path.join(h.folder, 'index.html')) && fs.existsSync(path.join(other, 'index.html'))).toBe(true);
    expect((await h.api('GET', '/runs')).activeRunIds).toEqual([]);
  });

  it('stops one without touching the other, and keeps folders apart', async () => {
    h = await harness({ brain: () => ({ delayMs: 60_000 }) });
    const agent = await h.addAgent('Ada', await h.addConnection('Fake'));
    const one = await start([agent]);
    fs.mkdirSync(path.join(h.folder, 'inside'));
    await expect(start([agent], path.join(h.folder, 'inside'))).rejects.toThrow(/Another run is working in that folder/);
    const two = await start([agent], tempDir('other'));
    await h.api('POST', `/runs/${one.id}/stop`);
    expect((await state(one.id)).run.status).toBe('ended');
    expect((await state(two.id)).run.status).toBe('running');
  });

  it('gives runs turns on a busy connection', () => {
    const gate = new ProviderGate();
    const [a, b] = [{}, {}];
    for (const run of [a, b]) { gate.join(run, ['c'], () => undefined); gate.want(run, new Set(['c'])); }
    const order: string[] = [];
    for (let i = 0; i < 6; i += 1) {
      // The first run always asks first.
      const winner = gate.take(a, 'c', 1) ? 'a' : gate.take(b, 'c', 1) ? 'b' : '-';
      order.push(winner);
      gate.release('c');
    }
    expect(order.join('')).toBe('ababab');
    gate.want(b, new Set());
    expect(gate.take(a, 'c', 1)).toBe(true);
  });
});

describe('a provider that goes away and comes back', () => {
  async function pair(brain: Brain) {
    h = await harness({ brain });
    const ids = [await h.addAgent('Ada', await h.addConnection('One')), await h.addAgent('Bo', await h.addConnection('Two'))];
    return start(ids);
  }

  it('tries again by itself, and tells the team both times', async () => {
    vi.stubEnv('TOGETHERNESS_RECOVER_MS', '300');
    let down = true;
    let bo = 0;
    const { id } = await pair((request) => {
      if (agentName(request) === 'Ada') return down ? { status: 401 } : { toolCalls: [write('ada.txt'), finish('wait')] };
      bo += 1;
      // Bo keeps going until the board says Ada is back.
      return { delayMs: 40, toolCalls: [said(request).includes('Ada is back') || bo > 35 ? finish('wait') : call('list_files')] };
    });
    await when(id, (view) => view.posts.some((post: any) => /Ada cannot continue/.test(post.body)), 'the team to be told');
    down = false;
    const ended = await runEnded(h!, id);
    const notices = ended.posts.filter((post: any) => post.kind === 'system').map((post: any) => post.body);
    expect(notices.filter((body: string) => /Ada cannot continue/.test(body))).toHaveLength(1);
    expect(notices.filter((body: string) => /Ada is back/.test(body))).toHaveLength(1);
    expect(by('Bo').some((request) => said(request).includes('Ada is back'))).toBe(true);
    expect(said(by('Ada').at(-1)!)).toMatch(/interrupted before it finished/);
    expect(fs.existsSync(path.join(h!.folder, 'ada.txt'))).toBe(true);
  });

  it('carries on by itself when the whole run was waiting for it, with one attempt at a time', async () => {
    vi.stubEnv('TOGETHERNESS_RECOVER_MS', '200');
    let down = true;
    h = await harness({ brain: () => (down ? { status: 401 } : { toolCalls: [finish('wait')] }) });
    const conn = await h.addConnection('One');
    const { id } = await start([await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)]);
    const paused = await when(id, (view) => view.run.pauseReason === 'blocked', 'the run to pause');
    expect(paused.run.reason).toMatch(/tries again by itself around/);
    const before = h.fake.requests.length;
    await h.waitFor(() => h!.fake.requests.length > before, 'an attempt');
    await when(id, (view) => view.run.pauseReason === 'blocked', 'the run to pause again');
    expect(h.fake.requests.length).toBe(before + 1);
    down = false;
    expect((await runEnded(h, id)).run.outcome).toBe('idle');
  });

  it('tries at once when the user changes the connection', async () => {
    let down = true;
    h = await harness({ brain: () => (down ? { status: 401 } : { toolCalls: [finish('wait')] }) });
    const conn = await h.addConnection('One');
    const { id } = await start([await h.addAgent('Ada', conn)]);
    await when(id, (view) => view.run.pauseReason === 'blocked', 'the run to pause');
    down = false;
    await h.api('PATCH', `/connections/${conn}`, { apiKey: 'better' });
    expect((await runEnded(h, id)).run.outcome).toBe('idle');
  });

  it('tells working teammates about a rate limit and its end without waking anyone', async () => {
    let ada = 0;
    const { id } = await pair((request) => {
      if (agentName(request) === 'Ada') { ada += 1; return ada === 2 ? { status: 429, headers: { 'retry-after-ms': '700' } } : { toolCalls: [ada === 1 ? call('list_files') : finish('wait')] }; }
      return { delayMs: 60, toolCalls: [said(request).includes('answering again') ? finish('wait') : call('list_files')] };
    });
    const ended = await runEnded(h!, id);
    const heard = said(by('Bo').at(-1)!);
    expect(heard).toContain("Ada's provider is turning requests away for now, so Ada may be slow to answer.");
    expect(heard).toContain("Ada's provider is answering again.");
    expect(ended.posts.filter((post: any) => post.kind === 'system')).toEqual([]);
  });

  it('puts a long rate limit and its end on the board', async () => {
    vi.stubEnv('TOGETHERNESS_HOLD_POST_MS', '300');
    let ada = 0;
    const { id } = await pair((request) => {
      if (agentName(request) === 'Ada') { ada += 1; return ada === 2 ? { status: 429, headers: { 'retry-after-ms': '700' } } : { toolCalls: [ada === 1 ? call('list_files') : finish('wait')] }; }
      return { toolCalls: [finish('wait')] };
    });
    const bodies = (await runEnded(h!, id)).posts.map((post: any) => post.body).join('\n');
    expect(bodies).toMatch(/Ada may not answer for a while[\s\S]*Ada can work again/);
  });

  it('lets one run\'s recovery free another run', async () => {
    vi.stubEnv('TOGETHERNESS_RECOVER_MS', '300');
    let down = true;
    h = await harness({ brain: () => (down ? { status: 401 } : { toolCalls: [finish('wait')] }) });
    const agent = await h.addAgent('Ada', await h.addConnection('One'));
    const runs = [await start([agent]), await start([agent], tempDir('other'))];
    for (const { id } of runs) await when(id, (view) => view.run.pauseReason === 'blocked', 'both to pause');
    down = false;
    for (const { id } of runs) expect((await runEnded(h, id)).run.outcome).toBe('idle');
  });
});

describe('bringing a team back', () => {
  const FOLLOW_UP = 'Jeffrey has brought the team back';
  async function finished(after: Brain) {
    h = await harness({ brain: (request) => (said(request).includes(FOLLOW_UP) ? after(request) : teamBrain(request)) });
    const conn = await h.addConnection('Fake');
    const { id } = await start([await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)]);
    const first = await runEnded(h, id);
    expect(first.run.outcome).toBe('handoff');
    return { id, first, conn };
  }

  it('answers a question on the same board, and the handoff stands', async () => {
    const { id, first } = await finished((request) => ({ toolCalls: callsMade(request).length ? [finish('wait')] : [call('post_message', { body: 'Because it is simple.', mentions: ['Jeffrey'] }), finish('wait')] }));
    const calls = h!.fake.requests.length;
    await h!.api('POST', `/runs/${id}/reassemble`, { body: 'Why this way?', mentions: ['Ada'], maxCalls: 10 });
    const ended = await runEnded(h!, id);
    expect(ended.run.outcome).toBe('handoff');
    expect(ended.run.reason).toMatch(/changed no files, so handoff #\d+ stands/);
    expect(ended.posts.slice(first.posts.length).map((post: any) => [post.author, post.body])).toEqual([['Jeffrey', 'Why this way?'], ['Ada', 'Because it is simple.']]);
    // Only the agent who was asked did anything, and it knew what had happened.
    const asked = h!.fake.requests.slice(calls);
    expect(new Set(asked.map((request) => agentName(request)))).toEqual(new Set(['Ada']));
    const told = String(asked[0]!.messages[1]!.content);
    expect(told).toContain('index.html: created by');
    expect(told).toContain(first.posts[0].body.split('\n')[0]);
    expect(told).toMatch(/What you did:\n- Turn 1: /);
    expect(ended.run.limits.maxCalls).toBe(first.run.callsUsed + 10);
    expect(ended.run.callsUsed).toBe(first.run.callsUsed + asked.length);
  });

  it('works on after a restart of the app, and a change needs a new handoff', async () => {
    const { id } = await finished(() => ({ toolCalls: [] }));
    const { dataDir, folder } = h!;
    await h!.app.close();
    const old = h!.fake;
    h = await harness({ dataDir, folder, brain: (request) => {
      if (said(request).includes('HANDOFF REVIEW')) return { toolCalls: [finish('approve_handoff')] };
      if (agentName(request) !== 'Ada') return { toolCalls: [finish('wait')] };
      return { toolCalls: callsMade(request).length ? [finish('wait')] : [write('extra.txt'), finish('propose_handoff', { handoff: 'Added it.' })] };
    } });
    await old.close();
    const [conn] = await h.api('GET', '/connections');
    await h.api('PATCH', `/connections/${conn.id}`, { baseUrl: h.fake.baseUrl });
    await h.api('POST', `/runs/${id}/reassemble`, { body: 'Add an extra file.' });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('handoff');
    expect(ended.handoffs[0]).toMatchObject({ body: 'Added it.', status: 'accepted' });
    expect(ended.files.map((file: any) => file.path)).toContain('extra.txt');
  });

  it('leaves out an agent whose model is gone, and refuses what cannot work', async () => {
    const { id, conn } = await finished(() => ({ toolCalls: [finish('wait')] }));
    await expect(h!.api('POST', `/runs/${id}/reassemble`, { body: ' ' })).rejects.toThrow(/needs a body/);
    expect((await state(id)).run).toMatchObject({ status: 'ended', outcome: 'handoff' });
    h!.app.db.run("UPDATE run_agents SET model = 'gone' WHERE run_id = ? AND name = 'Bo'", id);
    await expect(h!.api('POST', `/runs/${id}/reassemble`, { body: 'Hi', mentions: ['Bo'] })).rejects.toThrow(/not enabled/);
    const calls = h!.fake.requests.length;
    await h!.api('POST', `/runs/${id}/reassemble`, { body: 'Hello all' });
    const ended = await runEnded(h!, id);
    expect(ended.agents.find((agent: any) => agent.name === 'Bo').state).toBe('blocked');
    expect(new Set(h!.fake.requests.slice(calls).map((request) => agentName(request)))).toEqual(new Set(['Ada', 'Cy']));
    await h!.api('PUT', `/connections/${conn}/models`, { model: 'fake-team', enabled: false });
    await expect(h!.api('POST', `/runs/${id}/reassemble`, { body: 'Hi' })).rejects.toThrow(/Nobody on this team/);
  });
});
