import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentName, callsMade, teamBrain, type Brain } from '../server/fake-provider.js';
import { isQuotaExhausted } from '../server/meter.js';
import { usesResponsesApi } from '../server/providers.js';
import { TOOL_SCHEMAS } from '../server/runner/tools.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { offered } from '../server/runner/features.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

const finish = (action: string, extra: Record<string, unknown> = {}) => ({ name: 'finish_turn', arguments: { action, ...extra } });
const paused = (id: string) => h!.waitFor(async () => {
  const state = await h!.api('GET', `/runs/${id}`);
  return state.run.status !== 'running' ? state : null;
}, 'run to pause');

async function team(names: string[]) {
  const conn = await h!.addConnection('Fake');
  const agentIds: string[] = [];
  for (const name of names) agentIds.push(await h!.addAgent(name, conn));
  return h!.api<{ id: string }>('POST', '/runs', { directive: 'Build.', agentIds, folder: h!.folder });
}

describe('rate limits', () => {
  it('waits out a limit longer than the retry allowance, then finishes the run', async () => {
    let refusals = 0;
    const brain: Brain = (request) => {
      // Well past the default of two retries.
      if (callsMade(request).length > 0 && refusals < 6) {
        refusals += 1;
        return { status: 429 };
      }
      return teamBrain(request);
    };
    h = await harness({ brain });
    const { id } = await team(['Ada', 'Bo', 'Cy']);
    const ended = await runEnded(h, id);
    expect(refusals).toBe(6);
    expect(ended.run.outcome).toBe('handoff');
    expect(ended.activity.some((entry: any) => /limiting requests; holding its calls/.test(entry.summary))).toBe(true);
    // Refused requests are model calls, but they cost nothing.
    expect(ended.run.callsUsed).toBe(h.fake.requests.length);
    const usage = ended.usage[0].usage;
    expect(usage.capTally).toBeCloseTo(usage.provider.cost, 10);
  });

  it('holds the whole connection for as long as the provider asks, then lets one request test the water', async () => {
    const arrivals: number[] = [];
    let limitedAt = 0;
    const brain: Brain = (request) => {
      arrivals.push(Date.now());
      if (arrivals.length <= 3) {
        limitedAt = Date.now();
        return { status: 429, headers: { 'retry-after-ms': '600' } };
      }
      return { delayMs: 100, toolCalls: [finish('wait')] };
    };
    h = await harness({ brain });
    const { id } = await team(['Ada', 'Bo', 'Cy']);
    await h.waitFor(async () => arrivals.length === 3, 'the first requests');
    const waiting = await h.waitFor(async () => {
      const state = await h!.api('GET', `/runs/${id}`);
      return state.agents.every((agent: any) => /rate limit to clear/.test(agent.detail ?? '')) ? state : null;
    }, 'agents to show why they are waiting');
    expect(waiting.run.status).toBe('running');
    const ended = await runEnded(h, id);
    expect(arrivals).toHaveLength(6);
    expect(arrivals[3]! - limitedAt).toBeGreaterThanOrEqual(580);
    expect(arrivals[4]! - arrivals[3]!).toBeGreaterThanOrEqual(90);
    // Three refusals of requests sent together are one event, not three.
    expect(ended.activity.filter((entry: any) => /limiting requests/.test(entry.summary))).toHaveLength(1);
  });

  it('keeps an agent on another connection working meanwhile', async () => {
    const brain: Brain = (request) => (agentName(request) === 'Ada' ? { status: 429, headers: { 'retry-after': '60' } } : { toolCalls: [{ name: 'write_file', arguments: { path: 'bo.txt', content: 'x' } }, finish('wait')] });
    h = await harness({ brain });
    const agentIds = [await h.addAgent('Ada', await h.addConnection('One')), await h.addAgent('Bo', await h.addConnection('Two'))];
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder });
    await h.waitFor(() => fs.existsSync(path.join(h!.folder, 'bo.txt')), 'Bo to work');
    // Stop Now does not have to wait for the limit either.
    await h.api('POST', `/runs/${id}/stop`);
    expect((await runEnded(h, id)).run.outcome).toBe('stopped');
  });

  it('pauses at once when the account is out of credit or the wait would be hours', async () => {
    let reply: ReturnType<Brain> = { status: 429, error: { type: 'insufficient_quota', code: 'credit_balance_exhausted' } };
    h = await harness({ brain: () => reply });
    const { id } = await team(['Ada']);
    let state = await paused(id);
    expect(state.run.pauseReason).toBe('blocked');
    expect(state.run.reason).toMatch(/out of credit or over its spend limit/);
    expect(h.fake.requests).toHaveLength(1);

    reply = { status: 429, headers: { 'retry-after': '7200' } };
    await h.api('POST', `/runs/${id}/resume`);
    state = await paused(id);
    expect(state.run.reason).toMatch(/its rate limit did not clear/);
    expect(h.fake.requests).toHaveLength(2);
  });

  it('tells billing refusals from temporary ones by code, not wording', () => {
    expect(isQuotaExhausted('{"error":{"type":"insufficient_quota","code":"project_spend_limit_exceeded"}}')).toBe(true);
    expect(isQuotaExhausted('{"error":{"type":"tokens","code":"rate_limit_exceeded"}}')).toBe(false);
    // Google uses this sentence for a per-minute limit.
    expect(isQuotaExhausted('{"error":{"code":429,"message":"You exceeded your current quota, please check your plan and billing details.","status":"RESOURCE_EXHAUSTED"}}')).toBe(false);
    expect(isQuotaExhausted('not json')).toBe(false);
  });
});

