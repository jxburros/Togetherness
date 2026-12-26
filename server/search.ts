import crypto from 'node:crypto';
import type { Db } from './db.js';
import type { EventHub } from './events.js';
import { InputError, type Providers } from './providers.js';
import type { Ledger } from './usage.js';

/**
 * Finding things in everything that runs left behind: directives, handoffs,
 * posts, global boards, diaries and the user's notes. By words it always works.
 * By meaning it needs an embedding model, which turns each text into numbers
 * that are close for texts that mean something alike. One on the user's own
 * computer is meant: whatever is searched is sent to it, private things too.
 *
 * Only the user searches. Agents are not given any of this.
 */

export type FoundKind = 'run' | 'handoff' | 'post' | 'global' | 'diary' | 'note';
interface Item { key: string; kind: FoundKind; title: string; body: string; link: string; at: number; by: string | null }
export interface Found extends Omit<Item, 'body' | 'key'> { text: string; /** How alike in meaning, from 0 to 1. Null for one found by its words. */ alike: number | null }

/** What is sent of one text. The beginning says what it is about. */
const MAX_CHARS = 6000;
const BATCH = 32;
const MAX_RESULTS = 60;
/** Less alike than this is chance. */
const LEAST_ALIKE = 0.3;
const SNIPPET = 260;

export class Search {
  private busy: { done: number; total: number } | null = null;
  private error: string | null = null;
  private stopped = new AbortController();
  private working: Promise<void> | null = null;

  constructor(private db: Db, private hub: EventHub, private providers: Providers, private ledger: Ledger) {}

  private chosen(): { connectionId: string; model: string } | null {
    const ref = this.db.getSetting<{ connectionId: string; model: string } | null>('search.model', null);
    return ref && this.providers.row(ref.connectionId) && this.providers.models(ref.connectionId).some((model) => model.model === ref.model && model.enabled) ? ref : null;
  }

  choose(input: unknown): void {
    if (this.busy) throw new InputError('Wait until the texts have been read.');
    const ref = input as { connectionId?: unknown; model?: unknown } | null;
    if (!ref) { this.db.setSetting('search.model', null); this.db.run('DELETE FROM search_vectors'); this.hub.emit('search'); return; }
    const connectionId = String(ref.connectionId ?? '');
    const model = String(ref.model ?? '');
    if (!this.providers.row(connectionId) || !this.providers.models(connectionId).some((one) => one.model === model)) throw new InputError('Choose an embedding model that is on one of your connections.');
    if (!this.ledger.ratesFor(connectionId, model)) throw new InputError(`${model} needs a price first. Enter it under Providers.`);
    this.db.setSetting('search.model', { connectionId, model });
    this.error = null;
    this.hub.emit('search');
  }

