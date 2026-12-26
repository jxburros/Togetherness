import { afterEach, describe, expect, it, vi } from 'vitest';
import { looksLikeDecision } from '../server/decisions.js';
import { kindsOf } from '../server/kinds.js';
import { effortsFor, readSettings } from '../server/model-settings.js';
import { COST_SQL, cappedCost, type RequestRow } from '../server/usage.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

/** Stands in for a provider's own address and keeps what was sent there. */
function standIn(host: string, answer: (body: any) => Response) {
  const bodies: any[] = [];
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    if (!String(input?.url ?? input).startsWith(host)) return real(input, init);
    bodies.push(JSON.parse(init.body));
    return answer(bodies.at(-1));
  });
  return bodies;
}
const sse = (events: any[]) => new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
const responses = (body: any) => sse([{ type: 'response.completed', response: { id: 'r', model: body.model, status: 'completed', output: [{ type: 'function_call', id: 'f', call_id: 'c', name: 'finish_turn', arguments: '{"action":"wait"}' }], usage: { input_tokens: 1_000_000, output_tokens: 100_000 } } }]);

describe('what a model is for', () => {
  it('is told from its name and its provider', () => {
    for (const [provider, model] of [['ollama', 'nimble'], ['ollama', 'tev1:0.8b'], ['ollama', 'laya'], ['google', 'gemini-decision-2'], ['ollama', 'nemotron-3.5-decision'], ['custom', 'jev-1']] as const) expect(looksLikeDecision(model, provider), model).toBe(true);
    for (const [provider, model] of [['openai', 'gpt-6.2-sol'], ['openai', 'gpt-6-luna-healthcare'], ['together', 'nimble-writer'], ['ollama', 'kevlar'], ['ollama', 'd10']] as const) expect(looksLikeDecision(model, provider), model).toBe(false);
    expect(kindsOf('openai', 'gpt-6-luna')).toEqual(['full', 'decision']);
    expect(kindsOf('openai', 'gpt-image-2')).toEqual(['image']);
    expect(kindsOf('openai', 'text-embedding-3-small')).toEqual(['embedding']);
    expect(kindsOf('groq', 'whisper-large-v3')).toEqual(['transcribe']);
    expect(kindsOf('mistral', 'mistral-ocr-latest')).toEqual(['document']);
    // It makes pictures too, but it is an ordinary model.
    expect(kindsOf('google', 'gemini-3-pro-image', { tools: true, images: true })).toEqual(['full']);
  });

  it('can be both, and then the agent says which', async () => {
    h = await harness();
    const conn = await h.addConnection('OpenAI', { provider: 'openai', baseUrl: null, toolMode: 'auto', apiKey: 'k' });
    await h.api('PUT', `/connections/${conn}/models`, { model: 'gpt-6-luna' });
    const writer = await h.api('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'gpt-6-luna' });
    const judge = await h.api('POST', '/agents', { name: 'Judge', connectionId: conn, model: 'gpt-6-luna', kind: 'decision' });
    const agents = await h.api('GET', '/agents');
    expect(agents.find((one: any) => one.id === writer.id).decider).toBe(false);
    expect(agents.find((one: any) => one.id === judge.id).decider).toBe(true);
    const [connection] = await h.api('GET', '/connections');
    expect(connection.models.find((one: any) => one.model === 'gpt-6-luna')).toMatchObject({ decision: true, writes: true, kinds: ['full', 'decision'], fastRates: { input: 0.2, output: 1 } });
  });
});

describe('options of a model', () => {
  it('lets through what is known and nothing that could open a way out or change the price unseen', () => {
    expect(readSettings({ effort: 'high', fast: true, temperature: '0.5', extra: '{"top_k": 40, "options": {"num_ctx": 8192}}' })).toEqual({ effort: 'high', fast: true, temperature: 0.5, extra: { top_k: 40, options: { num_ctx: 8192 } } });
    for (const extra of ['{"tools": []}', '{"plugins": [{"id": "web"}]}', '{"web_search_options": {}}', '{"model": "other"}', '{"service_tier": "fast"}', '{"speed": "fast"}', '{"generationConfig": {"responseModalities": ["IMAGE"]}}', '{"top_k": {"a": 1}}', '{"constructor": 1}', '[1]', 'nonsense']) expect(() => readSettings({ extra }), extra).toThrow();
    expect(() => readSettings({ effort: 'enormous' })).toThrow(/Effort is one of/);
  });

  it('offers the efforts a provider documents', () => {
    expect(effortsFor('anthropic', 'claude-opus-5-6', { reasoning: true })).toEqual(['low', 'medium', 'high', 'xhigh', 'max']);
    expect(effortsFor('anthropic', 'claude-haiku-4-5', { reasoning: true })).toEqual([]);
    expect(effortsFor('openai', 'gpt-6.3-astra', {})).not.toContain('none');
    expect(effortsFor('openai', 'gpt-4.1', { reasoning: false })).toEqual([]);
  });

  it('reach OpenAI beside the request for readable reasoning, and Fast is counted at its own price', async () => {
    const bodies = standIn('https://api.openai.com/', responses);
    h = await harness();
    const conn = await h.addConnection('OpenAI', { provider: 'openai', baseUrl: null, toolMode: 'auto', apiKey: 'k', capNoMore: 500, capStop: 600 });
    await h.api('PUT', `/connections/${conn}/models`, { model: 'gpt-6.2-sol' });
    const agent = await h.api('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'gpt-6.2-sol', settings: { effort: 'xhigh', fast: true } });
    const state = await runEnded(h, (await h.api('POST', '/runs', { directive: 'Think.', agentIds: [agent.id], folder: h.folder })).id);
    expect(bodies[0]).toMatchObject({ reasoning: { summary: 'auto', effort: 'xhigh' }, service_tier: 'fast' });
    // 1M in at $4 and 0.1M out at $20, where the usual price is $2 and $10.
    expect(state.usage[0].usage.provider.cost).toBeCloseTo(6 * bodies.length, 5);
    expect(state.agents[0].settings).toEqual({ effort: 'xhigh', fast: true });
    expect((await h.api('GET', '/agents'))[0].spent[0].cost).toBeCloseTo(6 * bodies.length, 5);

    // Effort is part of who a locked agent is; speed is not.
    const body = { name: 'Ada', connectionId: conn, model: 'gpt-6.2-sol' };
    await h.api('PATCH', `/agents/${agent.id}`, { ...body, settings: { effort: 'xhigh' } });
    await expect(h.api('PATCH', `/agents/${agent.id}`, { ...body, settings: { effort: 'low' } })).rejects.toThrow(/locked.*options of its model/);
    await h.api('PATCH', `/agents/${agent.id}`, { ...body, settings: { effort: 'low' }, unlock: { kind: 'change', reason: 'Too slow' } });
    expect((await h.api('GET', `/agents/${agent.id}`)).marks[0].what).toEqual([{ field: 'settings', before: 'effort extra high', after: 'effort low' }]);
  });

  it('reach Claude in the form its newest models take', async () => {
    const bodies = standIn('https://api.anthropic.com/', () => new Response(JSON.stringify({ error: { type: 'invalid_request_error', message: 'Enough seen.' } }), { status: 400, headers: { 'content-type': 'application/json' } }));
    h = await harness();
    const conn = await h.addConnection('Claude', { provider: 'anthropic', baseUrl: null, toolMode: 'auto', apiKey: 'k' });
    await h.api('PUT', `/connections/${conn}/models`, { model: 'claude-fable-5-2' });
    const agent = await h.api('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'claude-fable-5-2', settings: { effort: 'max', fast: true } });
    await h.api('POST', '/runs', { directive: 'Think.', agentIds: [agent.id], folder: h.folder });
    await h.waitFor(() => bodies.length > 0, 'a request');
    expect(bodies[0]).toMatchObject({ output_config: { effort: 'max' }, thinking: { type: 'adaptive', display: 'summarized' }, speed: 'fast' });
  });

  it('refuse Fast where its price is not known', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const agent = await h.api('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'fake-team', settings: { fast: true } });
    await expect(h.api('POST', '/runs', { directive: 'Go.', agentIds: [agent.id], folder: h.folder })).rejects.toThrow(/no fast price/);
  });
});

describe('the history of a model', () => {
  it('adds up every call, also after its run was deleted', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    const [ada, bo] = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Go.', agentIds: [ada, bo], folder: h.folder });
    const state = await runEnded(h, id);
    const rows = h.app.db.all<RequestRow & { c: number }>(`SELECT *, ${COST_SQL} AS c FROM requests`);
    for (const row of rows) expect(row.c).toBeCloseTo(cappedCost(row), 9);
    const total = rows.reduce((sum, row) => sum + cappedCost(row), 0);
    const seen = await h.api('GET', '/models/history?model=fake-team');
    expect(seen.totals).toMatchObject({ calls: rows.length, runs: 1 });
    expect(seen.totals.spent[0].cost).toBeCloseTo(total, 9);
    expect(seen.agents.map((agent: any) => [agent.name, agent.now])).toEqual(expect.arrayContaining([['Ada', true], ['Bo', true]]));
    expect(seen.runs[0]).toMatchObject({ number: state.run.number, deleted: false });
    await h.api('DELETE', `/runs/${id}`);
    const after = await h.api('GET', '/models/history?model=fake-team');
    expect(after.totals.spent[0].cost).toBeCloseTo(total, 9);
    expect(after.runs[0].deleted).toBe(true);
    expect((await h.api('GET', '/models/used'))[0]).toMatchObject({ model: 'fake-team', agents: 2, runs: 1 });
    await expect(h.api('GET', '/models/history?model=never-heard-of')).rejects.toThrow(/Nothing is known/);
  });
});

describe('the list of models to add', () => {
  it('holds all of them, with prices from the provider where it gives them', async () => {
    h = await harness();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: any, init?: any) => (String(input?.url ?? input).startsWith('https://openrouter.ai/')
      ? new Response(JSON.stringify({ data: [
        { id: 'maker/new-one', context_length: 1000, pricing: { prompt: '0.000002', completion: '0.000008' }, supported_parameters: ['tools'], architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] } },
        { id: 'maker/unknown' }] }), { headers: { 'content-type': 'application/json' } }) : real(input, init)));
    const conn = await h.addConnection('Router', { provider: 'openrouter', baseUrl: null, apiKey: 'k' });
    const { models } = await h.api('GET', `/connections/${conn}/available-models`);
    expect(models.find((one: any) => one.model === 'maker/new-one')).toMatchObject({ added: false, price: { input: 2, output: 8, from: 'provider' }, capabilities: { tools: true, vision: true }, facts: { context: 1000 } });
    expect(models.find((one: any) => one.model === 'maker/unknown').price).toBeNull();
    expect(models.find((one: any) => one.model === 'fake-team').added).toBe(true);
  });
});
