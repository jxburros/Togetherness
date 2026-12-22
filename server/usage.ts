import type { Usage } from '@jxburros/ai-nugget';
import { newId, type Db } from './db.js';
import type { EventHub } from './events.js';

export interface RateSnapshot {
  input: number;
  output: number;
  cached: number | null;
  cacheWrite: number | null;
  currency: string;
}

interface RequestRow {
  id: string;
  connection_id: string;
  cycle_id: string;
  run_id: string | null;
  model: string;
  status: string;
  app_input: number;
  app_output: number;
  app_estimated: number;
  prov_input: number | null;
  prov_output: number | null;
  prov_cached: number | null;
  prov_cache_write: number | null;
  rate_input: number;
  rate_output: number;
  rate_cached: number | null;
  rate_cache_write: number | null;
}

interface LiveRequest {
  id: string;
  connectionId: string;
  cycleId: string;
  outputChars: number;
  row: RequestRow;
  dirty: boolean;
}

const PER_MILLION = 1_000_000;

/** Cost of the app's own count for a request, at the rates snapshotted when it was dispatched. */
export function appCost(row: Pick<RequestRow, 'app_input' | 'app_output' | 'rate_input' | 'rate_output'>): number {
  return (row.app_input * row.rate_input + row.app_output * row.rate_output) / PER_MILLION;
}

/** Cost of the provider-reported usage for a request, or null when the provider has not reported it. */
export function providerCost(row: RequestRow): number | null {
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
  ) / PER_MILLION;
}

/**
 * What a request counts for against the provider caps: the provider's own
 * figure once it has reported one for this request, the app's live count until
 * then. Never both.
 */
export function cappedCost(row: RequestRow): number {
  return providerCost(row) ?? appCost(row);
}

export interface CycleUsage {
  cycleId: string;
  startedAt: number;
  archivedAt: number | null;
  requests: number;
  inFlight: number;
  capTally: number;
  app: { input: number; output: number; cost: number; estimated: boolean };
  provider: { input: number; output: number; cached: number; cacheWrite: number; cost: number; requestsReported: number; requestsPending: number };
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
  private listeners = new Set<(connectionId: string) => void>();
  private flushTimer: NodeJS.Timeout | undefined;