  /** Everything there is to find, as it is now. */
  private items(): Item[] {
    const runs = new Map(this.db.all<{ id: string; number: number; title: string | null; directive: string; started_at: number }>('SELECT id, number, title, directive, started_at FROM runs WHERE deleted_at IS NULL').map((run) => [run.id, { ...run, name: run.title ?? `Run ${run.number}` }]));
    const on = (id: string) => runs.get(id)?.name ?? 'A deleted run';
    return [
      ...[...runs.values()].map((run): Item => ({ key: `run ${run.id}`, kind: 'run', title: run.name, body: run.directive, link: `/run/${run.id}`, at: run.started_at, by: null })),
      ...this.db.all<{ id: number; run_id: string; proposer_name: string; body: string; created_at: number }>("SELECT id, run_id, proposer_name, body, created_at FROM handoffs WHERE status = 'accepted'").map((row): Item => ({ key: `handoff ${row.id}`, kind: 'handoff', title: `Handoff of ${on(row.run_id)}`, body: row.body, link: `/run/${row.run_id}`, at: row.created_at, by: row.proposer_name })),
      ...this.db.all<{ id: number; run_id: string; number: number; author_name: string; body: string; created_at: number }>("SELECT id, run_id, number, author_name, body, created_at FROM posts WHERE kind != 'system'").map((row): Item => ({ key: `post ${row.id}`, kind: 'post', title: `#${row.number} on ${on(row.run_id)}`, body: row.body, link: `/run/${row.run_id}/board`, at: row.created_at, by: row.author_name })),
      ...this.db.all<{ id: number; board_id: string; board: string; title: string | null; agent_name: string; body: string; created_at: number }>('SELECT p.id, p.board_id, b.name AS board, p.title, p.agent_name, p.body, p.created_at FROM global_posts p JOIN global_boards b ON b.id = p.board_id WHERE p.hidden_at IS NULL AND p.deleted_at IS NULL').map((row): Item => ({ key: `global ${row.id}`, kind: 'global', title: `${row.title ?? 'A reply'} on ${row.board}`, body: row.body, link: `/global/${row.board_id}`, at: row.created_at, by: row.agent_name })),
      ...this.db.all<{ id: number; run_id: string; agent_id: string; agent_name: string; body: string; created_at: number }>('SELECT id, run_id, agent_id, agent_name, body, created_at FROM diary_entries WHERE hidden_at IS NULL').map((row): Item => ({ key: `diary ${row.id}`, kind: 'diary', title: `Diary, ${on(row.run_id)}`, body: row.body, link: `/agents/${row.agent_id}/diary`, at: row.created_at, by: row.agent_name })),
      ...this.db.all<{ id: number; agent_id: string; name: string; body: string; created_at: number }>('SELECT n.id, n.agent_id, a.name, n.body, n.created_at FROM agent_notes n JOIN agents a ON a.id = n.agent_id').map((row): Item => ({ key: `note ${row.id}`, kind: 'note', title: `Your note about ${row.name}`, body: row.body, link: `/agents/${row.agent_id}/notes`, at: row.created_at, by: null })),
    ].filter((item) => item.body.trim());
  }

  private textOf(item: Item): string { return `${item.title}\n${item.body}`.slice(0, MAX_CHARS); }
  private hashOf(item: Item, ref: { connectionId: string; model: string }): string { return crypto.createHash('sha256').update(`${ref.connectionId}\0${ref.model}\0${this.textOf(item)}`).digest('hex'); }

  /** Texts the model has not read yet, or not as they are now. */
  private unread(ref: { connectionId: string; model: string }): Array<{ item: Item; hash: string }> {
    const have = new Map(this.db.all<{ key: string; hash: string }>('SELECT key, hash FROM search_vectors').map((row) => [row.key, row.hash]));
    return this.items().map((item) => ({ item, hash: this.hashOf(item, ref) })).filter(({ item, hash }) => have.get(item.key) !== hash);
  }

  state() {
    const ref = this.chosen();
    return {
      model: ref, busy: this.busy, error: this.error, unread: ref ? this.unread(ref).length : 0,
      models: this.providers.list().flatMap((connection) => connection.models.filter((model) => model.enabled && model.kinds.includes('embedding')).map((model) => ({ connectionId: connection.id, connection: connection.name, model: model.model, local: connection.kind === 'local', runnable: model.runnable }))),
    };
  }

  private async embed(ref: { connectionId: string; model: string }, texts: string[]): Promise<Float32Array[]> {
    const row = this.providers.row(ref.connectionId)!;
    if (this.ledger.capState(row.id).noMore) throw new InputError(`${row.name} is at its spending cap.`);
    const verdict = this.ledger.free.next(row.id, ref.model, 'as_set', 0);
    if ('blocked' in verdict) throw new InputError(verdict.blocked);
    const id = this.ledger.begin({ connectionId: row.id, model: ref.model, purpose: 'search', inputTokens: Math.ceil(texts.reduce((sum, text) => sum + text.length, 0) / 4), free: verdict.pay ? null : verdict.allowance });
    let failure: string | null = null;
    try {
      const { embeddings, usage } = await this.providers.handler.embed(this.providers.connection(row), { model: ref.model, input: texts, signal: this.stopped.signal });
      if (usage) this.ledger.reconcile(id, usage);
      if (embeddings.length !== texts.length || embeddings.some((one) => !one.length || one.some((value) => !Number.isFinite(value)))) throw new InputError(`${ref.model} did not answer with numbers for each text. It may not be an embedding model.`);
      return embeddings.map((one) => { const length = Math.hypot(...one) || 1; return Float32Array.from(one, (value) => value / length); });
    } catch (error) {
      failure = error instanceof InputError ? error.message : `${row.name}: ${(error as Error | null)?.message ?? 'the request failed'}`;
      throw new InputError(failure);
    } finally { this.ledger.finish(id, failure ? 'error' : 'done', failure ?? undefined); }
  }

