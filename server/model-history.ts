import type { Db } from './db.js';
import { InputError, type Providers } from './providers.js';
import { COST_SQL, type Ledger, type Spent } from './usage.js';

/**
 * What the user has done with one model, over every connection it was reached
 * through. It is worked out from the ledger, which keeps every call, so it
 * also covers models that were taken off a connection and runs that were deleted.
 */

const TOTALS = `COUNT(*) AS calls, COUNT(DISTINCT run_id) AS runs, SUM(CASE WHEN status = 'error' THEN 1 ELSE 0 END) AS failed,
  SUM(COALESCE(prov_input, app_input)) AS input, SUM(COALESCE(prov_output, app_output)) AS output, SUM(COALESCE(prov_cached, app_cached)) AS cached,
  SUM(CASE WHEN free_share > 0 THEN 1 ELSE 0 END) AS free, MIN(started_at) AS first, MAX(started_at) AS last, SUM(${COST_SQL}) AS cost`;

export interface ModelTotals { calls: number; runs: number; failed: number; input: number; output: number; cached: number; free: number; first: number; last: number }
type Totals = ModelTotals & { cost: number; currency: string };

/** Adds up rows of the same thing in several currencies. Money is kept apart. */
function merge(rows: Totals[]): ModelTotals & { spent: Spent[] } {
  const sum = (key: keyof ModelTotals) => rows.reduce((total, row) => total + row[key], 0);
  return {
    calls: sum('calls'), runs: sum('runs'), failed: sum('failed'), input: sum('input'), output: sum('output'), cached: sum('cached'), free: sum('free'),
    first: Math.min(...rows.map((row) => row.first)), last: Math.max(...rows.map((row) => row.last)),
    spent: rows.map((row) => ({ currency: row.currency, cost: row.cost })),
  };
}

function grouped<T extends Totals>(rows: T[], key: (row: T) => string): Array<[T, ReturnType<typeof merge>]> {
  const groups = new Map<string, T[]>();
  for (const row of rows) groups.set(key(row), [...(groups.get(key(row)) ?? []), row]);
  return [...groups.values()].map((group) => [group[0]!, merge(group)]);
}

/** Every model that was ever called or has an agent, latest first. */
export function modelsUsed(db: Db) {
  const agents = new Map(db.all<{ model: string; n: number }>('SELECT model, COUNT(*) AS n FROM agents WHERE deleted_at IS NULL GROUP BY model').map((row) => [row.model, row.n]));
  const used = grouped(db.all<Totals & { model: string }>(`SELECT model, currency, ${TOTALS} FROM requests GROUP BY model, currency`), (row) => row.model)
    .map(([row, totals]) => ({ model: row.model, agents: agents.get(row.model) ?? 0, ...totals }));
  const seen = new Set(used.map((row) => row.model));
  const waiting = [...agents].filter(([model]) => !seen.has(model)).map(([model, n]) => ({ model, agents: n, calls: 0, runs: 0, failed: 0, input: 0, output: 0, cached: 0, free: 0, first: null, last: null, spent: [] as Spent[] }));
  return [...used.sort((a, b) => b.last - a.last), ...waiting.sort((a, b) => a.model.localeCompare(b.model))];
}

