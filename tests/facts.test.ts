import { afterEach, describe, expect, it, vi } from 'vitest';
import { clockText } from '../server/clock.js';
import { describeFacts, modelFacts, reportedFacts, storedFacts, toldFacts } from '../server/facts.js';
import type { Brain } from '../server/fake-provider.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

describe('what is known about a model', () => {
  it('comes from the bundled list, with the provider\'s word over it', () => {
    const known = modelFacts('openai', 'gpt-4o', null);
    expect(known).toMatchObject({ context: 128_000, output: 16_384, knowledge: '2023-10', released: '2024-05-13' });
    expect(modelFacts('openai', 'gpt-4o', '{"context":64000}')).toEqual({ ...known, context: 64_000 });
    expect(modelFacts('custom', 'anything', null)).toEqual({});
    expect(storedFacts('{"context":-1,"output":"many","knowledge":"soon","retiring":false}')).toEqual({});
  });

  it('is read from each provider\'s model list, and only what is said', () => {
    expect(reportedFacts('anthropic', { max_input_tokens: 200_000, max_tokens: 64_000 })).toEqual({ context: 200_000, output: 64_000 });
    expect(reportedFacts('mistral', { max_context_length: 32_768, deprecation: '2027-01-31T12:00:00Z' })).toEqual({ context: 32_768, retiring: '2027-01-31' });
    expect(reportedFacts('groq', { context_window: 131_072, max_completion_tokens: 32_768 })).toEqual({ context: 131_072, output: 32_768 });
    expect(reportedFacts('openrouter', { context_length: 400_000, created: 1_754_587_413, top_provider: { max_completion_tokens: null }, knowledge_cutoff: '2024-09-30', expiration_date: null })).toEqual({ context: 400_000, knowledge: '2024-09-30' });
    expect(reportedFacts('openai', { id: 'x', created: 1 })).toEqual({});
  });

  it('is told to agents with the reply limit that holds here, and without dates of release or retirement', () => {
    const facts = { context: 400_000, output: 128_000, knowledge: '2024-09-30', released: '2025-08-07', retiring: true as const };
    expect(describeFacts(toldFacts(facts, 50_000))).toBe('Context limit: 400,000 tokens. Longest reply: 50,000 tokens. Knowledge cutoff: September 2024.');
    expect(toldFacts(facts, null).output).toBe(128_000);
    expect(describeFacts(toldFacts({}, null))).toBe('');
  });

  it('is kept from a model list and shown when choosing a model', async () => {
    h = await harness();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: any, init: any) => (String(input).startsWith('https://api.moonshot.ai/')
      ? Response.json({ data: [{ id: 'one', context_length: 262_144 }, { id: 'two', context_length: 8192 }] }) : real(input, init)));
    const { id } = await h.api('POST', '/connections', { name: 'Kimi', provider: 'moonshot', apiKey: 'k', capNoMore: 1, capStop: 2 });
    await h.api('PUT', `/connections/${id}/models`, { model: 'one' });
    expect((await h.api('GET', `/connections/${id}/available-models`)).models.map((model: any) => [model.model, model.facts])).toEqual([['one', { context: 262_144 }], ['two', { context: 8192 }]]);
    await h.api('PUT', `/connections/${id}/models`, { model: 'two' });
    const [connection] = await h.api('GET', '/connections');
    expect(connection.models.map((model: any) => [model.facts, model.speed])).toEqual([[{ context: 262_144 }, null], [{ context: 8192 }, null]]);
  });
});

describe('in a run', () => {
  const brain: Brain = (request) => (request.messages.some((message) => message.role === 'tool')
    ? { toolCalls: [{ name: 'finish_turn', arguments: { action: 'wait' } }] }
    : { toolCalls: [{ name: 'check_clock', arguments: {} }] });
  async function run(extra: Record<string, unknown>) {
    h = await harness({ brain });
    const conn = await h.addConnection('Fake');
    h.app.db.run("UPDATE models SET facts = '{\"context\":300000,\"knowledge\":\"2025-03\"}'");
    const agentIds = [await h.addAgent('Ada', conn), await h.addAgent('Bo', conn)];
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder, ...extra });
    const state = await runEnded(h, id);
    const ada = h.fake.requests.filter((request) => String(request.messages[0]!.content).startsWith('You are Ada'));
    const answer = ada.flatMap((request) => request.messages).find((message) => message.role === 'tool')!;
    return { state, conn, system: String(ada[0]!.messages[0]!.content), briefing: String(ada[0]!.messages[1]!.content), clock: String(answer.content) };
  }

  it('says what an agent\'s context limit is worth here, when agents are told about models', async () => {
    const { state, system, conn } = await run({ capabilityView: 'all' });
    expect(system).toContain('- Your model: text. Context limit: 300,000 tokens. Longest reply: 50,000 tokens. Knowledge cutoff: March 2025.');
    expect(system).not.toContain("Bo's model");
    expect(system).toMatch(/earlier turns are removed once your conversation passes about [\d,]+ characters/);
    expect(state.agents[0].facts).toEqual({ context: 300_000, output: 50_000, knowledge: '2025-03' });
    // Measured from the calls just made.
    expect((await h!.api('GET', '/connections')).find((one: any) => one.id === conn).models[0].speed).toBeGreaterThan(0);
  });

  it('gives every agent the time, in its briefing and when it asks, and nothing about models unless chosen', async () => {
    const { system, briefing, clock } = await run({});
    expect(system).not.toContain('Context limit');
    expect(briefing).toMatch(/It is \w+day, \w+ \d+, \d{4} at \d\d:\d\d \(.+\)\. The run has been going for less than a minute\./);
    expect(JSON.parse(clock)).toMatchObject({ ok: true, now: expect.stringMatching(/ at \d\d:\d\d/), run_minutes: 0, team_minutes_left: 45, team_calls_left: expect.any(Number) });
  });

  it('does not give away the posting order through the clock', async () => {
    const { briefing, clock } = await run({ postingOrder: 'random' });
    expect(briefing).toContain('It is ');
    expect(briefing).not.toContain('has been going');
    expect(clock).not.toContain('run_minutes');
  });
});

it('writes the time the way it is where the app runs', () => {
  expect(clockText(new Date('2026-12-23T19:05:00Z'), 'America/New_York')).toBe('Wednesday, December 23, 2026 at 14:05 (America/New_York)');
  expect(clockText(new Date('2026-12-24T00:05:00Z'), 'UTC')).toBe('Thursday, December 24, 2026 at 00:05 (UTC)');
});
