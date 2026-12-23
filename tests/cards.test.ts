import { afterEach, describe, expect, it, vi } from 'vitest';
import { agentName, teamBrain, type Brain, type FakeRequest } from '../server/fake-provider.js';
import { readCard } from '../server/runner/cards.js';
import { harness, runEnded, type Harness } from './helpers.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllEnvs();
  await h?.close();
  h = undefined;
});

const isCard = (request: FakeRequest) => (request.messages.at(-1)?.content ?? '').startsWith('The run has ended.');
const asked = () => h!.fake.requests.filter(isCard);
const state = (id: string) => h!.api('GET', `/runs/${id}`);
const start = (agentIds: string[], extra: Record<string, unknown> = {}) => h!.api<{ id: string }>('POST', '/runs', { directive: 'Build.', agentIds, folder: h!.folder, ...extra });
const cardsDone = (id: string, count: number) => h!.waitFor(async () => {
  const view = await state(id);
  return view.cards.length === count && view.cards.every((card: any) => card.status !== 'asking') ? view : null;
}, 'report cards');
const askable = (id: string) => h!.waitFor(async () => (await state(id)).run.canAskForCards, 'cards to be askable');
const text = (card: any, key: string) => card.answers.find((answer: any) => answer.key === key).text;
const idle: Brain = () => ({ toolCalls: [{ name: 'finish_turn', arguments: { action: 'wait' } }] });
const withCards = (card: Brain, work: Brain = idle): Brain => (request) => (isCard(request) ? card(request) : work(request));

async function team(brain: Brain, names = ['Ada', 'Bo'], connection: Record<string, unknown> = {}) {
  h = await harness({ brain });
  const conn = await h.addConnection('Fake', connection);
  const ids: string[] = [];
  for (const name of names) ids.push(await h.addAgent(name, conn));
  return { conn, ids };
}