export function modelHistory(db: Db, providers: Providers, ledger: Ledger, model: string) {
  const all = db.all<Totals>(`SELECT currency, ${TOTALS} FROM requests WHERE model = ? GROUP BY currency`, model);
  const onConnections = providers.list().filter((connection) => connection.models.some((candidate) => candidate.model === model));
  const agentRows = db.all<{ id: string; name: string; look: number; picture: string | null; model: string; deleted_at: number | null; archived_at: number | null; sunset_at: number | null }>(
    'SELECT id, name, look, picture, model, deleted_at, archived_at, sunset_at FROM agents WHERE model = ? OR lead_model = ? OR id IN (SELECT agent_id FROM requests WHERE model = ?) ORDER BY created_at', model, model, model,
  );
  if (!all.length && !onConnections.length && !agentRows.length) throw new InputError('Nothing is known about this model here.');

  const byAgent = new Map(grouped(db.all<Totals & { agent_id: string }>(`SELECT agent_id, currency, ${TOTALS} FROM requests WHERE model = ? AND agent_id IS NOT NULL GROUP BY agent_id, currency`, model), (row) => row.agent_id).map(([row, totals]) => [row.agent_id, totals]));
  const names = new Map(db.all<{ id: string; name: string; deleted_at: number | null }>('SELECT id, name, deleted_at FROM connections').map((row) => [row.id, row]));
  const runs = grouped(db.all<Totals & { run_id: string }>(`SELECT run_id, currency, ${TOTALS} FROM requests WHERE model = ? AND run_id IS NOT NULL GROUP BY run_id, currency`, model), (row) => row.run_id);
  const about = new Map(db.all<{ id: string; number: number; title: string | null; directive: string; status: string; outcome: string | null; started_at: number; deleted_at: number | null }>(
    'SELECT id, number, title, directive, status, outcome, started_at, deleted_at FROM runs WHERE id IN (SELECT run_id FROM requests WHERE model = ?)', model,
  ).map((row) => [row.id, row]));
  const onRun = new Map<string, string[]>();
  for (const row of db.all<{ run_id: string; agent_name: string }>('SELECT DISTINCT run_id, agent_name FROM requests WHERE model = ? AND run_id IS NOT NULL AND agent_name IS NOT NULL', model)) onRun.set(row.run_id, [...(onRun.get(row.run_id) ?? []), row.agent_name]);

  return {
    model,
    /** What it is now, where it can be used. */
    here: onConnections.map((connection) => ({ id: connection.id, name: connection.name, currency: connection.currency, ...connection.models.find((candidate) => candidate.model === model)!, speed: ledger.speed(connection.id, model) })),
    totals: all.length ? merge(all) : null,
    connections: grouped(db.all<Totals & { connection_id: string }>(`SELECT connection_id, currency, ${TOTALS} FROM requests WHERE model = ? GROUP BY connection_id, currency`, model), (row) => row.connection_id)
      .map(([row, totals]) => ({ id: row.connection_id, name: names.get(row.connection_id)?.name ?? 'A connection that is gone', gone: names.get(row.connection_id)?.deleted_at !== null, ...totals })),
    /** Days are the user's own, on the computer the app runs on. */
    months: grouped(db.all<Totals & { month: string }>(`SELECT strftime('%Y-%m', started_at / 1000, 'unixepoch', 'localtime') AS month, currency, ${TOTALS} FROM requests WHERE model = ? GROUP BY month, currency ORDER BY month`, model), (row) => row.month)
      .map(([row, totals]) => ({ month: row.month, ...totals })),
    agents: agentRows.map((row) => ({
      id: row.id, name: row.name, look: row.look, picture: row.picture,
      /** 'now' for one that has this model. Others had it once, went on with it in a run, or are led by it. */
      now: row.model === model && row.deleted_at === null, deleted: row.deleted_at !== null, archived: row.archived_at !== null, sunset: row.sunset_at !== null,
      totals: byAgent.get(row.id) ?? null,
    })).sort((a, b) => Number(b.now) - Number(a.now) || (b.totals?.last ?? 0) - (a.totals?.last ?? 0)),
    runs: runs.map(([row, totals]) => {
      const run = about.get(row.run_id);
      return { id: row.run_id, number: run?.number ?? null, title: run?.title ?? null, directive: run?.directive ?? '', status: run?.status ?? null, outcome: run?.outcome ?? null, startedAt: run?.started_at ?? totals.first, deleted: !run || run.deleted_at !== null, agents: onRun.get(row.run_id) ?? [], ...totals };
    }).sort((a, b) => b.startedAt - a.startedAt),
  };
}
