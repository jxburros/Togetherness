import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Db, newId } from '../server/db.js';
import { startApp } from '../server/app.js';
import { agentName, callsMade, teamBrain, turnStart, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const briefingOf = (request: FakeRequest) => request.messages[turnStart(request)]?.content ?? '';
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const state = (runId: string) => h!.api('GET', `/runs/${runId}`);
const post = (body: string, extra: Record<string, unknown> = {}) => ({ name: 'post_message', arguments: { body, ...extra } });
const finish = (action: string, extra: Record<string, unknown> = {}) => ({ name: 'finish_turn', arguments: { action, ...extra } });

describe('notifications', () => {
  it('delivers an addressed reply by the next turn, with the thread and file reference', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      const briefing = briefingOf(request);
      const ever = callsMade(request);
      if (me === 'Ada' && ever.length === 0) return { toolCalls: [post('Bo, which file holds the notes?', { mentions: ['Bo'] }), finish('wait')] };
      if (me === 'Bo' && briefing.includes('You were mentioned') && !ever.includes('post_message')) {
        const id = Number(/#(\d+) Ada/.exec(briefing)?.[1]);
        return { toolCalls: [post('They are in notes.md.', { reply_to: id, files: ['notes.md'] }), finish('wait')] };
      }
      return { toolCalls: [finish('wait')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Talk.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)], folder: h.folder });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('idle');

    const adaBriefings = h.fake.requests.filter((request) => agentName(request) === 'Ada').map(briefingOf);
    const delivered = adaBriefings.find((text) => text.includes('Reply in your thread'));
    expect(delivered).toBeDefined();
    expect(delivered).toContain('They are in notes.md.');
    expect(delivered).toMatch(/#\d+ Bo \(reply to #\d+, thread #\d+\)/);
    expect(delivered).toContain('[files: notes.md]');
    // The agents' private context stays private: Bo never sees Ada's system prompt or transcript.
    const boSystem = h.fake.requests.find((request) => agentName(request) === 'Bo')!.messages[0]!.content!;
    expect(boSystem).toContain('You are Bo');
    expect(boSystem).not.toContain('You are Ada');
  });
});

describe('live usage', () => {
  it('shows the streamed app count before the final response and the provider report afterwards', async () => {
    const brain: Brain = () => ({ text: 'thinking out loud '.repeat(40), chunkDelayMs: 25, toolCalls: [finish('wait')] });
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn)], folder: h.folder });
    const during = await h.waitFor(async () => {
      const current = await state(id);
      const usage = current.usage[0]?.usage;
      return usage && usage.inFlight === 1 && usage.app.output > 20 ? current : null;
    }, 'streamed output to be counted while in flight');
    expect(during.usage[0].usage.provider.requestsReported).toBe(0);
    expect(during.usage[0].usage.app.estimated).toBe(true);
    const midCount = during.usage[0].usage.app.output;
    const ended = await runEnded(h, id);
    const final = ended.usage[0].usage;
    expect(final.app.output).toBeGreaterThan(midCount);
    expect(final.provider.requestsReported).toBe(1);
    // After reconciliation the cap tally is the provider's figure, not the sum of both readings.
    expect(final.capTally).toBeCloseTo(final.provider.cost);
    expect(ended.agents[0]).toMatchObject({ turns: 1, calls: 1 });
  });
});

