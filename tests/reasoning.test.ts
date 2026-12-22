import { afterEach, describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import type { ConnectionRow } from '../server/providers.js';
import { Providers } from '../server/providers.js';
import { systemPrompt } from '../server/runner/prompt.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

const replies = () => {
  const db = new DatabaseSync(path.join(h!.dataDir, fs.readdirSync(h!.dataDir).find((name) => /\.(db|sqlite)$/.test(name))!), { readOnly: true });
  const rows = db.prepare("SELECT content FROM transcript WHERE kind = 'reply' ORDER BY id").all() as Array<{ content: string }>;
  db.close();
  return rows.map((row) => JSON.parse(row.content));
};

describe('reasoning', () => {
  it('is asked for only where that changes nothing but what is shown', () => {
    const ask = (provider: string, model: string, base_url: string | null = null) =>
      Providers.prototype.reasoningOptions.call({ responsesApi: Providers.prototype.responsesApi } as Providers, { provider, base_url } as ConnectionRow, model);
    const claude = { thinking: { type: 'adaptive', display: 'summarized' } };
    for (const model of ['claude-opus-5-6', 'claude-sonnet-5', 'claude-haiku-5-5', 'claude-fable-5-2']) expect(ask('anthropic', model), model).toEqual(claude);
    // These do not think unless asked to, or refuse the field.
    for (const model of ['claude-haiku-4-5', 'claude-opus-4-8', 'claude-sonnet-4-6', 'claude-3-7-sonnet-latest']) expect(ask('anthropic', model), model).toBeUndefined();
    expect(ask('google', 'gemini-4-neon')).toEqual({ generationConfig: { thinkingConfig: { includeThoughts: true } } });
    expect(ask('openai', 'gpt-6.2-sol')).toEqual({ reasoning: { summary: 'auto' } });
    expect(ask('custom', 'anything', 'http://127.0.0.1:1/v1')).toBeUndefined();
  });

  it('is recorded when it comes, and given up when the provider refuses to send it', async () => {
    const bodies: any[] = [];
    let refuse = true;
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: any, init?: any) => {
      if (!String(input?.url ?? input).startsWith('https://api.openai.com/')) return real(input, init);
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (refuse && body.reasoning) return new Response(JSON.stringify({ error: { message: 'Your organization must be verified to generate reasoning summaries.', type: 'invalid_request_error', param: 'reasoning.summary' } }), { status: 400, headers: { 'content-type': 'application/json' } });
      const events = [
        ...(body.reasoning ? [{ type: 'response.reasoning_summary_text.delta', delta: 'Weighing it up.' }] : []),
        { type: 'response.completed', response: { id: 'r', model: body.model, status: 'completed', output: [{ type: 'function_call', id: 'f', call_id: 'c', name: 'finish_turn', arguments: '{"action":"wait"}' }], usage: { input_tokens: 10, output_tokens: 5 } } },
      ];
      return new Response(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
    });
    h = await harness();
    const conn = await h.addConnection('OpenAI', { provider: 'openai', baseUrl: null, toolMode: 'auto', apiKey: 'test-key' });
    await h.api('PUT', `/connections/${conn}/models`, { model: 'gpt-6.2-sol' });
    const agent = await h.api('POST', '/agents', { name: 'Ada', connectionId: conn, model: 'gpt-6.2-sol', instructions: '' });
    const run = async () => runEnded(h!, (await h!.api('POST', '/runs', { directive: 'Think.', agentIds: [agent.id], folder: h!.folder })).id);

    const refused = await run();
    expect(refused.run.outcome).toBe('idle');
    expect(bodies.map((body) => !!body.reasoning)).toEqual([true, false]);
    expect(refused.activity.some((entry: any) => /would not send Ada's reasoning/.test(entry.summary))).toBe(true);

    refuse = false;
    await run();
    expect(replies().at(-1)).toMatchObject({ reasoning: 'Weighing it up.' });
  });

  it('and plain text are kept from a reply that is stopped half way', async () => {
    h = await harness({ brain: () => ({ text: 'Half of a thought that never '.repeat(20), chunkDelayMs: 60, toolCalls: [] }) });
    const conn = await h.addConnection('Fake');
    const { id } = await h.api('POST', '/runs', { directive: 'Think.', agentIds: [await h.addAgent('Ada', conn)], folder: h.folder });
    await h.waitFor(async () => (await h!.api('GET', `/runs/${id}`)).usage[0]?.usage.app.output > 20, 'some output');
    await h.api('POST', `/runs/${id}/stop`);
    const [reply] = await h.waitFor(() => { const all = replies(); return all.length ? all : null; }, 'the partial reply');
    expect(reply.text).toMatch(/^Half of a thought/);
    expect(reply.failed).toBe('canceled');
  });
});

describe('standing prompt', () => {
  it('does not say who or how many the teammates are, and puts the agent\'s own instructions last', () => {
    const prompt = systemPrompt({ name: 'Ada', instructions: 'Be brief.', capabilities: { text: true } }, { directive: 'Build.', teamSize: 3, toolMode: 'native', tools: [], capabilityView: 'hidden', teammates: [] });
    expect(prompt).toMatch(/^You are Ada, an AI agent on a team\. Jeffrey started the run/);
    expect(prompt).not.toMatch(/\b3\b|teammates are|how the work is organized/i);
    expect(prompt.endsWith('## Your instructions\nBe brief.')).toBe(true);
  });
});