  constructor(private db: Db, private hub: EventHub) {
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

  ratesFor(connectionId: string, model: string): RateSnapshot | null {
    const conn = this.db.get<{ kind: string; currency: string }>('SELECT kind, currency FROM connections WHERE id = ?', connectionId);
    if (!conn) return null;
    const row = this.db.get<{ input_rate: number | null; output_rate: number | null; cached_input_rate: number | null; cache_write_rate: number | null }>(
      'SELECT input_rate, output_rate, cached_input_rate, cache_write_rate FROM models WHERE connection_id = ? AND model = ?', connectionId, model,
    );
    if (row && row.input_rate !== null && row.output_rate !== null) {
      return { input: row.input_rate, output: row.output_rate, cached: row.cached_input_rate, cacheWrite: row.cache_write_rate, currency: conn.currency };
    }
    // A local connection may run at a zero API rate. A managed model has to
    // have a rate before it can be measured against a dollar cap.
    if (conn.kind === 'local') return { input: row?.input_rate ?? 0, output: row?.output_rate ?? 0, cached: null, cacheWrite: null, currency: conn.currency };
    return null;
  }

  begin(info: { connectionId: string; runId?: string; agentId?: string; agentName?: string; model: string; attempt?: number; inputTokens: number }): string {
    const conn = this.db.get<{ cycle_id: string }>('SELECT cycle_id FROM connections WHERE id = ?', info.connectionId);
    if (!conn) throw new Error('Unknown connection');
    const rates = this.ratesFor(info.connectionId, info.model);
    if (!rates) throw new Error(`No rate is set for ${info.model}.`);
    const id = newId('req');
    const row: RequestRow = {
      id,
      connection_id: info.connectionId,
      cycle_id: conn.cycle_id,
      run_id: info.runId ?? null,
      model: info.model,
      status: 'in_flight',
      app_input: Math.max(0, Math.round(info.inputTokens)),
      app_output: 0,
      app_estimated: 1,
      prov_input: null,
      prov_output: null,
      prov_cached: null,
      prov_cache_write: null,
      rate_input: rates.input,
      rate_output: rates.output,
      rate_cached: rates.cached,
      rate_cache_write: rates.cacheWrite,
    };
    this.db.run(
      `INSERT INTO requests (id, connection_id, cycle_id, run_id, agent_id, agent_name, model, attempt, status, started_at, app_input, app_output, app_estimated,
        rate_input, rate_output, rate_cached, rate_cache_write, currency)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'in_flight', ?, ?, 0, 1, ?, ?, ?, ?, ?)`,
      id, row.connection_id, row.cycle_id, row.run_id, info.agentId ?? null, info.agentName ?? null, info.model, info.attempt ?? 1, Date.now(), row.app_input,
      rates.input, rates.output, rates.cached, rates.cacheWrite, rates.currency,
    );
    this.live.set(id, { id, connectionId: row.connection_id, cycleId: row.cycle_id, outputChars: 0, row, dirty: false });
    this.changed(row.connection_id);
    return id;
  }

  /** Streamed output (answer text, reasoning, tool-call arguments) as it arrives. */
  addOutput(id: string, text: string): void {
    const live = this.live.get(id);
    if (!live || !text) return;
    live.outputChars += text.length;
    const tokens = Math.ceil(live.outputChars / 4);
    if (tokens === live.row.app_output) return;
    live.row.app_output = tokens;
    live.dirty = true;
    this.scheduleFlush();
    this.changed(live.connectionId);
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
    this.db.run(
      'UPDATE requests SET prov_input = ?, prov_output = ?, prov_cached = ?, prov_cache_write = ?, prov_reported_at = ?, provider_request_id = COALESCE(?, provider_request_id) WHERE id = ?',
      row.prov_input, row.prov_output, row.prov_cached, row.prov_cache_write, Date.now(), providerRequestId ?? null, id,
    );
    if (!live && this.settled.has(row.cycle_id)) {
      this.settled.set(row.cycle_id, (this.settled.get(row.cycle_id) ?? 0) + cappedCost(row) - before);
    }
    this.changed(row.connection_id);
    return true;
  }

  /** `refused` marks a request the provider turned away before running it (a rate limit), which costs nothing. */
  finish(id: string, status: 'done' | 'error' | 'canceled', error?: string, refused = false): void {
    const live = this.live.get(id);
    if (!live) return;
    if (refused && live.row.app_output === 0) live.row.app_input = 0;
    this.live.delete(id);
    this.db.run('UPDATE requests SET status = ?, finished_at = ?, app_input = ?, app_output = ?, error = ? WHERE id = ?', status, Date.now(), live.row.app_input, live.row.app_output, error ?? null, id);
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
      app: { input: 0, output: 0, cost: 0, estimated: false },
      provider: { input: 0, output: 0, cached: 0, cacheWrite: 0, cost: 0, requestsReported: 0, requestsPending: 0 },
    };
    for (const stored of rows) {
      const row = this.live.get(stored.id)?.row ?? stored;
      if (row.status === 'in_flight') usage.inFlight += 1;
      usage.capTally += cappedCost(row);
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

  close(): void {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushLive();
  }
}

/** Rough prompt size for the app tally at dispatch time. */
export function estimateRequestTokens(messages: Array<{ content: unknown; toolCalls?: unknown }>, tools: unknown): number {
  let chars = tools ? JSON.stringify(tools).length : 0;
  for (const message of messages) {
    chars += typeof message.content === 'string' ? message.content.length : JSON.stringify(message.content ?? '').length;
    if (message.toolCalls) chars += JSON.stringify(message.toolCalls).length;
    chars += 8;
  }
  return Math.ceil(chars / 4);
}