describe('Global Stop Now', () => {
  it('prevents further dispatch, edits and posts, and keeps committed work', async () => {
    let seen = 0;
    const brain: Brain = (request) => {
      seen += 1;
      const me = agentName(request);
      if (seen === 1) return { toolCalls: [{ name: 'write_file', arguments: { path: 'first.txt', content: 'committed' } }, post(`${me} committed first.txt`), finish('continue')] };
      return { delayMs: 500, toolCalls: [{ name: 'write_file', arguments: { path: `late-${seen}.txt`, content: 'late' } }, post('late post'), finish('continue')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
    const agents = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: agents, folder: h.folder });
    await h.waitFor(() => fs.existsSync(path.join(h!.folder, 'first.txt')) && seen >= 2, 'first commit and a second request in flight');
    const before = await state(id);
    expect(before.run.inFlight).toBe(1);
    expect(before.run.queued).toBeGreaterThanOrEqual(1);

    await h.api('POST', `/runs/${id}/stop`);
    const requestsAtStop = seen;
    await sleep(900);

    const after = await state(id);
    expect(after.run.status).toBe('ended');
    expect(after.run.outcome).toBe('stopped');
    expect(seen).toBe(requestsAtStop);
    expect(fs.readdirSync(h.folder)).toEqual(['first.txt']);
    expect(after.posts.map((entry: any) => entry.body)).toEqual([before.posts[0].body]);
    expect(after.files.map((file: any) => file.path)).toEqual(['first.txt']);
    expect(after.usage[0].usage.requests).toBeGreaterThanOrEqual(2);
    const statuses = h.app.db.all<{ status: string }>('SELECT status FROM requests WHERE run_id = ?', id).map((row) => row.status);
    expect(statuses).toContain('canceled');
    expect(statuses).not.toContain('in_flight');
    await expect(h.api('POST', `/runs/${id}/posts`, { body: 'too late' })).rejects.toThrow();
  });
});

describe('provider caps', () => {
  it('No More Requests blocks new calls on that connection, lets current work finish, and leaves others eligible', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      const count = callsMade(request).filter((name) => name === 'post_message').length;
      // 600,000 input tokens at 1 per million is 0.60 per call.
      return { usage: { prompt_tokens: 600_000, completion_tokens: 0 }, toolCalls: [post(`${me} step ${count + 1}`, { mentions: [] }), finish('continue')] };
    };
    h = await harness({ brain });
    const capped = await h.addConnection('Capped', { capNoMore: 1, capStop: 50 });
    const roomy = await h.addConnection('Roomy', { capNoMore: 500, capStop: 500 });
    const agents = [await h.addAgent('Ada', capped), await h.addAgent('Bo', roomy)];
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: agents, folder: h.folder, maxCalls: 9 });
    const paused = await h.waitFor(async () => {
      const current = await state(id);
      return current.run.status === 'paused' ? current : null;
    }, 'limit pause');

    const ada = paused.agents.find((agent: any) => agent.name === 'Ada');
    expect(ada.state).toBe('blocked');
    expect(ada.detail).toMatch(/No More Requests/);
    // The call that crossed the cap was allowed to finish and publish.
    expect(paused.posts.filter((entry: any) => entry.author === 'Ada').map((entry: any) => entry.body)).toEqual(['Ada step 1', 'Ada step 2']);
    expect(paused.posts.filter((entry: any) => entry.author === 'Bo').length).toBe(7);
    expect(paused.run.pauseReason).toBe('limit_calls');
    const cap = paused.connections.find((connection: any) => connection.name === 'Capped').cap;
    expect(cap).toMatchObject({ noMore: true, stop: false });

    // Archive & Reset makes the connection eligible again, with both caps intact.
    await h.api('POST', `/connections/${capped}/archive`);
    await h.api('POST', `/runs/${id}/limits`, { maxCalls: 11 });
    await h.api('POST', `/runs/${id}/resume`);
    const again = await h.waitFor(async () => {
      const current = await state(id);
      return current.run.status === 'paused' ? current : null;
    }, 'second limit pause');
    expect(again.posts.filter((entry: any) => entry.author === 'Ada').length).toBeGreaterThan(2);
    const connections = await h.api<any[]>('GET', '/connections');
    const view = connections.find((connection) => connection.id === capped);
    expect(view.capNoMore).toBe(1);
    expect(view.usage.archived).toHaveLength(1);
    expect(view.usage.archived[0].capTally).toBeCloseTo(1.2);
    await h.api('POST', `/runs/${id}/stop`);
    expect((await state(id)).run.outcome).toBe('limit');
  });

  it('Provider Stop Now cancels in-flight requests on that connection and fences off what they would have done', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      if (me === 'Ada') return { usage: { prompt_tokens: 3_000_000, completion_tokens: 0 }, toolCalls: [post('Ada finished an expensive call'), finish('wait')] };
      if (me === 'Bo') return { delayMs: 600, toolCalls: [{ name: 'write_file', arguments: { path: 'late.txt', content: 'should never land' } }, post('Bo late post'), finish('wait')] };
      const count = callsMade(request).filter((name) => name === 'post_message').length;
      return { delayMs: 150, toolCalls: count < 3 ? [post(`Cy step ${count + 1}`, { mentions: [] }), finish('continue')] : [finish('wait')] };
    };
    h = await harness({ brain });
    const capped = await h.addConnection('Capped', { capNoMore: 1, capStop: 2, maxConcurrent: 2 });
    const other = await h.addConnection('Other');
    const agents = [await h.addAgent('Ada', capped), await h.addAgent('Bo', capped), await h.addAgent('Cy', other)];
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: agents, folder: h.folder });
    const paused = await h.waitFor(async () => {
      const current = await state(id);
      return current.run.status === 'paused' ? current : null;
    }, 'blocked pause');
    await sleep(700);

    expect(paused.run.pauseReason).toBe('blocked');
    expect(fs.existsSync(path.join(h.folder, 'late.txt'))).toBe(false);
    const bodies = (await state(id)).posts.map((entry: any) => entry.body);
    expect(bodies).toContain('Ada finished an expensive call');
    expect(bodies).not.toContain('Bo late post');
    expect(bodies.filter((body: string) => body.startsWith('Cy step')).length).toBe(3);
    const bo = h.app.db.get<{ status: string }>("SELECT status FROM requests WHERE run_id = ? AND agent_name = 'Bo'", id);
    expect(bo?.status).toBe('canceled');
    expect(paused.agents.find((agent: any) => agent.name === 'Bo').state).toBe('blocked');
    expect(paused.connections.find((connection: any) => connection.name === 'Capped').cap).toMatchObject({ noMore: true, stop: true });
    expect(paused.connections.find((connection: any) => connection.name === 'Other').cap).toMatchObject({ noMore: false, stop: false });
    await h.api('POST', `/runs/${id}/stop`);
    const ended = await state(id);
    expect(ended.run.outcome).toBe('blocked');
    expect(ended.run.reason).toMatch(/Capped/);
  });
});

