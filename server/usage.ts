import { priceOf } from './media.js';
import type { Usage } from '@jxburros/ai-nugget';
import { newId, type Db } from './db.js';
import type { EventHub } from './events.js';
import { FreeUsage, type Allowance } from './free.js';

export interface RateSnapshot {
  input: number;
  output: number;
  cached: number | null;
  cacheWrite: number | null;
  /** For one picture, minute or page, where a model is priced by those. */
  unit?: number;
  currency: string;
}

export interface RequestRow {
  id: string;
  connection_id: string;
  cycle_id: string;
  run_id: string | null;
  model: string;
  status: string;
  app_input: number;
  app_output: number;
  /** Part of app_input expected to be billed at the cached rate. */
  app_cached: number;
  app_estimated: number;
  prov_input: number | null;
  prov_output: number | null;
  prov_cached: number | null;
  prov_cache_write: number | null;
  rate_input: number;
  rate_output: number;
  rate_cached: number | null;
  rate_cache_write: number | null;
  currency: string;
  /** The allowance it was made on, and 1 if that covered it, 0 if it ran past the end. */
  free: string | null;
  free_share: number;
  /** Pictures, minutes or pages, and the price of one. */
  units: number;
  rate_unit: number;
}

interface LiveRequest {
  id: string;
  connectionId: string;
  cycleId: string;
  outputChars: number;
  startedAt: number;
  /** Set when output is generated out of sight: expected tokens per millisecond, and the most there can be. */
  forecast: { pace: number; max: number } | null;
  accepted: boolean;
  row: RequestRow;
  dirty: boolean;
}

const PER_MILLION = 1_000_000;
/** Tokens per second assumed for a model that has not completed a request yet. A guess; the first report replaces it. */
const FIRST_PACE = 60;
/** How many recent requests a model's pace is taken from. */
const PACE_SAMPLE = 20;
const FORECAST_TICK_MS = 1000;

/** Cost of the app's own count for a request, at the rates snapshotted when it was dispatched. What was free costs nothing. */
export function appCost(row: RequestRow): number {
  return (1 - row.free_share) * appWorth(row);
}

function appWorth(row: RequestRow): number {
  return ((row.app_input - row.app_cached) * row.rate_input + row.app_cached * (row.rate_cached ?? row.rate_input) + row.app_output * row.rate_output) / PER_MILLION + row.units * row.rate_unit;
}

/** Cost of the provider-reported usage for a request, or null when the provider has not reported it. */
export function providerCost(row: RequestRow): number | null {
  const worth = providerWorth(row);
  return worth === null ? null : (1 - row.free_share) * worth;
}

function providerWorth(row: RequestRow): number | null {
  if (row.prov_input === null && row.prov_output === null) return null;
  const input = row.prov_input ?? 0;
  const cached = Math.min(row.prov_cached ?? 0, input);
  const written = Math.min(row.prov_cache_write ?? 0, input - cached);
  const fresh = input - cached - written;
  return (
    fresh * row.rate_input +
    cached * (row.rate_cached ?? row.rate_input) +
    written * (row.rate_cache_write ?? row.rate_input) +
    (row.prov_output ?? 0) * row.rate_output
  ) / PER_MILLION + row.units * row.rate_unit;
}

/**
 * What a request counts for against the provider caps: the provider's own
 * figure once it has reported one for this request, the app's live count until
 * then. Never both.
 */
export function cappedCost(row: RequestRow): number {
  return providerCost(row) ?? appCost(row);
}

/** Tokens and list price, as an allowance counts them. */
const tokensOf = (row: RequestRow) => (row.prov_input === null && row.prov_output === null ? row.app_input + row.app_output : (row.prov_input ?? 0) + (row.prov_output ?? 0));
const worthOf = (row: RequestRow) => providerWorth(row) ?? appWorth(row);

/** cappedCost, for sums the database works out itself. */
export const COST_SQL = `(1 - free_share) * (units * rate_unit + (CASE WHEN prov_input IS NULL AND prov_output IS NULL
  THEN (app_input - app_cached) * rate_input + app_cached * COALESCE(rate_cached, rate_input) + app_output * rate_output
  ELSE (COALESCE(prov_input, 0) - MIN(COALESCE(prov_cached, 0), COALESCE(prov_input, 0)) - MIN(COALESCE(prov_cache_write, 0), COALESCE(prov_input, 0) - MIN(COALESCE(prov_cached, 0), COALESCE(prov_input, 0)))) * rate_input
    + MIN(COALESCE(prov_cached, 0), COALESCE(prov_input, 0)) * COALESCE(rate_cached, rate_input)
    + MIN(COALESCE(prov_cache_write, 0), COALESCE(prov_input, 0) - MIN(COALESCE(prov_cached, 0), COALESCE(prov_input, 0))) * COALESCE(rate_cache_write, rate_input)
    + COALESCE(prov_output, 0) * rate_output END) / 1000000.0)`;

