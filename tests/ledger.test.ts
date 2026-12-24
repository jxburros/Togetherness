import fs from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Db } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { Providers } from '../server/providers.js';
import { bundledCatalog, findRate } from '../server/rates.js';
import { Ledger } from '../server/usage.js';
import { tempDir } from './helpers.js';

let db: Db;
let ledger: Ledger;
let providers: Providers;
let conn: string;

beforeEach(() => {
  db = new Db(':memory:');
  const hub = new EventHub();
  ledger = new Ledger(db, hub);
  providers = new Providers(db, ledger, hub);
  conn = providers.create({ name: 'Test', provider: 'custom', baseUrl: 'http://127.0.0.1:9/v1', capNoMore: 1, capStop: 2 }).id;
  // 10 per million in, 20 per million out, 1 per million cached
  providers.saveModel(conn, 'm', { inputRate: 10, outputRate: 20, cachedInputRate: 1 });
});

describe('usage ledger', () => {
  it('counts input at dispatch and output while streaming, before any final response', () => {
    const id = ledger.begin({ connectionId: conn, model: 'm', inputTokens: 100_000 });
    expect(ledger.tally(conn)).toBeCloseTo(1.0);
    ledger.addOutput(id, 'x'.repeat(40_000)); // about 10,000 tokens
    const usage = ledger.connectionUsage(conn).current!;
    expect(usage.app.output).toBe(10_000);
    expect(usage.app.estimated).toBe(true);
    expect(usage.inFlight).toBe(1);
    expect(usage.provider.requestsPending).toBe(1);
    expect(ledger.tally(conn)).toBeCloseTo(1.2);
  });

  it('reconciles a request-level provider total once, without counting both readings', () => {
    const id = ledger.begin({ connectionId: conn, model: 'm', inputTokens: 100_000 });
    ledger.addOutput(id, 'x'.repeat(40_000));
    ledger.reconcile(id, { inputTokens: 120_000, outputTokens: 8_000, cachedInputTokens: 20_000, estimated: false }, 'prov-1');
    ledger.finish(id, 'done');
    // 100k fresh at 10, 20k cached at 1, 8k out at 20
    const expected = (100_000 * 10 + 20_000 * 1 + 8_000 * 20) / 1e6;
    expect(ledger.tally(conn)).toBeCloseTo(expected);
    ledger.reconcile(id, { inputTokens: 120_000, outputTokens: 8_000, cachedInputTokens: 20_000, estimated: false });
    expect(ledger.tally(conn)).toBeCloseTo(expected);
    const usage = ledger.connectionUsage(conn).current!;
    // Both readings are kept side by side.
    expect(usage.app.input).toBe(100_000);
    expect(usage.provider.input).toBe(120_000);
    expect(usage.provider.requestsReported).toBe(1);
    expect(usage.capTally).toBeCloseTo(expected);
  });

  it('ignores estimated usage as a provider report', () => {
    const id = ledger.begin({ connectionId: conn, model: 'm', inputTokens: 1000 });
    expect(ledger.reconcile(id, { inputTokens: 5, outputTokens: 5, estimated: true })).toBe(false);
    expect(ledger.connectionUsage(conn).current!.provider.requestsReported).toBe(0);
  });

  it('applies a rate change to future requests only', () => {
    const first = ledger.begin({ connectionId: conn, model: 'm', inputTokens: 100_000 });
    ledger.finish(first, 'done');
    providers.saveModel(conn, 'm', { inputRate: 100 });
    const second = ledger.begin({ connectionId: conn, model: 'm', inputTokens: 100_000 });
    ledger.finish(second, 'done');
    expect(ledger.tally(conn)).toBeCloseTo(1 + 10);
    // Later reconciliation of the first request still uses the rates it was dispatched with.
    ledger.reconcile(first, { inputTokens: 200_000, outputTokens: 0, estimated: false });
    expect(ledger.tally(conn)).toBeCloseTo(2 + 10);
  });

  it('puts a late report after Archive & Reset into the archived cycle', () => {
    const id = ledger.begin({ connectionId: conn, model: 'm', inputTokens: 100_000 });
    ledger.archiveAndReset(conn);
    expect(ledger.tally(conn)).toBe(0);
    ledger.addOutput(id, 'x'.repeat(4000));
    ledger.reconcile(id, { inputTokens: 300_000, outputTokens: 0, estimated: false });
    ledger.finish(id, 'done');
    const usage = ledger.connectionUsage(conn);
    expect(usage.current!.requests).toBe(0);
    expect(ledger.tally(conn)).toBe(0);
    expect(usage.archived).toHaveLength(1);
    expect(usage.archived[0]!.capTally).toBeCloseTo(3);
    // Caps survive the reset.
    expect(ledger.capState(conn)).toMatchObject({ capNoMore: 1, capStop: 2, noMore: false, stop: false });
  });

  it('keeps the latest tally of a canceled request and accepts later reconciliation', () => {
    const id = ledger.begin({ connectionId: conn, model: 'm', inputTokens: 50_000 });
    ledger.addOutput(id, 'x'.repeat(20_000));
    ledger.finish(id, 'canceled');
    expect(ledger.tally(conn)).toBeCloseTo(0.5 + 0.1);
    ledger.reconcile(id, { inputTokens: 50_000, outputTokens: 1_000, estimated: false });
    expect(ledger.tally(conn)).toBeCloseTo(0.5 + 0.02);
  });

  it('reports both cap thresholds from the observed tally', () => {
    const id = ledger.begin({ connectionId: conn, model: 'm', inputTokens: 99_000 });
    expect(ledger.capState(conn)).toMatchObject({ noMore: false, stop: false });
    ledger.addOutput(id, 'x'.repeat(4000));
    expect(ledger.capState(conn)).toMatchObject({ noMore: true, stop: false });
    ledger.reconcile(id, { inputTokens: 200_000, outputTokens: 0, estimated: false });
    expect(ledger.capState(conn)).toMatchObject({ noMore: true, stop: true });
  });

  it('lets a local connection run at a zero rate and never reach a positive cap', () => {
    const local = providers.create({ name: 'Local', provider: 'ollama', capNoMore: 0.01, capStop: 0.01 }).id;
    providers.saveModel(local, 'llama', {});
    const id = ledger.begin({ connectionId: local, model: 'llama', inputTokens: 5_000_000 });
    ledger.addOutput(id, 'x'.repeat(1_000_000));
    expect(ledger.capState(local)).toMatchObject({ tally: 0, noMore: false, stop: false });
  });

  it('refuses a managed model with no rate and rejects invalid caps', () => {
    providers.saveModel(conn, 'unpriced', {});
    expect(ledger.ratesFor(conn, 'unpriced')).toBeNull();
    expect(() => providers.update(conn, { capNoMore: 0 })).toThrow(/positive/);
    expect(() => providers.update(conn, { capNoMore: 3, capStop: 2 })).toThrow(/may not be lower/);
    expect(() => providers.update(conn, { capNoMore: 2, capStop: 2 })).not.toThrow();
  });
});