describe('pause and limits', () => {
  it('pauses at the call limit, refuses to resume until it is raised, then continues', async () => {
    const brain: Brain = (request) => ({ toolCalls: [post(`${agentName(request)} working`, { mentions: [] }), finish('continue')] });
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const agents = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: agents, folder: h.folder, maxCalls: 3 });
    const paused = await h.waitFor(async () => {
      const current = await state(id);
      return current.run.status === 'paused' && current.run.inFlight === 0 ? current : null;
    }, 'limit pause');
    expect(paused.run).toMatchObject({ pauseReason: 'limit_calls', callsUsed: 3 });
    expect(h.fake.requests).toHaveLength(3);
    await expect(h.api('POST', `/runs/${id}/resume`)).rejects.toThrow(/Raise the call limit/);
    await h.api('POST', `/runs/${id}/limits`, { maxCalls: 6 });
    await h.api('POST', `/runs/${id}/resume`);
    await h.waitFor(async () => (await state(id)).run.status === 'paused' && h!.fake.requests.length === 6, 'second pause');
    expect((await state(id)).run.callsUsed).toBe(6);
    await h.api('POST', `/runs/${id}/stop`);
    const ended = await state(id);
    expect(ended.run.outcome).toBe('limit');
    expect(ended.run.reason).toMatch(/model-call limit/);
  });

  it('Pause holds new calls while in-flight calls settle, and Resume continues', async () => {
    const brain: Brain = (request) => ({ delayMs: 120, toolCalls: [post(`${agentName(request)} working`, { mentions: [] }), finish('continue')] });
    h = await harness({ brain });
    const conn = await h.addConnection('Fake', { maxConcurrent: 1 });
    const agents = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: agents, folder: h.folder });
    await h.waitFor(() => h!.fake.requests.length >= 1, 'first request');
    await h.api('POST', `/runs/${id}/pause`);
    await sleep(500);
    const paused = await state(id);
    expect(paused.run).toMatchObject({ status: 'paused', pauseReason: 'user', inFlight: 0 });
    // The call that was in flight finished and its post was published; nothing new was dispatched.
    expect(h.fake.requests).toHaveLength(1);
    expect(paused.posts).toHaveLength(1);
    const pausedClock = paused.run.activeMs;
    await sleep(200);
    expect((await state(id)).run.activeMs).toBe(pausedClock);
    await h.api('POST', `/runs/${id}/resume`);
    await h.waitFor(() => h!.fake.requests.length >= 3, 'more requests after resume');
    await h.api('POST', `/runs/${id}/stop`);
  });

  it('lets Jeffrey redirect the team from the board', async () => {
    const brain: Brain = (request) => {
      const briefing = briefingOf(request);
      if (briefing.includes('Message from Jeffrey') && briefing.includes('switch to plan B')) return { toolCalls: [post(`${agentName(request)}: switching to plan B`, { mentions: [] }), finish('wait')] };
      return { delayMs: 60, toolCalls: [finish('continue')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)], folder: h.folder });
    await h.api('POST', `/runs/${id}/posts`, { body: 'Please switch to plan B.' });
    await h.waitFor(async () => (await state(id)).posts.filter((entry: any) => entry.body.includes('switching to plan B')).length === 2, 'both agents to react');
    await h.api('POST', `/runs/${id}/stop`);
  });
});