export interface CycleUsage {
  cycleId: string;
  startedAt: number;
  archivedAt: number | null;
  requests: number;
  inFlight: number;
  capTally: number;
  /** Calls made on free usage, and what they would have cost. */
  free: { requests: number; worth: number };
  app: { input: number; output: number; cost: number; estimated: boolean };
  provider: { input: number; output: number; cached: number; cacheWrite: number; cost: number; requestsReported: number; requestsPending: number };
}

export interface RunCost { agentId: string | null; agent: string | null; model: string; currency: string; calls: number; input: number; output: number; cost: number }
export interface Spent { currency: string; cost: number }

function addSpent(to: Spent[], row: RequestRow): void {
  const entry = to.find((candidate) => candidate.currency === row.currency);
  if (entry) entry.cost += cappedCost(row);
  else to.push({ currency: row.currency, cost: cappedCost(row) });
}

export interface CapState {
  tally: number;
  capNoMore: number;
  capStop: number;
  noMore: boolean;
  stop: boolean;
}

/**
 * The request ledger. Every model request gets a row before it is dispatched,
 * with the connection's current cycle and the model's rates frozen onto it.
 * The app count moves while the response streams; the provider's count
 * replaces it for cap purposes when (and if) it arrives, however late.
 */
export class Ledger {
  private live = new Map<string, LiveRequest>();
  private settled = new Map<string, number>();
  /** The same for runs, worked out again after a request of theirs has changed. */
  private settledRuns = new Map<string, Spent[]>();
  private listeners = new Set<(connectionId: string) => void>();
  readonly free: FreeUsage;
  private flushTimer: NodeJS.Timeout | undefined;
  private forecastTimer: NodeJS.Timeout | undefined;

  constructor(private db: Db, private hub: EventHub) {
    this.free = new FreeUsage(db, () => [...this.live.values()].map(({ row, startedAt }) => ({ free: row.free, model: row.model, tokens: tokensOf(row), cost: worthOf(row), started: startedAt })));
    // A request still marked in flight at startup belonged to a process that
    // is gone. Keep its latest tally; it can still be reconciled later.
    this.db.run("UPDATE requests SET status = 'interrupted', finished_at = COALESCE(finished_at, ?) WHERE status = 'in_flight'", Date.now());
  }

