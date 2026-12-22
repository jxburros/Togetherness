import { beforeEach, describe, expect, it } from 'vitest';
import { Db } from '../server/db.js';
import { EventHub } from '../server/events.js';
import { Providers } from '../server/providers.js';
import { bundledCatalog, findRate } from '../server/rates.js';
import { Ledger } from '../server/usage.js';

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
    expect(() => providers.update(conn, { capNoMore: 3, capStop: 2 })).toThrow(/at least/);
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
    const anthropic = providers.create({ name: 'Claude', provider: 'anthropic', capNoMore: 5, capStop: 6 }).id;
    providers.saveModel(anthropic, 'claude-sonnet-5-6', {});
    const model = providers.view(providers.row(anthropic)!).models[0]!;
    expect(model).toMatchObject({ inputRate: 2, outputRate: 10, rateSource: 'catalog', runnable: true });
  });
});