describe('OpenAI connections', () => {
  /** Answers api.openai.com from a script of Responses outputs; everything else goes to the real network stack. */
  function stubOpenAI(script: Array<{ output: any[]; incomplete?: boolean; /** Say nothing until this is settled. */ after?: Promise<void> }>) {
    const calls: Array<{ url: string; body: any }> = [];
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: any, init?: any) => {
      const url = String(input?.url ?? input);
      if (!url.startsWith('https://api.openai.com/')) return real(input, init);
      const step = script[calls.length]!;
      calls.push({ url, body: JSON.parse(init.body) });
      const type = step.incomplete ? 'response.incomplete' : 'response.completed';
      const response = {
        id: `resp_${calls.length}`, model: 'gpt-6.2-sol', status: step.incomplete ? 'incomplete' : 'completed', output: step.output,
        ...(step.incomplete ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
        usage: { input_tokens: 1000, output_tokens: 50, input_tokens_details: { cached_tokens: 0 } },
      };
      const body = new ReadableStream<Uint8Array>({
        async start(controller) {
          await step.after;
          controller.enqueue(new TextEncoder().encode(`event: ${type}\ndata: ${JSON.stringify({ type, response })}\n\n`));
          controller.close();
        },
      });
      return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
    });
    return calls;
  }
  const call = (id: string, name: string, args: unknown) => ({ type: 'function_call', id: `fc_${id}`, call_id: id, name, arguments: typeof args === 'string' ? args : JSON.stringify(args) });

  async function startSolo(): Promise<string> {
    h = await harness();
    const conn = await h.addConnection('OpenAI', { provider: 'openai', baseUrl: null, toolMode: 'auto', apiKey: 'test-key' });
    await h.api('PUT', `/connections/${conn}/models`, { model: 'gpt-6.2-sol' });
    const agent = await h.api<{ id: string }>('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'gpt-6.2-sol', instructions: '' });
    return (await h.api<{ id: string }>('POST', '/runs', { directive: 'Write.', agentIds: [agent.id], folder: h.folder })).id;
  }
  async function soloRun() {
    const id = await startSolo();
    return runEnded(h!, id);
  }

  it('use the Responses API, keep optional tool arguments optional, and replay reasoning', async () => {
    const reasoning = { type: 'reasoning', id: 'rs_1', summary: [], encrypted_content: 'opaque' };
    const calls = stubOpenAI([
      { output: [reasoning, call('c1', 'write_file', { path: 'a.txt', content: 'hello' })] },
      { output: [call('c2', 'finish_turn', { action: 'wait' })] },
    ]);
    const ended = await soloRun();
    expect(ended.run.outcome).toBe('idle');
    expect(fs.readFileSync(path.join(h!.folder, 'a.txt'), 'utf8')).toBe('hello');
    expect(calls.map((entry) => entry.url)).toEqual(['https://api.openai.com/v1/responses', 'https://api.openai.com/v1/responses']);
    for (const { body } of calls) {
      expect(body.store).toBe(false);
      // Only a readable summary is asked for; how hard the model thinks stays its own default.
      expect(body.reasoning).toEqual({ summary: 'auto' });
      expect(body.tools).toHaveLength(offered(TOOL_SCHEMAS).length);
      expect(body.tools.every((tool: any) => tool.type === 'function' && tool.strict === false)).toBe(true);
    }
    const write = calls[0]!.body.tools.find((tool: any) => tool.name === 'write_file');
    expect(write.parameters.required).toEqual(['path', 'content']);
    const replayed = calls[1]!.body.input;
    expect(replayed).toContainEqual(reasoning);
    expect(replayed.find((item: any) => item.type === 'function_call_output').call_id).toBe('c1');
    expect(ended.usage[0].usage.provider).toMatchObject({ input: 2000, output: 100 });
  });

  it('show the live count moving while the model reasons in silence', async () => {
    // The model stays silent until the count was seen to move, however slow the machine is.
    let speak!: () => void;
    const calls = stubOpenAI([{ after: new Promise<void>((resolve) => { speak = resolve; }), output: [call('c1', 'finish_turn', { action: 'wait' })] }]);
    const id = await startSolo();
    const during = await h!.waitFor(async () => {
      const state = await h!.api('GET', `/runs/${id}`);
      return state.usage[0]?.usage.app.output > 50 ? state : null;
    }, 'the live count to move');
    speak();
    expect(during.usage[0].usage.provider.requestsReported).toBe(0);
    expect(calls[0]!.body.max_output_tokens).toBe(50_000);
    const usage = (await runEnded(h!, id)).usage[0].usage;
    expect(usage.capTally).toBeCloseTo(usage.provider.cost, 10);
  });

  it('survive a reply cut off in the middle of a tool call', async () => {
    const calls = stubOpenAI([
      { incomplete: true, output: [call('c1', 'write_file', '{"path":"a.txt","content":"hel')] },
      { output: [call('c2', 'finish_turn', { action: 'wait' })] },
    ]);
    const ended = await soloRun();
    expect(ended.run.outcome).toBe('idle');
    expect(fs.existsSync(path.join(h!.folder, 'a.txt'))).toBe(false);
    expect(JSON.stringify(calls[1]!.body.input)).toMatch(/hit the output limit/);
    expect(ended.usage[0].usage.provider).toMatchObject({ input: 2000, output: 100, requestsPending: 0 });
  });

  it('are recognized by host, so compatible endpoints stay on Chat Completions', () => {
    expect(usesResponsesApi('https://api.openai.com/v1')).toBe(true);
    expect(usesResponsesApi('https://eu.api.openai.com/v1')).toBe(true);
    expect(usesResponsesApi('https://openrouter.ai/api/v1')).toBe(false);
    expect(usesResponsesApi('https://api.openai.com.example.net/v1')).toBe(false);
    expect(usesResponsesApi(null)).toBe(false);
  });
});