  onUpdate(listener: (connectionId: string) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private changed(connectionId: string): void {
    for (const listener of this.listeners) listener(connectionId);
    this.hub.emit('usage');
  }

  /** Call when caps or the cycle change so cap watchers re-evaluate. */
  notify(connectionId: string): void {
    this.changed(connectionId);
  }

  /** `fast` for the provider's faster and dearer service. */
  ratesFor(connectionId: string, model: string, fast = false): RateSnapshot | null {
    const conn = this.db.get<{ kind: string; currency: string }>('SELECT kind, currency FROM connections WHERE id = ?', connectionId);
    if (!conn) return null;
    const row = this.db.get<{ input_rate: number | null; output_rate: number | null; cached_input_rate: number | null; cache_write_rate: number | null; fast_input_rate: number | null; fast_output_rate: number | null; unit_rate: number | null }>(
      'SELECT input_rate, output_rate, cached_input_rate, cache_write_rate, fast_input_rate, fast_output_rate, unit_rate FROM models WHERE connection_id = ? AND model = ?', connectionId, model,
    );
    if (fast) {
      if (!row || row.fast_input_rate === null || row.fast_output_rate === null) return null;
      // Cached input costs the same share of a fresh token's price as it does at the usual speed.
      const times = row.input_rate ? row.fast_input_rate / row.input_rate : null;
      const scaled = (rate: number | null) => (rate === null || times === null ? null : rate * times);
      return { input: row.fast_input_rate, output: row.fast_output_rate, cached: scaled(row.cached_input_rate), cacheWrite: scaled(row.cache_write_rate), currency: conn.currency };
    }
    if (row && row.input_rate !== null && row.output_rate !== null) {
      return { input: row.input_rate, output: row.output_rate, cached: row.cached_input_rate, cacheWrite: row.cache_write_rate, ...(row.unit_rate !== null ? { unit: row.unit_rate } : {}), currency: conn.currency };
    }
    if (row && row.unit_rate !== null) return { input: row.input_rate ?? 0, output: row.output_rate ?? 0, cached: null, cacheWrite: null, unit: row.unit_rate, currency: conn.currency };
    // A local connection may run at a zero API rate. A managed model has to
    // have a rate before it can be measured against a dollar cap.
    if (conn.kind === 'local') return { input: row?.input_rate ?? 0, output: row?.output_rate ?? 0, cached: null, cacheWrite: null, currency: conn.currency };
    // One that never goes beyond what is free needs no price.
    const allowance = this.free.of(connectionId, model);
    if (allowance?.overflow === 'stop' && allowance.value === null) return { input: 0, output: 0, cached: null, cacheWrite: null, currency: conn.currency };
    return null;
  }

  /**
   * `free` is the allowance the call is made on, from `free.next()`; null when it is paid for.
   *
   * `forecast` is for providers that reason without streaming it. The app count
   * then follows a forecast learned from what the provider reported for earlier
   * requests, instead of only what could be seen, until this one is reported.
   */
  begin(info: { connectionId: string; runId?: string; agentId?: string; agentName?: string; model: string; attempt?: number; /** 'card' for report cards and 'decision' for decision models: neither counts towards a run's call limit. */ purpose?: 'card' | 'decision' | 'maker' | 'search'; /** Pictures, minutes or pages, for a model priced by those. */ units?: number; /** Sent for the provider's faster and dearer service. */ fast?: boolean; inputTokens: number; free?: Allowance | null; forecast?: { maxOutput: number | null } }): string {
    const conn = this.db.get<{ cycle_id: string }>('SELECT cycle_id FROM connections WHERE id = ?', info.connectionId);
    if (!conn) throw new Error('Unknown connection');
    const found = this.ratesFor(info.connectionId, info.model, info.fast);
    if (!found) throw new Error(`No ${info.fast ? 'fast ' : ''}rate is set for ${info.model}.`);
    // Decisions are billed for what is read. A model that writes as well has a price for that too.
    const rates = info.purpose === 'decision' ? { ...found, output: 0 } : found;
    const id = newId('req');
    const now = Date.now();
    const appInput = Math.max(0, Math.round(info.inputTokens));
    const row: RequestRow = {
      id,
      connection_id: info.connectionId,
      cycle_id: conn.cycle_id,
      run_id: info.runId ?? null,
      model: info.model,
      status: 'in_flight',
      app_input: appInput,
      app_output: 0,
      app_cached: Math.round(appInput * this.cachedShare(info)),
      app_estimated: 1,
      prov_input: null,
      prov_output: null,
      prov_cached: null,
      prov_cache_write: null,
      rate_input: rates.input,
      rate_output: rates.output,
      rate_cached: rates.cached,
      rate_cache_write: rates.cacheWrite,
      currency: rates.currency,
      free: info.free?.id ?? null,
      free_share: info.free ? 1 : 0,
      units: info.units ?? 0,
      rate_unit: rates.unit ?? 0,
    };
    this.db.run(
      `INSERT INTO requests (id, connection_id, cycle_id, run_id, agent_id, agent_name, model, attempt, status, started_at, app_input, app_cached, app_output, app_estimated,
        rate_input, rate_output, rate_cached, rate_cache_write, currency, purpose, free, free_share, units, rate_unit)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'in_flight', ?, ?, ?, 0, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id, row.connection_id, row.cycle_id, row.run_id, info.agentId ?? null, info.agentName ?? null, info.model, info.attempt ?? 1, now, row.app_input, row.app_cached,
      rates.input, rates.output, rates.cached, rates.cacheWrite, rates.currency, info.purpose ?? null, row.free, row.free_share, row.units, row.rate_unit,
    );
    this.free.sent(info.connectionId, info.model, now);
    this.live.set(id, { id, connectionId: row.connection_id, cycleId: row.cycle_id, outputChars: 0, startedAt: now, accepted: false, row, dirty: false,
      forecast: info.forecast ? { pace: this.pace(info.connectionId, info.model), max: info.forecast.maxOutput ?? Infinity } : null });
    this.changed(row.connection_id);
    return id;
  }

  /** Output tokens per millisecond this model has been producing on this connection, hidden reasoning included. */
  private pace(connectionId: string, model: string): number {
    return this.measured(connectionId, model) ?? FIRST_PACE / 1000;
  }

  /** Output tokens per second in this model's latest requests on this connection, from sending each to its end. Null before there are any. */
  speed(connectionId: string, model: string): number | null {
    const pace = this.measured(connectionId, model);
    return pace === null ? null : Math.max(1, Math.round(pace * 1000));
  }

  private measured(connectionId: string, model: string): number | null {
    const seen = this.db.get<{ tokens: number | null; ms: number | null }>(
      `SELECT SUM(prov_output) AS tokens, SUM(finished_at - started_at) AS ms FROM (
         SELECT prov_output, started_at, finished_at FROM requests
         WHERE connection_id = ? AND model = ? AND status = 'done' AND prov_output > 0 AND finished_at > started_at
         ORDER BY rowid DESC LIMIT ?)`, connectionId, model, PACE_SAMPLE,
    );
    return seen?.tokens && seen.ms ? seen.tokens / seen.ms : null;
  }

  /**
   * How much of this agent's previous request the provider served from cache.
   * Each request repeats the one before it, so the next does about as well.
   */
  private cachedShare(info: { connectionId: string; runId?: string; agentId?: string; model: string }): number {
    if (!info.runId || !info.agentId) return 0;
    const last = this.db.get<{ prov_input: number; prov_cached: number | null }>(
      'SELECT prov_input, prov_cached FROM requests WHERE run_id = ? AND agent_id = ? AND connection_id = ? AND model = ? AND prov_input > 0 ORDER BY rowid DESC LIMIT 1',
      info.runId, info.agentId, info.connectionId, info.model,
    );
    return last ? Math.min(1, (last.prov_cached ?? 0) / last.prov_input) : 0;
  }

  /** The provider took the request, so its output is being generated even if none of it can be seen yet. */
  accepted(id: string): void {
    const live = this.live.get(id);
    if (!live?.forecast) return;
    live.accepted = true;
    if (this.forecastTimer) return;
    this.forecastTimer = setInterval(() => {
      const waiting = [...this.live.values()].filter((entry) => entry.accepted);
      if (waiting.length === 0) {
        clearInterval(this.forecastTimer);
        this.forecastTimer = undefined;
      }
      for (const entry of waiting) if (this.countOutput(entry)) this.changed(entry.connectionId);
    }, FORECAST_TICK_MS);
    this.forecastTimer.unref?.();
  }

  /** Bring a live request's output count up to date. It never goes down before the provider reports. */
  private countOutput(live: LiveRequest): boolean {
    const seen = Math.ceil(live.outputChars / 4);
    const expected = live.forecast && live.accepted ? Math.min(live.forecast.max, Math.round((Date.now() - live.startedAt) * live.forecast.pace)) : 0;
    const tokens = Math.max(seen, expected, live.row.app_output);
    if (tokens === live.row.app_output) return false;
    live.row.app_output = tokens;
    this.share(live.row);
    live.dirty = true;
    this.scheduleFlush();
    return true;
  }

  /**
   * Whether its allowance still covers a request that is under way. One that
   * runs past the end counts as paid for in full: OpenAI bills it like that,
   * and where a provider bills only the rest, the caps are reached early
   * rather than late.
   */
  private share(row: RequestRow): void {
    const allowance = row.free ? this.free.on(row.connection_id).find((candidate) => candidate.id === row.free) : undefined;
    if (!allowance) return;
    const used = this.free.used(allowance, row.model);
    row.free_share = (allowance.tokens !== null && used.tokens > allowance.tokens) || (allowance.value !== null && used.value > allowance.value) ? 0 : 1;
  }

  /** Streamed output (answer text, reasoning, tool-call arguments) as it arrives. */
  addOutput(id: string, text: string): void {
    const live = this.live.get(id);
    if (!live || !text) return;
    live.outputChars += text.length;
    if (this.countOutput(live)) this.changed(live.connectionId);
  }

  /** Total generated characters when the response did not stream them piecemeal. */
  setOutputFloor(id: string, chars: number): void {
    const live = this.live.get(id);
    if (!live || chars <= live.outputChars) return;
    this.addOutput(id, ' '.repeat(chars - live.outputChars));
  }

  private scheduleFlush(): void {
    if (this.flushTimer) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flushLive();
    }, 750);
    this.flushTimer.unref?.();
  }

  private flushLive(): void {
    for (const live of this.live.values()) {
      if (!live.dirty) continue;
      live.dirty = false;
      this.db.run('UPDATE requests SET app_output = ? WHERE id = ?', live.row.app_output, live.id);
    }
  }

  /**
   * Record provider-reported usage for one request. Safe to call for a request
   * that already finished, was canceled, or belongs to an archived cycle: the
   * figure lands on the request's own cycle. Reporting twice replaces the
   * earlier report rather than adding to it.
   */
  reconcile(id: string, usage: Usage, providerRequestId?: string): boolean {
    if (usage.estimated || (usage.inputTokens === undefined && usage.outputTokens === undefined)) return false;
    const live = this.live.get(id);
    const row = live?.row ?? this.db.get<RequestRow>('SELECT * FROM requests WHERE id = ?', id);
    if (!row) return false;
    const before = cappedCost(row);
    row.prov_input = usage.inputTokens ?? 0;
    row.prov_output = usage.outputTokens ?? 0;
    row.prov_cached = usage.cachedInputTokens ?? 0;
    row.prov_cache_write = usage.cacheWriteTokens ?? 0;
    if (live) this.share(row);
    this.db.run(
      'UPDATE requests SET prov_input = ?, prov_output = ?, prov_cached = ?, prov_cache_write = ?, prov_reported_at = ?, provider_request_id = COALESCE(?, provider_request_id) WHERE id = ?',
      row.prov_input, row.prov_output, row.prov_cached, row.prov_cache_write, Date.now(), providerRequestId ?? null, id,
    );
    this.free.changed();
    if (!live && row.run_id) this.settledRuns.delete(row.run_id);
    if (!live && this.settled.has(row.cycle_id)) {
      this.settled.set(row.cycle_id, (this.settled.get(row.cycle_id) ?? 0) + cappedCost(row) - before);
    }
    this.changed(row.connection_id);
    return true;
  }

  /** How much it really was, once the provider has said so. Before the request is finished. */
  setUnits(id: string, units: number): void {
    const live = this.live.get(id);
    if (!live || !Number.isFinite(units) || units < 0) return;
    live.row.units = units;
    this.db.run('UPDATE requests SET units = ? WHERE id = ?', units, id);
  }

  /** `refused` marks a request the provider turned away before running it (a rate limit, an invalid request), which costs nothing. */
  finish(id: string, status: 'done' | 'error' | 'canceled', error?: string, refused = false): void {
    const live = this.live.get(id);
    if (!live) return;
    this.countOutput(live);
    // What a maker is expected to write is a guess of the app's, and nothing a refused one did.
    if (refused && live.row.units > 0) live.outputChars = 0;
    if (refused && live.outputChars === 0) { Object.assign(live.row, { app_input: 0, app_cached: 0, app_output: 0, units: 0 }); this.db.run('UPDATE requests SET units = 0 WHERE id = ?', id); }
    // One that was turned away took nothing of the free usage either.
    if (refused && live.outputChars === 0) Object.assign(live.row, { free: null, free_share: 0 });
    else this.share(live.row);
    this.live.delete(id);
    this.db.run('UPDATE requests SET status = ?, finished_at = ?, app_input = ?, app_cached = ?, app_output = ?, error = ?, free = ?, free_share = ? WHERE id = ?', status, Date.now(), live.row.app_input, live.row.app_cached, live.row.app_output, error ?? null, live.row.free, live.row.free_share, id);
    this.free.changed();
    if (live.row.run_id) this.settledRuns.delete(live.row.run_id);
    if (this.settled.has(live.cycleId)) this.settled.set(live.cycleId, (this.settled.get(live.cycleId) ?? 0) + cappedCost(live.row));
    this.changed(live.connectionId);
  }

  private settledFor(cycleId: string): number {
    const cached = this.settled.get(cycleId);
    if (cached !== undefined) return cached;
    const rows = this.db.all<RequestRow>("SELECT * FROM requests WHERE cycle_id = ? AND status != 'in_flight'", cycleId);
    const total = rows.reduce((sum, row) => sum + cappedCost(row), 0);
    this.settled.set(cycleId, total);
    return total;
  }

  /** The figure the caps are compared with: this cycle's settled requests plus everything in flight. */
  tally(connectionId: string): number {
    const conn = this.db.get<{ cycle_id: string }>('SELECT cycle_id FROM connections WHERE id = ?', connectionId);
    if (!conn) return 0;
    let total = this.settledFor(conn.cycle_id);
    for (const live of this.live.values()) if (live.cycleId === conn.cycle_id) total += cappedCost(live.row);
    return total;
  }

  capState(connectionId: string): CapState {
    const conn = this.db.get<{ cap_no_more: number; cap_stop: number }>('SELECT cap_no_more, cap_stop FROM connections WHERE id = ?', connectionId);
    const tally = this.tally(connectionId);
    const capNoMore = conn?.cap_no_more ?? 0;
    const capStop = conn?.cap_stop ?? 0;
    return { tally, capNoMore, capStop, noMore: tally >= capNoMore, stop: tally >= capStop };
  }

  /** Archive the current tally and start a new one at zero. Caps are untouched. */
  archiveAndReset(connectionId: string): string {
    const conn = this.db.get<{ cycle_id: string }>('SELECT cycle_id FROM connections WHERE id = ?', connectionId);
    if (!conn) throw new Error('Unknown connection');
    this.flushLive();
    const next = newId('cyc');
    const now = Date.now();
    this.db.tx(() => {
      this.db.run('UPDATE cycles SET archived_at = ? WHERE id = ?', now, conn.cycle_id);
      this.db.run('INSERT INTO cycles (id, connection_id, started_at) VALUES (?, ?, ?)', next, connectionId, now);
      this.db.run('UPDATE connections SET cycle_id = ? WHERE id = ?', next, connectionId);
    });
    this.changed(connectionId);
    return next;
  }

  private summarize(rows: RequestRow[], cycle: { id: string; started_at: number; archived_at: number | null }): CycleUsage {
    const usage: CycleUsage = {
      cycleId: cycle.id,
      startedAt: cycle.started_at,
      archivedAt: cycle.archived_at,
      requests: rows.length,
      inFlight: 0,
      capTally: 0,
      free: { requests: 0, worth: 0 },
      app: { input: 0, output: 0, cost: 0, estimated: false },
      provider: { input: 0, output: 0, cached: 0, cacheWrite: 0, cost: 0, requestsReported: 0, requestsPending: 0 },
    };
    for (const stored of rows) {
      const row = this.live.get(stored.id)?.row ?? stored;
      if (row.status === 'in_flight') usage.inFlight += 1;
      usage.capTally += cappedCost(row);
      if (row.free) {
        usage.free.requests += 1;
        usage.free.worth += row.free_share * worthOf(row);
      }
      usage.app.input += row.app_input;
      usage.app.output += row.app_output;
      usage.app.cost += appCost(row);
      if (row.app_estimated) usage.app.estimated = true;
      const reported = providerCost(row);
      if (reported === null) {
        usage.provider.requestsPending += 1;
      } else {
        usage.provider.requestsReported += 1;
        usage.provider.input += row.prov_input ?? 0;
        usage.provider.output += row.prov_output ?? 0;
        usage.provider.cached += row.prov_cached ?? 0;
        usage.provider.cacheWrite += row.prov_cache_write ?? 0;
        usage.provider.cost += reported;
      }
    }
    return usage;
  }

  connectionUsage(connectionId: string): { current: CycleUsage | null; archived: CycleUsage[] } {
    const conn = this.db.get<{ cycle_id: string }>('SELECT cycle_id FROM connections WHERE id = ?', connectionId);
    const cycles = this.db.all<{ id: string; started_at: number; archived_at: number | null }>(
      'SELECT id, started_at, archived_at FROM cycles WHERE connection_id = ? ORDER BY started_at DESC', connectionId,
    );
    let current: CycleUsage | null = null;
    const archived: CycleUsage[] = [];
    for (const cycle of cycles) {
      const rows = this.db.all<RequestRow>('SELECT * FROM requests WHERE cycle_id = ?', cycle.id);
      const summary = this.summarize(rows, cycle);
      if (cycle.id === conn?.cycle_id) current = summary;
      else archived.push(summary);
    }
    return { current, archived };
  }

  /** Usage of one run, per provider connection. */
  runUsage(runId: string): Array<{ connectionId: string; connectionName: string; usage: CycleUsage; byModel: Array<{ model: string; requests: number; cost: number }> }> {
    const rows = this.db.all<RequestRow>('SELECT * FROM requests WHERE run_id = ?', runId);
    const byConnection = new Map<string, RequestRow[]>();
    for (const row of rows) {
      const list = byConnection.get(row.connection_id) ?? [];
      list.push(row);
      byConnection.set(row.connection_id, list);
    }
    return [...byConnection.entries()].map(([connectionId, list]) => {
      const name = this.db.get<{ name: string }>('SELECT name FROM connections WHERE id = ?', connectionId)?.name ?? connectionId;
      const models = new Map<string, { model: string; requests: number; cost: number }>();
      for (const stored of list) {
        const row = this.live.get(stored.id)?.row ?? stored;
        const entry = models.get(row.model) ?? { model: row.model, requests: 0, cost: 0 };
        entry.requests += 1;
        entry.cost += cappedCost(row);
        models.set(row.model, entry);
      }
      return {
        connectionId,
        connectionName: name,
        usage: this.summarize(list, { id: `run:${runId}`, started_at: 0, archived_at: null }),
        byModel: [...models.values()],
      };
    });
  }

  /** What a run has cost so far, per currency, counted the way the caps count: finished requests and everything in flight. */
  spentOn(runId: string): Spent[] {
    let settled = this.settledRuns.get(runId);
    if (!settled) {
      settled = [];
      for (const row of this.db.all<RequestRow>("SELECT * FROM requests WHERE run_id = ? AND status != 'in_flight'", runId)) addSpent(settled, row);
      this.settledRuns.set(runId, settled);
    }
    const total = settled.map((entry) => ({ ...entry }));
    for (const live of this.live.values()) if (live.row.run_id === runId) addSpent(total, live.row);
    return total;
  }

  /** What one request cost, as the caps count it. */
  costOf(id: string): { cost: number; currency: string } {
    const row = this.live.get(id)?.row ?? this.db.get<RequestRow>('SELECT * FROM requests WHERE id = ?', id);
    return row ? { cost: cappedCost(row), currency: row.currency } : { cost: 0, currency: 'USD' };
  }

  /** Which agent and model a run's money went to, most first. Report cards are part of it. */
  costsOf(runId: string): RunCost[] {
    const costs = new Map<string, RunCost>();
    for (const stored of this.db.all<RequestRow & { agent_id: string | null; agent_name: string | null }>('SELECT * FROM requests WHERE run_id = ?', runId)) {
      const row = this.live.get(stored.id)?.row ?? stored;
      const key = JSON.stringify([stored.agent_id, row.model, row.currency]);
      let entry = costs.get(key);
      if (!entry) costs.set(key, entry = { agentId: stored.agent_id, agent: stored.agent_name, model: row.model, currency: row.currency, calls: 0, input: 0, output: 0, cost: 0 });
      entry.calls += 1;
      entry.input += row.prov_input ?? row.app_input;
      entry.output += row.prov_output ?? row.app_output;
      entry.cost += cappedCost(row);
    }
    return [...costs.values()].sort((a, b) => b.cost - a.cost);
  }

  close(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    if (this.forecastTimer) clearInterval(this.forecastTimer);
    this.flushLive();
  }
}

/** Rough prompt size for the app tally at dispatch time. */
/** Providers bill a picture by its size on screen, not its bytes: about this many tokens for the ones agents are shown. */
export const IMAGE_TOKENS = 1500;

/** What one part of a message counts for, in characters: text by its length, anything else by its price. */
export function partChars(part: { type?: string } | null): number {
  if (!part || part.type === 'text' || !part.type) return JSON.stringify(part ?? '').length;
  return (priceOf(part) ?? IMAGE_TOKENS) * 4;
}

/** Characters a message counts for, with each picture at its token price. */
function contentChars(content: unknown): number {
  if (typeof content === 'string') return content.length;
  if (!Array.isArray(content)) return JSON.stringify(content ?? '').length;
  return content.reduce((sum: number, part) => sum + partChars(part), 0);
}

export function estimateRequestTokens(messages: Array<{ content: unknown; toolCalls?: unknown }>, tools: unknown): number {
  let chars = tools ? JSON.stringify(tools).length : 0;
  for (const message of messages) {
    chars += contentChars(message.content);
    if (message.toolCalls) chars += JSON.stringify(message.toolCalls).length;
    chars += 8;
  }
  return Math.ceil(chars / 4);
}