describe('rate catalog', () => {
  it('seeds rates for known models and matches dated ids', () => {
    const catalog = bundledCatalog();
    expect(catalog.entries.length).toBeGreaterThan(10);
    const entry = findRate(catalog, 'anthropic', 'claude-sonnet-5-6');
    expect(entry).toMatchObject({ input: 2, output: 10 });
    expect(findRate(catalog, 'anthropic', 'claude-haiku-4-5-20251001')?.model).toBe('claude-haiku-4-5');
    expect(findRate(catalog, 'anthropic', 'not-a-model')).toBeNull();
    expect(findRate(catalog, 'openai', 'gpt-5.4-2026-03-05')?.model).toBe('gpt-5.4');
    // A longer name is another model, whose price is not known.
    expect(findRate(catalog, 'openai', 'gpt-4o-mini-tts')).toBeNull();
    expect(findRate(catalog, 'anthropic', 'claude-opus-5-7')).toBeNull();
  });

  it('lists every model once, with a source and prices that make sense', () => {
    const { entries } = bundledCatalog();
    expect(new Set(entries.map((entry) => `${entry.provider} ${entry.model}`)).size).toBe(entries.length);
    for (const entry of entries) {
      const name = `${entry.provider} ${entry.model}`;
      expect(entry.source, name).toMatch(/^https:/);
      // Dollars per million tokens: anything above this is a slip of units.
      expect(Math.max(entry.input, entry.output, entry.cacheWrite ?? 0), name).toBeLessThan(1000);
      expect(entry.cachedInput ?? 0, name).toBeLessThanOrEqual(entry.input);
    }
  });

  it('gives a model that is added its price', () => {
    const anthropic = providers.create({ name: 'Claude', provider: 'anthropic', capNoMore: 5, capStop: 6 }).id;
    providers.saveModel(anthropic, 'claude-sonnet-5-6', {});
    const model = providers.view(providers.row(anthropic)!).models[0]!;
    expect(model).toMatchObject({ inputRate: 2, outputRate: 10, rateSource: 'catalog', runnable: true });
  });
});

