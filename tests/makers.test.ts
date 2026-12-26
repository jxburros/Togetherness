import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Brain } from '../server/fake-provider.js';
import { resultName, secondsOf } from '../server/makers.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
/** A second of silence. */
function wav(seconds: number): Buffer {
  const data = Buffer.alloc(8000 * seconds);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(8000, 24); head.writeUInt32LE(8000, 28); head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
}

/** A stand-in for the providers' own addresses. */
function standIn(answer: (url: string, body: any) => unknown) {
  const seen: Array<{ url: string; body: any }> = [];
  const real = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    if (!url.startsWith('https://')) return real(input, init);
    const body = init.body instanceof FormData ? Object.fromEntries([...init.body.entries()]) : JSON.parse(init.body);
    seen.push({ url, body });
    const said = answer(url, body);
    return said instanceof Response ? said : Response.json(said);
  });
  return seen;
}

/** Ada does these calls one after the other, and hears what came of each. */
function plan(calls: Array<Record<string, unknown>>): { brain: Brain; heard: any[]; tools: Set<string> } {
  const heard: any[] = [];
  const tools = new Set<string>();
  let next = 0;
  return {
    heard, tools,
    brain: (request) => {
      for (const tool of request.tools as any[]) tools.add(JSON.stringify(tool.function));
      // What a teammate changed may be told after a result, so the last message need not be one.
      const results = request.messages.filter((message) => message.role === 'tool');
      heard.splice(0, heard.length, ...results.map((message) => JSON.parse(message.content!)));
      return { toolCalls: [next < calls.length ? { name: 'activate', arguments: calls[next++]! } : { name: 'finish_turn', arguments: { action: 'wait' } }] };
    },
  };
}

async function setUp(brain: Brain, provider: string, model: string, instructions = '') {
  h = await harness({ brain });
  const ada = await h.addAgent('Ada', await h.addConnection('Fake'));
  const conn = await h.addConnection('Maker', { provider, baseUrl: null, toolMode: 'auto', apiKey: 'k', capNoMore: 50, capStop: 60 });
  await h.api('PUT', `/connections/${conn}/models`, { model });
  const pip = (await h.api('POST', '/agents', { name: 'Pip', connectionId: conn, model, instructions })).id as string;
  return { ada, pip, conn };
}