describe('handoff review', () => {
  it('returns to work on a concrete objection and finishes on the next clean review', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      const briefing = briefingOf(request);
      const ever = callsMade(request);
      const thisTurn = callsMade(request, turnStart(request));
      if (me === 'Bo') {
        if (briefing.includes('HANDOFF REVIEW')) {
          const readmeExists = fs.existsSync(path.join(h!.folder, 'README.md'));
          return { toolCalls: [readmeExists ? finish('approve_handoff') : finish('object_to_handoff', { issue: 'README.md is missing.' })] };
        }
        return { toolCalls: [finish('wait')] };
      }
      if (briefing.includes('returned to work') && !ever.includes('write_file')) {
        return { toolCalls: [{ name: 'write_file', arguments: { path: 'README.md', content: '# Done\n' } }, finish('propose_handoff', { handoff: 'Second handoff, with README.' })] };
      }
      if (!thisTurn.length && ever.length === 0) return { toolCalls: [finish('propose_handoff', { handoff: 'First handoff.', outstanding: ['README'] })] };
      return { toolCalls: [finish('wait')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)], folder: h.folder });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('handoff');
    expect(ended.handoffs.map((handoff: any) => handoff.status)).toEqual(['accepted', 'objected']);
    expect(ended.handoffs[1].reviews[0]).toMatchObject({ name: 'Bo', verdict: 'object', issue: 'README.md is missing.' });
    expect(ended.handoffs[0].body).toBe('Second handoff, with README.');
    expect(ended.unresolved).toEqual([]);
  });

  it('preserves the latest handoff and its outstanding work when the run ends at a limit', async () => {
    const brain: Brain = (request) => {
      const me = agentName(request);
      if (me === 'Ada' && callsMade(request).length === 0) return { toolCalls: [finish('propose_handoff', { handoff: 'Partly done.', outstanding: ['Write the README'] })] };
      if (briefingOf(request).includes('HANDOFF REVIEW')) return { toolCalls: [finish('object_to_handoff', { issue: 'Nothing was built.' })] };
      return { toolCalls: [post(`${me} still working`, { mentions: [] }), finish('continue')] };
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)], folder: h.folder, maxCalls: 6 });
    await h.waitFor(async () => (await state(id)).run.status === 'paused', 'limit pause');
    await h.api('POST', `/runs/${id}/stop`);
    const ended = await state(id);
    expect(ended.run.outcome).toBe('limit');
    expect(ended.handoffs[0]).toMatchObject({ body: 'Partly done.', status: 'objected' });
    expect(ended.unresolved).toEqual([
      'Listed as outstanding in handoff #1: Write the README',
      'Objection from Bo on handoff #1: Nothing was built.',
    ]);
  });
});

