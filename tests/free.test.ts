import { afterEach, describe, expect, it } from 'vitest';
import { stretch } from '../server/free.js';
import { type Brain } from '../server/fake-provider.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { busy } from './script.js';

let h: Harness | undefined;
afterEach(async () => {
  await h?.close();
  h = undefined;
});
const wait = { name: 'finish_turn', arguments: { action: 'wait' } };
const on = { name: 'finish_turn', arguments: { action: 'continue' } };
const brain = (turns: number): Brain => { let n = 0; return () => { n += 1; return { toolCalls: n < turns ? [busy, on] : [wait] }; }; };
const free = { name: 'Free', models: ['fake-team'], period: 'day' };

async function start(turns: number, allowance: Record<string, unknown> | null, run: Record<string, unknown> = {}) {
  h = await harness({ brain: brain(turns) });
  const conn = await h.addConnection('Cloud');
  const local = await h.addConnection('Mine', { kind: 'local' });
  const allowanceId = allowance ? (await h.api('POST', `/connections/${conn}/allowances`, { ...free, ...allowance })).id : null;
  const agent = await h.addAgent('Ada', conn);
  const go = () => h!.api('POST', '/runs', { directive: 'x', agentIds: [agent], folder: h!.folder, ...run, ...(run.fallback === 'local' ? { fallback: { connectionId: local, model: 'fake-team' } } : {}) });
  const model = async () => (await h!.api<any[]>('GET', '/connections')).find((one) => one.id === conn).models[0].free;
  return { conn, local, agent, allowanceId, go, model };
}
const rows = () => h!.app.db.all<{ free: string | null; free_share: number; connection_id: string; status: string }>('SELECT * FROM requests ORDER BY rowid');
const state = (id: string) => h!.api('GET', `/runs/${id}`);

describe('when free usage starts again', () => {
  it('follows the days and months of its own zone, also when the clocks change', () => {
    const at = Date.UTC(2026, 11, 25, 5);
    expect(stretch('day', 'UTC', at)).toEqual({ from: Date.UTC(2026, 11, 25), until: Date.UTC(2026, 11, 26) });
    expect(stretch('day', 'America/Los_Angeles', at)).toEqual({ from: Date.UTC(2026, 11, 24, 8), until: Date.UTC(2026, 11, 25, 8) });
    expect(stretch('month', 'UTC', at)).toEqual({ from: Date.UTC(2026, 11, 1), until: Date.UTC(2027, 0, 1) });
    const spring = stretch('day', 'America/Los_Angeles', Date.UTC(2026, 2, 8, 20));
    expect(spring.until! - spring.from).toBe(23 * 3_600_000);
  });
});