describe('agents that do one thing', () => {
  it('stand by, make a picture when called on, and stand by again', async () => {
    const seen = standIn(() => ({ data: [{ b64_json: PNG.toString('base64') }], usage: { input_tokens: 1000, output_tokens: 2000 } }));
    const { brain, heard, tools } = plan([{}, { agent: 'Pip', task: 'A red fox', save_as: 'art/fox.png', shape: 'wide' }, { agent: '@pip', task: 'The same, at night', files: ['art/fox.png'] }, { agent: 'Pip', task: 'x', save_as: 'fox.exe' }, { agent: 'Pip', task: 'x', files: ['gone.png'] }]);
    const { ada, pip } = await setUp(brain, 'openai', 'gpt-image-2', 'Flat colours only.');
    expect((await h!.api('GET', '/agents')).find((agent: any) => agent.name === 'Pip')).toMatchObject({ kind: 'image', decider: false });
    // It is no teammate, whoever asks.
    await expect(h!.api('POST', '/runs', { directive: 'Draw.', agentIds: [ada, pip], folder: h!.folder })).rejects.toThrow(/does one thing only.*standby/);
    const state = await runEnded(h!, (await h!.api('POST', '/runs', { directive: 'Draw.', agentIds: [ada], standbyIds: [pip], folder: h!.folder })).id);

    expect([...tools].join()).toContain('save_as');
    expect(heard[0].standby).toEqual([{ name: 'Pip', does_one_thing: 'It makes a picture from a description, or changes pictures it is pointed at.' }]);
    expect(heard[1]).toMatchObject({ ok: true, from: 'Pip', file: { path: 'art/fox.png', bytes: PNG.length } });
    expect(heard[2]).toMatchObject({ ok: true, file: { path: 'pip.png' } });
    expect(heard[3].error).toMatch(/has to end in \.png/);
    expect(heard[4].error).toMatch(/no file gone\.png/);
    expect(seen[0]).toMatchObject({ url: 'https://api.openai.com/v1/images/generations', body: { model: 'gpt-image-2', prompt: 'Flat colours only.\n\nA red fox', size: '1536x1024', output_format: 'png' } });
    expect(seen[1]!.url).toBe('https://api.openai.com/v1/images/edits');
    expect(seen[1]!.body['image[]'].type).toBe('image/png');
    expect(fs.readFileSync(path.join(h!.folder, 'art/fox.png')).equals(PNG)).toBe(true);
    // Not on the team, but on the record: what it cost, and that it was there.
    expect(state.agents.find((agent: any) => agent.name === 'Pip')).toMatchObject({ maker: 'image', standby: true, calls: 2 });
    const [cost] = (await h!.api('GET', '/agents')).find((agent: any) => agent.name === 'Pip').spent;
    expect(cost.cost).toBeCloseTo(2 * (1000 * 8 + 2000 * 30) / 1e6, 9);
    expect((await h!.api('GET', `/agents/${pip}`))).toMatchObject({ locked: true });
  });

  it('write down a recording, paid by the minute it lasts', async () => {
    const seen = standIn(() => ({ text: 'Hello there.', duration: 30 }));
    const { brain, heard } = plan([{ agent: 'Pip', task: 'Names: Ada', files: ['talk.wav'], save_as: 'talk.txt' }, { agent: 'Pip', task: '', files: ['notes.md'] }, { agent: 'Pip', task: 'Go' }]);
    const { ada, pip } = await setUp(brain, 'openai', 'gpt-transcribe');
    fs.writeFileSync(path.join(h!.folder, 'talk.wav'), wav(2));
    fs.writeFileSync(path.join(h!.folder, 'notes.md'), 'x');
    await runEnded(h!, (await h!.api('POST', '/runs', { directive: 'Listen.', agentIds: [ada], standbyIds: [pip], folder: h!.folder })).id);
    expect(heard[0]).toMatchObject({ ok: true, text: 'Hello there.', file: { path: 'talk.txt' } });
    expect(heard[1].error).toMatch(/notes\.md is not something it can work with/);
    expect(heard[2].error).toMatch(/so point at a file/);
    expect(seen).toHaveLength(1);
    expect(seen[0]!.body).toMatchObject({ model: 'gpt-transcribe', prompt: 'Names: Ada' });
    expect(h!.app.db.get("SELECT units, rate_unit, purpose, status FROM requests WHERE purpose = 'maker'")).toEqual({ units: 0.5, rate_unit: 0.0045, purpose: 'maker', status: 'done' });
    expect((await h!.api('GET', '/models/history?model=gpt-transcribe')).totals.spent[0].cost).toBeCloseTo(0.00225, 9);
  });

  it('read a document, and say why they could not', async () => {
    let fail = false;
    const seen = standIn(() => (fail ? Response.json({ message: 'Too many pages.' }, { status: 400 }) : { pages: [{ markdown: '# One' }, { markdown: 'Two' }], usage_info: { pages_processed: 2 } }));
    const { brain, heard } = plan([{ agent: 'Pip', files: ['scan.png'] }]);
    const { ada, pip } = await setUp(brain, 'mistral', 'mistral-ocr-latest');
    fs.writeFileSync(path.join(h!.folder, 'scan.png'), PNG);
    const go = async () => runEnded(h!, (await h!.api('POST', '/runs', { directive: 'Read.', agentIds: [ada], standbyIds: [pip], folder: h!.folder })).id);
    await go();
    // The task may be left out for one that only needs a file, and without a name to save it under the text is only told.
    expect(heard[0]).toEqual({ ok: true, from: 'Pip', text: '# One\n\nTwo' });
    expect(seen[0]).toMatchObject({ url: 'https://api.mistral.ai/v1/ocr', body: { document: { type: 'image_url' } } });
    expect(h!.app.db.get<{ units: number }>("SELECT units FROM requests WHERE purpose = 'maker'")!.units).toBe(2);
    fail = true;
    const makers = h!.app.runs.makers;
    const conn = (await h!.api('GET', '/connections'))[1].id;
    await expect(makers.make({ ref: { connectionId: conn, model: 'mistral-ocr-latest' }, kind: 'document', runId: 'r', agent: { id: pip, name: 'Pip' }, task: '', files: [{ path: 'scan.png', data: PNG }], ending: '.md', signal: new AbortController().signal })).rejects.toThrow('Maker answered 400: Too many pages.');
    // What was refused costs nothing.
    expect(h!.app.db.get<{ units: number }>("SELECT units FROM requests WHERE status = 'error'")!.units).toBe(0);
  });

  it('know what a result may be called and how long a recording is', () => {
    expect(resultName('speech', 'a.mp3')).toBe('a.mp3');
    expect(resultName('document', undefined)).toBeNull();
    expect(() => resultName('image', 'a.svg')).toThrow();
    expect(secondsOf(wav(3))).toBe(3);
    expect(secondsOf(Buffer.alloc(40_000))).toBe(10);
  });

  it('can be told apart by the user when a name says nothing', async () => {
    h = await harness();
    const conn = await h.addConnection('Local');
    await h.api('PUT', `/connections/${conn}/models`, { model: 'my-painter', kind: 'image', unitRate: 0.02 });
    const [connection] = await h.api('GET', '/connections');
    expect(connection.models.find((model: any) => model.model === 'my-painter')).toMatchObject({ kinds: ['image'], unitRate: 0.02, unit: 'picture', runnable: true });
    await expect(h.api('PUT', `/connections/${conn}/models`, { model: 'my-painter', kind: 'magic' })).rejects.toThrow(/one of/);
  });
});