describe('live estimate for hidden reasoning', () => {
  const ask = (extra: Record<string, unknown> = {}) => ledger.begin({ connectionId: conn, runId: 'r', agentId: 'a', model: 'm', inputTokens: 10_000, forecast: { maxOutput: 50_000 }, ...extra });
  const app = () => ledger.connectionUsage(conn).current!.app;

  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => {
    ledger.close();
    vi.useRealTimers();
  });

  it('climbs while nothing is streamed, learns the pace, and gives way to the reported figure', () => {
    const first = ask();
    vi.advanceTimersByTime(5000);
    expect(app().output).toBe(0); // not accepted yet, so nothing is being generated
    ledger.accepted(first);
    vi.advanceTimersByTime(5000);
    expect(app().output).toBe(600); // 60 a second since it was sent
    expect(ledger.tally(conn)).toBeCloseTo((10_000 * 10 + 600 * 20) / 1e6);
    ledger.reconcile(first, { inputTokens: 10_000, outputTokens: 2_000, cachedInputTokens: 8_000, estimated: false });
    ledger.finish(first, 'done');
    const settled = (2_000 * 10 + 8_000 * 1 + 2_000 * 20) / 1e6;
    expect(ledger.tally(conn)).toBeCloseTo(settled);

    // 2,000 tokens in 10 seconds: 200 a second from now on, with 80% of the input cached.
    const second = ask();
    ledger.accepted(second);
    expect(ledger.tally(conn) - settled).toBeCloseTo((2_000 * 10 + 8_000 * 1) / 1e6);
    vi.advanceTimersByTime(3000);
    expect(ledger.tally(conn) - settled).toBeCloseTo((2_000 * 10 + 8_000 * 1 + 600 * 20) / 1e6);
    // Never past what the model may produce.
    vi.advanceTimersByTime(20 * 60_000);
    expect(app().output).toBe(600 + 50_000);
  });

  it('allows for cached input on providers that stream everything too', () => {
    const plain = { forecast: undefined };
    const first = ask(plain);
    expect(ledger.tally(conn)).toBeCloseTo((10_000 * 10) / 1e6); // nothing to go by yet
    ledger.reconcile(first, { inputTokens: 10_000, outputTokens: 0, cachedInputTokens: 9_000, estimated: false });
    ledger.finish(first, 'done');
    const settled = ledger.tally(conn);
    const second = ask(plain);
    expect(ledger.tally(conn) - settled).toBeCloseTo((1_000 * 10 + 9_000 * 1) / 1e6);
    // Refused outright, so it is not billed.
    ledger.finish(second, 'error', 'HTTP 400', true);
    expect(ledger.tally(conn)).toBeCloseTo(settled);
  });

  it('follows the visible output when there is more of it, and keeps the estimate of a canceled request', () => {
    const id = ask();
    ledger.accepted(id);
    ledger.addOutput(id, 'x'.repeat(4_000));
    vi.advanceTimersByTime(1000);
    expect(app().output).toBe(1_000);
    vi.advanceTimersByTime(29_000);
    ledger.finish(id, 'canceled');
    expect(app().output).toBe(1_800);
  });

  it('charges nothing for a refused request and leaves other providers to their visible count', () => {
    ledger.finish(ask(), 'error', 'HTTP 429', true);
    expect(ledger.tally(conn)).toBe(0);
    const other = ask({ forecast: undefined });
    ledger.accepted(other);
    vi.advanceTimersByTime(30_000);
    expect(app().output).toBe(0);
  });
});

describe('bringing a database up to date', () => {
  it('does all of it or nothing', () => {
    const file = path.join(tempDir('db'), 'app.sqlite');
    const store = new Db(file);
    const columns = () => store.all<{ name: string }>('PRAGMA table_info(runs)').map((column) => column.name);
    // As an earlier build left it, with something in the way of a late step.
    store.raw.exec('ALTER TABLE runs DROP COLUMN options; ALTER TABLE runs DROP COLUMN archived_at; PRAGMA user_version = 0; ALTER TABLE models RENAME COLUMN max_output_tokens TO other');
    expect(() => new Db(file)).toThrow();
    expect(columns()).not.toContain('options');
    store.raw.exec('ALTER TABLE models RENAME COLUMN other TO max_output_tokens');
    new Db(file).close();
    expect(columns()).toEqual(expect.arrayContaining(['options', 'archived_at']));
    store.close();
  });
});

describe('output limit', () => {
  it('defaults to 50,000 and moves models left at the old default once', () => {
    const file = path.join(tempDir('db'), 'app.sqlite');
    const limit = (from: Db) => from.get<{ max_output_tokens: number }>("SELECT max_output_tokens FROM models WHERE model = 'm'")!.max_output_tokens;
    let store = new Db(file);
    const hub = new EventHub();
    const own = new Providers(store, new Ledger(store, hub), hub);
    const id = own.create({ name: 'T', provider: 'openai', capNoMore: 1, capStop: 2 }).id;
    own.saveModel(id, 'm', {});
    expect(limit(store)).toBe(50_000);
    own.saveModel(id, 'm', { maxOutputTokens: 16_000 });
    store.raw.exec('PRAGMA user_version = 0; ALTER TABLE requests DROP COLUMN app_cached'); // as an earlier build left it
    store.close();
    store = new Db(file);
    expect(limit(store)).toBe(50_000);
    store.run('UPDATE models SET max_output_tokens = 16000');
    store.close();
    store = new Db(file);
    expect(limit(store)).toBe(16_000);
    store.close();
    fs.rmSync(path.dirname(file), { recursive: true, force: true });
  });
});