describe('free usage', () => {
  it('costs nothing while it lasts, then stops the agent, and goes on when it is there again', async () => {
    const { go, model, allowanceId } = await start(6, { requests: 3 });
    const { id } = await go();
    const paused = await h!.waitFor(async () => { const now = await state(id); return now.run.status === 'paused' ? now : null; }, 'the pause');
    expect(paused.run.pauseReason).toBe('blocked');
    expect(paused.agents[0].detail).toMatch(/free usage "Free" on Cloud is used up and starts again at 00:00 UTC/);
    expect(rows().map((row) => [row.free, row.free_share])).toEqual(Array(3).fill([allowanceId, 1]));
    expect(paused.spent.every((entry: any) => entry.cost === 0)).toBe(true);
    expect(await model()).toMatchObject({ kind: 'out', overflow: 'stop', left: 0 });
    await h!.api('PATCH', `/allowances/${allowanceId}`, { requests: 50 });
    const ended = await runEnded(h!, id);
    expect(rows()).toHaveLength(6);
    expect(ended.spent.every((entry: any) => entry.cost === 0)).toBe(true);
    expect(await model()).toMatchObject({ kind: 'left' });
  });

  it('is used first and then paid for, if the allowance or the run says so', async () => {
    for (const [allowance, run] of [[{ requests: 2, overflow: 'pay' }, {}], [{ requests: 2 }, { spending: 'free_first' }]] as const) {
      const { go } = await start(4, allowance, run);
      const ended = await runEnded(h!, (await go()).id);
      expect(rows().map((row) => row.free_share)).toEqual([1, 1, 0, 0]);
      expect(ended.spent[0].cost).toBeGreaterThan(0);
      await h!.close();
      h = undefined;
    }
  });

  it('never pays on a run that may only use what is free, and refuses a model that never is', async () => {
    const { go, conn, allowanceId } = await start(4, { requests: 2, overflow: 'pay' }, { spending: 'free_only' });
    const { id } = await go();
    await h!.waitFor(async () => (await state(id)).run.status === 'paused', 'the pause');
    expect(rows()).toHaveLength(2);
    await h!.api('POST', `/runs/${id}/stop`);
    await h!.api('DELETE', `/allowances/${allowanceId}`);
    await expect(go()).rejects.toThrow(/Ada cannot take part: fake-team on Cloud has no free usage/);
    // At a price of nothing it is always free.
    await h!.api('PUT', `/connections/${conn}/models`, { model: 'fake-team', inputRate: 0, outputRate: 0 });
    await runEnded(h!, (await go()).id);
  });

  it('goes on with another free model, which the run shows', async () => {
    const { go, local, conn } = await start(5, { requests: 2 }, { fallback: 'local' });
    const ended = await runEnded(h!, (await go()).id);
    expect(rows().map((row) => row.connection_id)).toEqual([conn, conn, local, local, local]);
    expect(ended.agents[0]).toMatchObject({ connectionId: conn, movedTo: { connection: 'Mine', model: 'fake-team' } });
    expect(ended.run.callsUsed).toBe(5);
    const { form } = await h!.api('GET', `/runs/${ended.run.id}/setup`);
    expect(JSON.parse(form.fallback)).toEqual({ connectionId: local, model: 'fake-team' });
  });

  it('believes the provider when it says that it is used up sooner', async () => {
    let n = 0;
    h = await harness({ brain: () => { n += 1; return n === 2 ? { status: 429, headers: { 'retry-after': '7200' } } as any : { toolCalls: n < 4 ? [busy, on] : [wait] }; } });
    const conn = await h.addConnection('Cloud');
    await h.api('POST', `/connections/${conn}/allowances`, { ...free, overflow: 'pay' });
    const { id } = await h.api('POST', '/runs', { directive: 'x', agentIds: [await h.addAgent('Ada', conn)], folder: h.folder });
    await runEnded(h, id);
    // The refused call took nothing; those after it are paid for.
    expect(rows().map((row) => [row.status, row.free_share])).toEqual([['done', 1], ['error', 0], ['done', 0], ['done', 0]]);
    expect((await h.api<any[]>('GET', '/connections'))[0].models[0].free).toMatchObject({ kind: 'out', told: true, left: 0 });
  });

  it('counts tokens, worth and what is kept back, and does not begin a call that will not fit', async () => {
    const { go, model, allowanceId, conn } = await start(2, { tokens: 1_000_000, reserve: 0.5 });
    await runEnded(h!, (await go()).id);
    const used = h!.app.ledger.free.used(h!.app.ledger.free.on(conn)[0]!, 'fake-team');
    expect(used.requests).toBe(2);
    expect(used.tokens).toBeGreaterThan(0);
    // At 1 and 2 dollars a million, it is worth between its tokens at either.
    expect(used.value * 1e6).toBeGreaterThan(used.tokens);
    expect((await model()).left).toBeCloseTo(1 - used.tokens / 500_000, 5);
    await h!.api('PATCH', `/allowances/${allowanceId}`, { tokens: null, value: used.value });
    expect(await model()).toMatchObject({ kind: 'out' });
    await h!.api('PATCH', `/allowances/${allowanceId}`, { value: 10, reserve: 0 });
    expect(await model()).toMatchObject({ kind: 'left' });
    await h!.api('POST', `/allowances/${allowanceId}/mark`, { out: true });
    expect(await model()).toMatchObject({ kind: 'out', told: true });
  });

  it('counts a call that runs past the end as paid for in full', async () => {
    const { conn, allowanceId } = await start(1, { tokens: 1500, overflow: 'pay' });
    const { ledger, db } = h!.app;
    const verdict = ledger.free.next(conn, 'fake-team', 'as_set', 100);
    expect(verdict).toMatchObject({ pay: false, allowance: { id: allowanceId } });
    const id = ledger.begin({ connectionId: conn, model: 'fake-team', inputTokens: 100, free: (verdict as any).allowance });
    ledger.reconcile(id, { inputTokens: 1000, outputTokens: 2000 } as any);
    ledger.finish(id, 'done');
    expect(db.get<{ free_share: number }>('SELECT free_share FROM requests WHERE id = ?', id)!.free_share).toBe(0);
    expect(ledger.tally(conn)).toBeCloseTo(0.005);
    expect(ledger.free.next(conn, 'fake-team', 'as_set')).toEqual({ pay: true });
  });

  it('keeps to the calls a minute that are free', async () => {
    const { conn } = await start(1, { requests: 100, perMinute: 2 });
    const { free: usage } = h!.app.ledger;
    usage.sent(conn, 'fake-team', 1000);
    expect(usage.wait(conn, 'fake-team', 1500)).toBe(0);
    usage.sent(conn, 'fake-team', 2000);
    expect(usage.wait(conn, 'fake-team', 3000)).toBe(58_000);
    expect(usage.wait(conn, 'fake-team', 61_500)).toBe(0);
  });

  it('refuses what makes no sense', async () => {
    const { conn } = await start(1, { requests: 5 });
    const add = (body: Record<string, unknown>) => h!.api('POST', `/connections/${conn}/allowances`, { ...free, ...body });
    await expect(add({ requests: 5 })).rejects.toThrow(/already has/);
    await expect(add({ models: ['nope'] })).rejects.toThrow(/not on this connection/);
    await h!.api('PUT', `/connections/${conn}/models`, { model: 'other' });
    for (const [body, why] of [[{ requests: -1 }, /above zero/], [{ zone: 'Mars' }, /time zone/], [{ reserve: 1 }, /90 percent/], [{ value: 1 }, /needs a price/], [{ name: '' }, /name/]] as const) await expect(add({ models: ['other'], ...body })).rejects.toThrow(why);
    // Free and never paid, so it needs no price.
    await add({ models: ['other'], requests: 5 });
    expect((await h!.api<any[]>('GET', '/connections'))[0].models.find((model: any) => model.model === 'other')).toMatchObject({ runnable: true, free: { kind: 'left' } });
  });
});

