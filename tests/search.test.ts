import { afterEach, describe, expect, it, vi } from 'vitest';
import { snippet } from '../server/search.js';
import { harness, runEnded, type Harness } from './helpers.js';
import { call, does, finish, script } from './script.js';

let h: Harness | undefined;
afterEach(async () => {
  vi.unstubAllGlobals();
  await h?.close();
  h = undefined;
});

/** Texts about signing in lie one way, texts about bread another. */
const vector = (text: string) => [/sign|login|password/i.test(text) ? 1 : 0, /bread|sourdough|loaf/i.test(text) ? 1 : 0, 0.1];

async function world() {
  const sent: string[] = [];
  const real = globalThis.fetch;
  h = await harness({ brain: script({ Ada: [does(call('post_message', { body: 'The password check rejects valid users.' }), finish('wait'))] }) });
  vi.stubGlobal('fetch', async (input: any, init?: any) => {
    if (!String(input?.url ?? input).endsWith('/embeddings')) return real(input, init);
    const texts = [JSON.parse(init.body).input].flat() as string[];
    sent.push(...texts);
    return Response.json({ data: texts.map((text, index) => ({ index, embedding: vector(text) })), usage: { prompt_tokens: 10, total_tokens: 10 } });
  });
  const conn = await h.addConnection('Fake');
  const ada = await h.addAgent('Ada', conn);
  const { id } = await h.api('POST', '/runs', { directive: 'Repair the login.', agentIds: [ada], folder: h.folder });
  await runEnded(h, id);
  await h.api('POST', `/agents/${ada}/notes`, { body: 'Bakes a fine loaf.' });
  return { conn, ada, id, sent };
}

describe('searching everything', () => {
  it('works by words without any model, in every kind of text', async () => {
    const { id, sent } = await world();
    const { found, meaning } = await h!.api('GET', '/search?q=PASSWORD%20valid');
    expect(meaning).toBe(false);
    expect(found).toMatchObject([{ kind: 'post', by: 'Ada', link: `/run/${id}/board`, text: 'The password check rejects valid users.', alike: null }]);
    expect((await h!.api('GET', '/search?q=loaf')).found).toMatchObject([{ kind: 'note', title: 'Your note about Ada' }]);
    expect((await h!.api('GET', '/search?q=login')).found[0].kind).toBe('run');
    expect((await h!.api('GET', '/search?q=nothing%20like%20it')).found).toEqual([]);
    expect(sent).toEqual([]);
  });

  it('finds by meaning with an embedding model, which reads each text once', async () => {
    const { conn, id, sent } = await world();
    await h!.api('PUT', `/connections/${conn}/models`, { model: 'my-embedder', kind: 'embedding', inputRate: 0.02, outputRate: 0 });
    expect((await h!.api('GET', '/search/state')).models).toMatchObject([{ model: 'my-embedder', runnable: true }]);
    await h!.api('PUT', '/search/model', { model: { connectionId: conn, model: 'my-embedder' } });
    const read = async () => { await h!.api('POST', '/search/read'); return h!.waitFor(async () => { const state = await h!.api('GET', '/search/state'); return !state.busy && state.unread === 0 ? state : null; }, 'the texts to be read'); };
    await read();
    const first = sent.length;
    expect(first).toBe(3);
    await read();
    expect(sent).toHaveLength(first);
    // None of these words is in any of the texts.
    const { found, meaning } = await h!.api('GET', '/search?q=cannot%20sign%20in');
    expect(meaning).toBe(true);
    expect(found.map((one: any) => one.kind).sort()).toEqual(['post', 'run']);
    expect(found[0].alike).toBeGreaterThan(0.9);
    // It is paid for like any call.
    expect(h!.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM requests WHERE purpose = 'search' AND status = 'done'")!.n).toBe(2);
    // What was deleted is not found, nor kept.
    await h!.api('DELETE', `/runs/${id}`);
    expect((await h!.api('GET', '/search?q=cannot%20sign%20in')).found).toEqual([]);
    await h!.api('POST', '/search/read');
    expect(h!.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM search_vectors')!.n).toBe(1);
    await h!.api('PUT', '/search/model', { model: null });
    expect(h!.app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM search_vectors')!.n).toBe(0);
  });

  it('shows the part of a text that has the words', () => {
    expect(snippet('short', ['x'])).toBe('short');
    expect(snippet(`${'a '.repeat(300)}needle ${'b '.repeat(300)}`, ['needle'])).toMatch(/^….*needle.*…$/);
  });
});
