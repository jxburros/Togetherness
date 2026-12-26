import fs from 'node:fs';
import { kindsOf } from '../server/kinds.js';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { detectedCapabilities, reportedCapabilities } from '../server/capabilities.js';
import { Db } from '../server/db.js';
import { harness, runEnded, tempDir, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

const idle = () => ({ toolCalls: [{ name: 'finish_turn', arguments: { action: 'wait' } }] });

describe('finding out what a model can do', () => {
  it('covers every model that has a bundled price', () => {
    const { entries } = JSON.parse(fs.readFileSync('catalog/rates.json', 'utf8')) as { entries: Array<{ provider: string; model: string }> };
    const unknown: string[] = [];
    for (const { provider, model } of entries) {
      // OpenRouter reports what its models can do when they are listed.
      // Those that do one thing, such as making pictures, use no tools.
      if (provider === 'openrouter' || !kindsOf(provider, model).includes('full')) continue;
      const { tools } = detectedCapabilities(provider, model, null);
      if (tools === undefined) unknown.push(model);
      else expect(tools, `${provider} ${model}`).toBe(true);
    }
    // Priced by their providers but not on models.dev, mostly because access is limited.
    expect(unknown.filter((model) => !/-(cyber|law|rosalind|mythos)\b/.test(model)).sort()).toEqual(['Prism-ML/Ternary-Bonsai-27B', 'chat-latest', 'gemini-robotics-er-2-preview', 'kimi-k3.2-flash', 'mistral-large-4-0', 'zai-glm-latest']);
  });

  it('puts the provider\'s word over the bundled list, and leaves unknown models unknown', () => {
    expect(detectedCapabilities('anthropic', 'claude-opus-5-6', null)).toMatchObject({ text: true, vision: true, audio: false });
    expect(detectedCapabilities('anthropic', 'claude-opus-5-6', '{"vision":false}')).toMatchObject({ vision: false, tools: true });
    expect(detectedCapabilities('anthropic', 'claude-opus-5-6-20261221', null).vision).toBe(true);
    expect(detectedCapabilities('anthropic', 'claude-opus-5-6-other', null)).toEqual({ text: true });
    expect(detectedCapabilities('custom', 'anything', null)).toEqual({ text: true });
  });

  it('reads each provider\'s way of saying it, and only what is said', () => {
    expect(reportedCapabilities('anthropic', { capabilities: { image_input: { supported: true }, pdf_input: { supported: false }, thinking: { supported: true } } })).toEqual({ reasoning: true, vision: true, documents: false });
    expect(reportedCapabilities('anthropic', { capabilities: null })).toEqual({});
    expect(reportedCapabilities('moonshot', { supports_image_in: true, supports_video_in: false })).toEqual({ vision: true, video: false });
    expect(reportedCapabilities('mistral', { capabilities: { function_calling: true, vision: false } })).toEqual({ tools: true, vision: false });
    expect(reportedCapabilities('openrouter', { architecture: { input_modalities: ['text', 'image'], output_modalities: ['text'] }, supported_parameters: ['tools'] }))
      .toEqual({ tools: true, reasoning: false, vision: true, documents: false, audio: false, video: false, images: false });
    expect(reportedCapabilities('ollama', { capabilities: ['completion', 'vision'] })).toEqual({ tools: false, reasoning: false, vision: true });
    expect(reportedCapabilities('openai', { id: 'x' })).toEqual({});
  });

  it('keeps what a model list says, for models added before and after', async () => {
    h = await harness();
    const real = globalThis.fetch;
    vi.stubGlobal('fetch', async (input: any, init: any) => (String(input).startsWith('https://api.moonshot.ai/')
      ? Response.json({ data: ['one', 'two'].map((id) => ({ id, supports_image_in: true, supports_reasoning: false })) }) : real(input, init)));
    const { id } = await h.api('POST', '/connections', { name: 'Kimi', provider: 'moonshot', apiKey: 'k', capNoMore: 1, capStop: 2 });
    await h.api('PUT', `/connections/${id}/models`, { model: 'one' });
    expect(h.app.providers.capabilitiesOf(id, 'one')).toEqual({ text: true });
    expect((await h.api('GET', `/connections/${id}/available-models`)).models.map((model: any) => model.model)).toEqual(['one', 'two']);
    await h.api('PUT', `/connections/${id}/models`, { model: 'two' });
    const [connection] = await h.api('GET', '/connections');
    expect(connection.models.map((model: any) => model.capabilities)).toEqual(Array(2).fill({ text: true, vision: true, reasoning: false }));
  });

  it('adds the columns to a database from an earlier version', () => {
    const file = path.join(tempDir('db'), 'app.sqlite');
    let store = new Db(file);
    for (const table of ['models', 'agents', 'run_agents']) store.raw.exec(`ALTER TABLE ${table} DROP COLUMN capabilities`);
    store.raw.exec('ALTER TABLE runs DROP COLUMN capability_view');
    store.close();
    store = new Db(file);
    expect(store.all('SELECT capabilities FROM agents')).toEqual([]);
    expect(store.all('SELECT capability_view FROM runs')).toEqual([]);
    store.close();
  });
});

describe('setting capabilities by hand', () => {
  it('keeps them through other edits and drops them with the model', async () => {
    h = await harness();
    const conn = await h.addConnection('Fake');
    await h.api('PUT', `/connections/${conn}/models`, { model: 'other', inputRate: 1, outputRate: 1 });
    const id = await h.addAgent('Ada', conn);
    const base = { name: 'Ada', connectionId: conn, model: 'fake-team' };
    const byHand = async () => (await h!.api('GET', '/agents'))[0].capabilitiesByHand;
    await h.api('PATCH', `/agents/${id}`, { ...base, capabilitiesByHand: { vision: true, tools: false, nonsense: true } });
    expect(await byHand()).toEqual({ vision: true, tools: false });
    await h.api('PATCH', `/agents/${id}`, { ...base, instructions: 'New.' });
    expect(await byHand()).toEqual({ vision: true, tools: false });
    await h.api('PATCH', `/agents/${id}`, { ...base, model: 'other' });
    expect(await byHand()).toEqual({});
    await expect(h.api('PATCH', `/agents/${id}`, { ...base, capabilitiesByHand: 'all' })).rejects.toThrow(/yes or no/);
  });
});

describe('who is told', () => {
  async function told(capabilityView?: string) {
    h = await harness({ brain: idle });
    const conn = await h.addConnection('Fake');
    const agentIds: string[] = [];
    for (const [name, vision] of [['Ada', true], ['Bo', false]] as const) {
      agentIds.push((await h.api('POST', '/agents', { name, connectionId: conn, model: 'fake-team', capabilitiesByHand: { vision } })).id);
    }
    const { id } = await h.api('POST', '/runs', { directive: 'Build.', agentIds, folder: h.folder, capabilityView });
    const state = await runEnded(h, id);
    const systems = h.fake.requests.map((request) => String(request.messages[0]!.content));
    return { state, ada: systems.find((text) => text.startsWith('You are Ada'))!, bo: systems.find((text) => text.startsWith('You are Bo'))! };
  }

  it('tells nobody unless asked to, but keeps the list with the run', async () => {
    const { state, ada } = await told();
    expect(ada).not.toMatch(/capabilit/i);
    expect(state.run.capabilityView).toBe('hidden');
    expect(state.agents.map((agent: any) => agent.capabilities)).toEqual([{ text: true, vision: true }, { text: true, vision: false }]);
  });

  it('tells each agent only about itself', async () => {
    const { ada, bo } = await told('own');
    expect(ada).toContain('Your model: text, vision (image input).');
    expect(bo).toContain('Your model: text.');
    expect(ada).toContain('Your teammates have not been told yours.');
    expect(ada + bo).not.toMatch(/(Ada|Bo)'s model/);
  });

  it('lets everyone look everyone up, instead of handing the list out', async () => {
    const { ada, bo } = await told('all');
    // Its own is in its prompt; a teammate's is in that teammate's profile, which opens with a tool.
    expect(ada).toContain('Your model: text, vision (image input).');
    expect(ada).toContain("Every agent can look up its teammates' capabilities with teammate_profile, and they yours.");
    expect(ada + bo).not.toMatch(/(Ada|Bo)'s model/);
    const tools = JSON.parse(h!.fake.rawBodies[0]!).tools.map((tool: any) => tool.function.name);
    expect(tools).toContain('teammate_profile');
  });

  it('refuses any other choice', async () => {
    await expect(told('some')).rejects.toThrow(/hidden, own or all/);
  });
});