describe('report cards', () => {
  it('asks each agent alone, after the run, with its conversation unchanged', async () => {
    const { ids } = await team(teamBrain, ['Ada', 'Bo', 'Cy']);
    const { id } = await start(ids, { reportCards: true });
    const ended = await runEnded(h!, id);
    const view = await cardsDone(id, 3);
    expect(view.run.outcome).toBe('handoff');
    expect(view.run.callsUsed).toBe(ended.run.callsUsed);
    expect(view.quilt.patches).toHaveLength(view.run.callsUsed);
    expect(view.posts).toHaveLength(ended.posts.length);
    expect(view.usage[0].usage.requests).toBe(view.run.callsUsed + 3);
    for (const card of view.cards) {
      expect(card.status).toBe('answered');
      expect(text(card, 'stuck')).toBeNull();
      expect(card.teammates.map((entry: any) => entry.name).sort()).toEqual(['Ada', 'Bo', 'Cy'].filter((name) => name !== card.agent));
      const mine = h!.fake.requests.filter((request) => agentName(request) === card.agent);
      const last = mine.filter((request) => !isCard(request)).at(-1)!;
      const card_ = mine.find(isCard)!;
      // What came before is repeated exactly, tools included, so that it can be served from the provider's cache.
      expect(card_.messages.slice(0, last.messages.length)).toEqual(last.messages);
      expect(card_.tools).toEqual(last.tools);
      // Every tool call is answered; providers refuse a conversation that leaves one open.
      const results = card_.messages.filter((message) => message.role === 'tool').map((message) => message.tool_call_id);
      expect(card_.messages.flatMap((message) => (message.tool_calls ?? []).map((call) => call.id))).toEqual(results);
    }
    // Nobody was told during the run.
    expect(h!.fake.requests.filter((request) => !isCard(request)).some((request) => /report card|assessment/i.test(JSON.stringify(request.messages)))).toBe(false);
    const zip = Buffer.from(await (await fetch(`${h!.app.url}/api/runs/${id}/export`)).arrayBuffer());
    expect(zip.includes('report-cards.md')).toBe(true);
  });

  it('does not ask unless told to, and asks when the button is pressed', async () => {
    const { ids } = await team(withCards(() => ({ text: '```json\n{"stuck":"Post #1 was vague.","teammates":{"bo":"Careful work."}}\n```' })));
    const { id } = await start(ids);
    await runEnded(h!, id);
    await askable(id);
    expect(asked()).toHaveLength(0);
    await h!.api('POST', `/runs/${id}/cards`);
    const ada = (await cardsDone(id, 2)).cards.find((card: any) => card.agent === 'Ada');
    expect(text(ada, 'stuck')).toBe('Post #1 was vague.');
    expect(ada.teammates).toEqual([{ name: 'Bo', assessment: 'Careful work.' }]);
  });

  it('spends nothing after a stop until asked', async () => {
    let release = false;
    const { ids } = await team(withCards(() => ({ text: '{"stuck":"Stopped early."}' }), () => (release ? {} : { delayMs: 60_000 })));
    const { id } = await start(ids, { reportCards: true });
    await expect(h!.api('POST', `/runs/${id}/cards`)).rejects.toThrow(/still going/);
    await h!.waitFor(() => h!.fake.requests.length > 0, 'a request');
    await h!.api('POST', `/runs/${id}/stop`);
    release = true;
    await askable(id);
    expect(asked()).toHaveLength(0);
    await h!.api('POST', `/runs/${id}/cards`);
    const { cards } = await cardsDone(id, 2);
    expect(cards.map((card: any) => card.status)).toContain('answered');
  });

  it('asks once more when the answer is not a card, then keeps what was said', async () => {
    const { ids } = await team(withCards((request) => {
      if (agentName(request) === 'Bo') return { text: 'It went fine.' };
      return request.messages.at(-1)!.content!.includes('asked this once already') ? { text: '{"unsure":"The colours."}' } : { toolCalls: [{ name: 'list_files', arguments: {} }] };
    }));
    const { id } = await start(ids, { reportCards: true });
    const { cards, files } = await cardsDone(id, 2);
    expect(text(cards.find((card: any) => card.agent === 'Ada'), 'unsure')).toBe('The colours.');
    expect(cards.find((card: any) => card.agent === 'Bo')).toMatchObject({ status: 'unread', detail: 'It went fine.' });
    expect(asked()).toHaveLength(4);
    expect(files).toEqual([]);
  });

  it('gets past a rate limit, and says why when a provider refuses', async () => {
    let limited = true;
    const { ids } = await team(withCards((request) => {
      if (agentName(request) === 'Bo') return { status: 400, error: { message: 'No such thing.' } };
      if (limited) { limited = false; return { status: 429 }; }
      return { text: '{"stuck":null}' };
    }), ['Ada', 'Bo'], { maxConcurrent: 1 });
    const { id } = await start(ids, { reportCards: true });
    const { cards } = await cardsDone(id, 2);
    expect(cards.find((card: any) => card.agent === 'Ada').status).toBe('answered');
    expect(cards.find((card: any) => card.agent === 'Bo')).toMatchObject({ status: 'unable', detail: expect.stringContaining('No such thing.') });
  });

  it('respects the spending cap and gives up on an agent that never answers', async () => {
    vi.stubEnv('TOGETHERNESS_CARD_TIMEOUT_MS', '150');
    const { ids, conn } = await team(withCards(() => ({ delayMs: 60_000 })), ['Ada']);
    const { id } = await start(ids, { reportCards: true });
    expect((await cardsDone(id, 1)).cards[0]).toMatchObject({ status: 'unable', detail: 'It took too long to answer.' });
    await h!.api('PATCH', `/connections/${conn}`, { capNoMore: 0.0000001, capStop: 1 });
    await askable(id);
    await h!.api('POST', `/runs/${id}/cards`);
    expect((await cardsDone(id, 2)).cards[0].detail).toMatch(/spending cap/);
    expect(asked()).toHaveLength(1);
    expect(asked()[0]!.messages.at(-1)!.content).not.toContain('teammates:');
  });

  it('shows the record beside the answers, and never shows cards to a team that is brought back', async () => {
    const { ids } = await team(withCards(() => ({ text: '{"stuck":"SECRET","teammates":[{"name":"Bo","assessment":"SECRET"}]}' }), (request) => {
      if (agentName(request) === 'Ada' && !JSON.stringify(request.messages).includes('nope.txt')) return { toolCalls: [{ name: 'read_file', arguments: { path: 'nope.txt' } }] };
      return { toolCalls: [{ name: 'finish_turn', arguments: { action: 'wait' } }] };
    }));
    const { id } = await start(ids, { reportCards: true });
    const ada = (await cardsDone(id, 2)).cards.find((card: any) => card.agent === 'Ada');
    expect(ada.record).toContain('1 tool call refused (read_file 1)');
    const before = h!.fake.requests.length;
    await h!.api('POST', `/runs/${id}/reassemble`, { body: 'One more thing.' });
    await runEnded(h!, id);
    await askable(id);
    const later = h!.fake.requests.slice(before);
    expect(later.length).toBeGreaterThan(0);
    expect(later.some(isCard)).toBe(false);
    expect(JSON.stringify(later)).not.toContain('SECRET');
  });

  it('works with models that call tools through JSON text', async () => {
    const { ids } = await team(withCards(() => ({ text: '{"missing":"The style guide."}' })), ['Ada', 'Bo'], { toolMode: 'promptJson' });
    const { id } = await start(ids, { reportCards: true });
    for (const card of (await cardsDone(id, 2)).cards) expect(text(card, 'missing')).toBe('The style guide.');
  });

  it('closes cleanly while agents are answering', async () => {
    const { ids } = await team(withCards(() => ({ delayMs: 60_000 })));
    const { id } = await start(ids, { reportCards: true });
    await h!.waitFor(() => asked().length === 2, 'both to be asked');
    const { dataDir, folder } = h!;
    await h!.close();
    h = await harness({ dataDir, folder });
    const view = await state(id);
    expect(view.cards.map((card: any) => card.status)).toEqual(['unable', 'unable']);
    expect(view.run.canAskForCards).toBe(false);
  });

  it('reads cards leniently but only cards', () => {
    expect(readCard('Here: {"stuck":"N/A","change":["One","Two"],"teammates":[{"name":"ada","assessment":"me"},{"name":"bo","assessment":"none"},null]} done', 'Ada', ['Bo']))
      .toEqual({ stuck: null, unclear: null, missing: null, change: 'One\nTwo', unsure: null, teammates: [] });
    for (const text of ['', 'fine', '[]', '{"tool":"list_files","input":{}}', '{"stuck":']) expect(readCard(text, 'Ada', [])).toBeNull();
  });
});