  /** Have the model read what is new. It goes on by itself; `state` says how far it is. */
  read(): void {
    const ref = this.chosen();
    if (!ref) throw new InputError('Choose an embedding model first.');
    if (this.busy) return;
    const unread = this.unread(ref);
    const keys = new Set(this.items().map((item) => item.key));
    for (const { key } of this.db.all<{ key: string }>('SELECT key FROM search_vectors')) if (!keys.has(key)) this.db.run('DELETE FROM search_vectors WHERE key = ?', key);
    this.error = null;
    if (!unread.length) return;
    this.busy = { done: 0, total: unread.length };
    this.hub.emit('search');
    this.working = (async () => {
      for (let at = 0; at < unread.length; at += BATCH) {
        const batch = unread.slice(at, at + BATCH);
        const vectors = await this.embed(ref, batch.map(({ item }) => this.textOf(item)));
        this.db.tx(() => batch.forEach(({ item, hash }, index) => this.db.run('INSERT INTO search_vectors (key, hash, vector) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET hash = excluded.hash, vector = excluded.vector', item.key, hash, Buffer.from(vectors[index]!.buffer))));
        this.busy = { done: Math.min(at + BATCH, unread.length), total: unread.length };
        this.hub.emit('search');
      }
    })().catch((error: unknown) => { if (!this.stopped.signal.aborted) this.error = error instanceof Error ? error.message : String(error); }).finally(() => { this.busy = null; if (!this.stopped.signal.aborted) this.hub.emit('search'); });
  }

  async find(query: string): Promise<{ found: Found[]; meaning: boolean; note: string | null }> {
    const words = query.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 20);
    if (!words.length) return { found: [], meaning: false, note: null };
    const items = this.items();
    const byWords = items.filter((item) => { const text = `${item.title} ${item.by ?? ''} ${item.body}`.toLowerCase(); return words.every((word) => text.includes(word)); }).sort((a, b) => b.at - a.at);
    const ref = this.chosen();
    const found = new Map<string, { item: Item; alike: number | null }>(byWords.slice(0, MAX_RESULTS / 2).map((item) => [item.key, { item, alike: null }]));
    let note: string | null = null;
    if (ref) {
      try {
        const [wanted] = await this.embed(ref, [query.slice(0, MAX_CHARS)]);
        const byKey = new Map(items.map((item) => [item.key, item]));
        const near = this.db.all<{ key: string; hash: string; vector: Uint8Array }>('SELECT key, hash, vector FROM search_vectors').flatMap((row) => {
          const item = byKey.get(row.key);
          const vector = new Float32Array(row.vector.slice().buffer);
          if (!item || vector.length !== wanted!.length) return [];
          let alike = 0;
          for (let index = 0; index < vector.length; index += 1) alike += vector[index]! * wanted![index]!;
          return alike >= LEAST_ALIKE ? [{ item, alike }] : [];
        }).sort((a, b) => b.alike - a.alike);
        for (const one of near) if (found.size < MAX_RESULTS && !found.has(one.item.key)) found.set(one.item.key, one);
      } catch (error) { note = `Only searched by words. ${error instanceof Error ? error.message : ''}`; }
    }
    return {
      meaning: ref !== null && note === null, note,
      found: [...found.values()].map(({ item: { key: _key, body, ...item }, alike }) => ({ ...item, text: snippet(body, words), alike: alike === null ? null : Number(alike.toFixed(2)) })),
    };
  }

  async close(): Promise<void> {
    this.stopped.abort();
    await this.working;
  }
}

/** The part of a text where the first of the words is, or its beginning. */
export function snippet(body: string, words: string[]): string {
  const plain = body.replace(/\s+/g, ' ').trim();
  const low = plain.toLowerCase();
  const at = Math.min(...words.map((word) => { const index = low.indexOf(word); return index < 0 ? Infinity : index; }));
  const from = Number.isFinite(at) && at > SNIPPET / 2 ? at - 80 : 0;
  return `${from ? '…' : ''}${plain.slice(from, from + SNIPPET)}${plain.length > from + SNIPPET ? '…' : ''}`;
}