describe('managed and local together', () => {
  it('runs a local prompt-JSON agent on the same board and folder tools as managed agents', async () => {
    h = await harness();
    const managed = await h.addConnection('Managed');
    const local = (await h.api<{ id: string; kind: string; resolvedToolMode: string }>('POST', '/connections', {
      name: 'Local', provider: 'lmstudio', baseUrl: h.fake.baseUrl, capNoMore: 1, capStop: 1,
    }));
    expect(local).toMatchObject({ kind: 'local', resolvedToolMode: 'promptJson' });
    await h.api('PUT', `/connections/${local.id}/models`, { model: 'fake-team' });
    const cy = (await h.api<{ id: string }>('POST', '/agents', { name: 'Cy', connectionId: local.id, model: 'fake-team', instructions: '' })).id;
    const { id } = await h.api('POST', '/runs', { directive: 'Build it.', agentIds: [await h.addAgent('Ada', managed), await h.addAgent('Bo', managed), cy], folder: h.folder });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('handoff');
    expect(ended.posts.some((entry: any) => entry.author === 'Cy')).toBe(true);
    expect(ended.files.some((file: any) => file.changes.some((change: any) => change.agent_name === 'Cy'))).toBe(true);
    const localUsage = ended.usage.find((entry: any) => entry.connectionName === 'Local');
    expect(localUsage.usage.requests).toBeGreaterThan(0);
    expect(localUsage.usage.capTally).toBe(0);
    // The local agent's requests carried no provider tool definitions.
    expect(h.fake.requests.filter((request) => agentName(request) === 'Cy').every((request) => !request.tools)).toBe(true);
    expect(h.fake.requests.filter((request) => agentName(request) === 'Ada').every((request) => Array.isArray(request.tools))).toBe(true);
  });
});

describe('provider failures', () => {
  it('retries a transient failure within the limits and counts the retry as a model call', async () => {
    let failures = 1;
    const brain: Brain = (request) => {
      if (failures > 0) {
        failures -= 1;
        return { status: 503 };
      }
      return teamBrain(request);
    };
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds: [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)], folder: h.folder });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('handoff');
    // The failed attempt and its retry are both counted.
    expect(ended.run.callsUsed).toBe(h.fake.requests.length);
    expect(ended.usage[0].usage.requests).toBe(h.fake.requests.length);
    expect(ended.activity.some((entry: any) => /retrying/.test(entry.summary))).toBe(true);
  });

  it('records a provider that stays unavailable and lets the other agents continue', async () => {
    const brain: Brain = (request) => {
      if (request.model === 'broken') return { status: 500 };
      const count = callsMade(request).filter((name) => name === 'post_message').length;
      return count < 2 ? { toolCalls: [post(`Bo step ${count + 1}`, { mentions: [] }), finish('continue')] } : { toolCalls: [finish('wait')] };
    };
    h = await harness({ brain });
    const down = await h.addConnection('Down');
    await h.api('PUT', `/connections/${down}/models`, { model: 'broken', inputRate: 1, outputRate: 1 });
    const up = await h.addConnection('Up');
    const ada = (await h.api<{ id: string }>('POST', '/agents', { name: 'Ada', connectionId: down, model: 'broken', instructions: '' })).id;
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [ada, await h.addAgent('Bo', up)], folder: h.folder });
    const paused = await h.waitFor(async () => {
      const current = await state(id);
      return current.run.status === 'paused' ? current : null;
    }, 'blocked pause');
    expect(paused.run.pauseReason).toBe('blocked');
    expect(paused.agents.find((agent: any) => agent.name === 'Ada')).toMatchObject({ state: 'blocked' });
    expect(paused.agents.find((agent: any) => agent.name === 'Ada').detail).toMatch(/Down failed/);
    expect(paused.posts.filter((entry: any) => entry.author === 'Bo')).toHaveLength(2);
    // One call plus two retries for Ada.
    expect(h.fake.requests.filter((request) => request.model === 'broken')).toHaveLength(3);
  });
});

