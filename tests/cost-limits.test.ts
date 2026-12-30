import { afterEach, describe, expect, it } from 'vitest';
import type { Brain } from '../server/fake-provider.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { busy } from './script.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});

const finish = (action: string) => ({ name: 'finish_turn', arguments: { action } });
const state = (id: string) => h!.api('GET', `/runs/${id}`);
const spent = (current: any) => current.spent.reduce((sum: number, entry: any) => sum + entry.cost, 0);
/** A connection where every call costs a noticeable amount: 1000 dollars per million tokens. */
async function dear() {
  const conn = await h!.addConnection('Fake', { capNoMore: 5000, capStop: 6000 });
  await h!.api('PUT', `/connections/${conn}/models`, { model: 'fake-team', inputRate: 1000, outputRate: 1000 });
  return conn;
}
const pausedAt = (id: string, reason: string) => h!.waitFor(async () => {
  const current = await state(id);
  return current.run.pauseReason === reason && current.run.inFlight === 0 ? current : null;
}, `a pause for ${reason}`);

describe('cost limits on a run', () => {
  it('sends nothing new past the soft limit, lets the call under way finish, and goes on once it is raised', async () => {
    const brain: Brain = () => ({ toolCalls: [busy, finish('continue')] });
    h = await harness({ brain });
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', await dear())], folder: h.folder, costSoft: 0.01 });
    const paused = await pausedAt(id, 'limit_cost');
    expect(h.fake.requests).toHaveLength(1);
    expect(paused.run.reason).toMatch(/soft cost limit/);
    expect(paused.agents[0].turns).toBe(1);
    expect(spent(paused)).toBeGreaterThan(0.01);
    expect((await h.api('GET', '/runs')).runs[0].spent).toEqual(paused.spent);

    await expect(h.api('POST', `/runs/${id}/resume`)).rejects.toThrow(/Raise the cost limit/);
    await h.api('POST', `/runs/${id}/limits`, { costSoft: spent(paused) + 0.01 });
    await h.api('POST', `/runs/${id}/resume`);
    await h.waitFor(() => h!.fake.requests.length === 2, 'one more call');
    await pausedAt(id, 'limit_cost');
    expect(h.fake.requests).toHaveLength(2);
    await h.api('POST', `/runs/${id}/stop`);
    expect((await state(id)).run).toMatchObject({ outcome: 'limit', reason: expect.stringMatching(/soft cost limit/) });
  });

  it('cancels calls under way at the hard limit, without telling the team that an agent is gone', async () => {
    let calls = 0;
    const brain: Brain = () => (calls++ === 0 ? { delayMs: 20_000, toolCalls: [finish('wait')] } : { toolCalls: [finish('wait')] });
    h = await harness({ brain });
    const conn = await dear();
    const started = Date.now();
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', conn)], folder: h.folder });
    await h.waitFor(() => calls === 1, 'the call');
    // A lowered limit holds at once.
    await h.api('POST', `/runs/${id}/limits`, { costHard: 0.01 });
    const paused = await pausedAt(id, 'limit_cost');
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(paused.run.reason).toMatch(/hard cost limit/);
    expect(paused.agents[0].state).toBe('ready');
    expect(paused.posts).toHaveLength(0);
    await h.api('POST', `/runs/${id}/limits`, { costHard: 0 });
    await h.api('POST', `/runs/${id}/resume`);
    expect((await runEnded(h, id)).run.outcome).toBe('idle');
    expect(calls).toBe(2);
  });

  it('does not hold up a run whose last call crosses the soft limit', async () => {
    h = await harness({ brain: () => ({ toolCalls: [finish('wait')] }) });
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds: [await h.addAgent('Ada', await dear())], folder: h.folder, costSoft: 0.01 });
    const ended = await runEnded(h, id);
    expect(ended.run.outcome).toBe('idle');

    // A report card would be one more call.
    await h.api('POST', `/runs/${id}/cards`);
    const asked = await h.waitFor(async () => { const now = await state(id); return now.cards[0] && now.cards[0].status !== 'asking' ? now : null; }, 'the card');
    expect(asked.cards[0]).toMatchObject({ status: 'unable', detail: expect.stringMatching(/cost limit/) });
    expect(h.fake.requests).toHaveLength(1);

    // Brought back, it needs to be told what more it may cost.
    await expect(h.api('POST', `/runs/${id}/reassemble`, { body: 'Again.' })).rejects.toThrow(/used up its cost limit/);
    expect((await state(id)).run.status).toBe('ended');
    await h.api('POST', `/runs/${id}/reassemble`, { body: 'Again.', costSoft: 50, costHard: 60 });
    const again = await runEnded(h, id);
    expect(again.run.limits.costSoft).toBeCloseTo(spent(ended) + 50, 3);
    expect(again.run.limits.costHard).toBeCloseTo(spent(ended) + 60, 3);
  });

  it('refuses a hard limit below the soft one, and has none unless asked', async () => {
    h = await harness({ brain: () => ({ toolCalls: [finish('wait')] }) });
    const agentIds = [await h.addAgent('Ada', await dear())];
    await expect(h.api('POST', '/runs', { directive: 'Work.', agentIds, folder: h.folder, costSoft: 5, costHard: 4 })).rejects.toThrow(/may not be lower/);
    const { id } = await h.api('POST', '/runs', { directive: 'Work.', agentIds, folder: h.folder });
    expect((await runEnded(h, id)).run.limits).toMatchObject({ costSoft: 0, costHard: 0 });
  });
});