describe('NVIDIA, which has no prices', () => {
  const connect = (extra: Record<string, unknown> = {}) => h!.api('POST', '/connections', { name: 'NV', provider: 'nvidia', apiKey: 'k', capNoMore: 5, capStop: 6, ...extra });
  const view = async (id: string) => (await h!.api<any[]>('GET', '/connections')).find((one) => one.id === id);
  const add = (id: string, model: string, extra: Record<string, unknown> = {}) => h!.api('PUT', `/connections/${id}/models`, { model, ...extra });

  it('has models that are free from the start, all within one number of calls a minute', async () => {
    h = await harness();
    const { id } = await connect();
    await add(id, 'nvidia/one');
    await add(id, 'nvidia/two');
    let now = await view(id);
    expect(now.models).toMatchObject([{ runnable: true, inputRate: null, free: { kind: 'left' } }, { runnable: true, free: { kind: 'left' } }]);
    expect(now.allowances).toMatchObject([{ name: 'Free endpoints', models: ['nvidia/one', 'nvidia/two'], shared: true, perMinute: 40, requests: null, overflow: 'stop' }]);
    expect(now.freeOffer.models).toEqual([]);
    expect(h.app.providers.offered(id, ['nvidia/three']).find((one) => one.model === 'nvidia/three')!.price).toMatchObject({ input: 0, output: 0 });
    // What the user takes away stays away, for later models too, until asked for.
    await h.api('DELETE', `/allowances/${now.allowances[0].id}`);
    await add(id, 'nvidia/three');
    now = await view(id);
    expect(now.allowances).toEqual([]);
    expect(now.freeOffer.models).toHaveLength(3);
    // As with a connection from before: one press, and a price the user gave stays.
    await add(id, 'nvidia/two', { inputRate: 1, outputRate: 2 });
    await h.api('POST', `/connections/${id}/free-offer`);
    now = await view(id);
    expect(now.allowances).toMatchObject([{ models: ['nvidia/one', 'nvidia/three'], perMinute: 40 }]);
    expect(now.models.every((model: any) => model.runnable)).toBe(true);
    await expect(h.api('POST', `/connections/${id}/free-offer`)).rejects.toThrow(/no model/);
  });

  it('is not taken for free on a server of someone else, and neither is any other provider', async () => {
    h = await harness();
    for (const extra of [{ baseUrl: 'https://nim.example.com/v1' }, { provider: 'together' }]) {
      const { id } = await connect(extra);
      await add(id, 'some/unknown-model');
      expect(await view(id)).toMatchObject({ freeOffer: null, allowances: [], models: [{ runnable: false }] });
      await expect(h.api('POST', `/connections/${id}/free-offer`)).rejects.toThrow(/no model/);
    }
  });
});

describe('several agents at once', () => {
  it('can be starred, archived and deleted', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const ids = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn), await h.addAgent('Cy', conn)];
    const several = (act: string, agentIds: string[]) => h!.api('POST', '/agents/several', { do: act, agentIds });
    await several('star', [ids[0]!]);
    await several('archive', ids.slice(1));
    expect((await h.api<any[]>('GET', '/agents')).map((agent) => [agent.name, agent.starred, agent.archived])).toEqual([['Ada', true, false], ['Bo', false, true], ['Cy', false, true]]);
    await several('unarchive', ids);
    await several('delete', ids.slice(1));
    expect(await h.api('GET', '/agents')).toHaveLength(1);
    await expect(several('explode', ids)).rejects.toThrow(/Choose what/);
  });
});