describe('restart recovery', () => {
  it('marks a run that was in progress as interrupted and keeps its board, ledger and original files', async () => {
    const dataDir = tempDir('data');
    const folder = tempDir('work');
    fs.writeFileSync(path.join(folder, 'notes.txt'), 'changed by the run');
    // The state a crashed process leaves behind.
    const db = new Db(path.join(dataDir, 'togetherness.sqlite'));
    const runId = newId('run');
    db.run("INSERT INTO connections (id, name, provider, kind, cap_no_more, cap_stop, cycle_id, created_at) VALUES ('c1', 'Conn', 'custom', 'managed', 5, 6, 'cy1', 1)");
    db.run("INSERT INTO cycles (id, connection_id, started_at) VALUES ('cy1', 'c1', 1)");
    db.run("INSERT INTO runs (id, directive, folder, status, max_calls, max_minutes, turn_steps, calls_used, started_at) VALUES (?, 'Do it', ?, 'running', 10, 10, 8, 2, 1)", runId, folder);
    db.run("INSERT INTO run_agents (run_id, agent_id, position, name, connection_id, connection_name, model, instructions, state) VALUES (?, 'a1', 0, 'Ada', 'c1', 'Conn', 'm', '', 'working')", runId);
    db.run("INSERT INTO posts (run_id, author_id, author_name, body, created_at) VALUES (?, 'a1', 'Ada', 'hello from before the crash', 1)", runId);
    db.run("INSERT INTO requests (id, connection_id, cycle_id, run_id, agent_name, model, status, started_at, app_input, app_output, rate_input, rate_output) VALUES ('r1', 'c1', 'cy1', ?, 'Ada', 'm', 'in_flight', 1, 1000000, 500000, 1, 2)", runId);
    db.run("INSERT INTO file_originals (run_id, path, existed, content, hash, last_hash) VALUES (?, 'notes.txt', 1, 'the original', 'x', (SELECT 'placeholder'))", runId);
    db.close();

    const app = await startApp({ dataDir, port: 0, webDir: null });
    try {
      expect(app.recovered).toBe(1);
      const view = app.runs.state(runId);
      expect(view.run).toMatchObject({ status: 'ended', outcome: 'interrupted' });
      expect(view.run.reason).toMatch(/restarted/);
      expect(app.runs.activeRuns()).toEqual([]);
      expect(view.posts[0]?.body).toBe('hello from before the crash');
      // The interrupted request keeps its latest tally and can still be reconciled.
      expect(view.usage[0]?.usage).toMatchObject({ requests: 1, inFlight: 0 });
      expect(view.usage[0]?.usage.capTally).toBeCloseTo(2);
      app.ledger.reconcile('r1', { inputTokens: 1_000_000, outputTokens: 0, estimated: false });
      expect(app.ledger.tally('c1')).toBeCloseTo(1);
      // Original file revisions survive, so the change can still be undone.
      expect(app.runs.files(runId)[0]).toMatchObject({ path: 'notes.txt', original: 'the original' });
      expect(app.runs.restore(runId, null, true)[0]?.status).toBe('restored');
      expect(fs.readFileSync(path.join(folder, 'notes.txt'), 'utf8')).toBe('the original');
    } finally {
      await app.close();
    }
  });
});

describe('local-only API', () => {
  const request = (port: number, options: http.RequestOptions, body?: string) => new Promise<number>((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, ...options }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on('error', reject);
    req.end(body);
  });

  it('refuses foreign hosts, cross-site origins and non-JSON writes, and never returns a key', async () => {
    h = await harness();
    const port = h.app.port;
    expect(await request(port, { path: '/api/meta', headers: { Host: 'evil.example' } })).toBe(403);
    expect(await request(port, { path: '/api/meta', headers: { Host: `127.0.0.1:${port}` } })).toBe(200);
    expect(await request(port, { path: '/api/agents', method: 'POST', headers: { Host: `localhost:${port}`, Origin: 'https://evil.example', 'Content-Type': 'application/json' } }, '{}')).toBe(403);
    expect(await request(port, { path: '/api/agents', method: 'POST', headers: { Host: `localhost:${port}`, 'Content-Type': 'text/plain' } }, '{}')).toBe(415);
    const conn = await h.addConnection('Keyed', { apiKey: 'sk-very-secret-value' });
    const listed = JSON.stringify(await h.api('GET', '/connections'));
    expect(listed).toContain('"hasKey":true');
    expect(listed).not.toContain('sk-very-secret-value');
    expect(conn).toMatch(/^conn_/);
  });

  it('refuses a working folder that overlaps the app data folder, and a folder another run is using', async () => {
    const brain: Brain = () => ({ delayMs: 200, toolCalls: [finish('continue')] });
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    const agent = await h.addAgent('Ada', conn);
    await expect(h.api('POST', '/runs', { directive: 'x', agentIds: [agent], folder: h.dataDir })).rejects.toThrow(/data folder/);
    await expect(h.api('POST', '/runs', { directive: 'x', agentIds: [agent], folder: path.dirname(h.dataDir) })).rejects.toThrow(/data folder/);
    const { id } = await h.api('POST', '/runs', { directive: 'x', agentIds: [agent], folder: h.folder });
    await expect(h.api('POST', '/runs', { directive: 'y', agentIds: [agent], folder: h.folder })).rejects.toThrow(/Another run is working in that folder/);
    await h.api('POST', `/runs/${id}/stop`);
  });
});
