import { newId, parseJson, type Db } from './db.js';

/**
 * What providers give away: some requests, tokens or a worth in money, for one
 * model or several together, again every day or month.
 *
 * The app only knows what it sent itself, so the count can be behind if the
 * same account is used elsewhere. When the provider says that an allowance is
 * gone, it counts as gone until it starts again, whatever the app had counted.
 */

export type Period = 'day' | 'month' | 'once';
/** What a run may spend. `as_set`: each allowance says for itself what follows when it is used up. */
export type Spending = 'as_set' | 'free_only' | 'free_first';
export const SPENDINGS: readonly Spending[] = ['as_set', 'free_only', 'free_first'];

export interface Allowance {
  id: string;
  connectionId: string;
  name: string;
  models: string[];
  /** One amount for all its models together, or the same amount for each. */
  shared: boolean;
  /** Null for no such limit. With none of the three, it lasts until the provider says otherwise. */
  requests: number | null;
  tokens: number | null;
  /** At list price. This is how units of a provider's own, such as Cloudflare's neurons, are kept. */
  value: number | null;
  perMinute: number | null;
  period: Period;
  /** Where its day begins, such as "UTC" or "America/Los_Angeles". */
  zone: string;
  /** Part of it that is left alone, from 0 to 0.9. */
  reserve: number;
  overflow: 'stop' | 'pay';
}

interface AllowanceRow { id: string; connection_id: string; name: string; models: string; shared: number; requests: number | null; tokens: number | null; value: number | null; per_minute: number | null; period: Period; zone: string; reserve: number; overflow: 'stop' | 'pay'; spent: string }

export interface Used { requests: number; tokens: number; value: number }

/** How much of a limit may be used when a part of it is kept back. */
export const keptOf = (limit: number, reserve: number): number => Math.round(limit * (1 - reserve) * 1e6) / 1e6;
const NOTHING: Used = { requests: 0, tokens: 0, value: 0 };

/** Tokens a reply is assumed to take before a model has given any, so that a call is not begun that will not fit. */
const FIRST_REPLY = 1000;
const REPLIES = 20;

// ---- when an allowance starts again ----

const formats = new Map<string, Intl.DateTimeFormat>();
function wallClock(at: number, zone: string): number[] {
  let format = formats.get(zone);
  if (!format) formats.set(zone, format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }));
  const parts = Object.fromEntries(format.formatToParts(at).map((part) => [part.type, Number(part.value)]));
  return [parts.year!, parts.month!, parts.day!, parts.hour!, parts.minute!, parts.second!];
}

/** The moment a calendar day begins in a zone. Out-of-range days and months roll over. */
function midnight(year: number, month: number, day: number, zone: string): number {
  const wanted = Date.UTC(year, month - 1, day);
  let at = wanted;
  // Twice, for when the clocks change in between.
  for (let i = 0; i < 2; i += 1) {
    const [y, m, d, h, min, s] = wallClock(at, zone);
    at -= Date.UTC(y!, m! - 1, d!, h!, min!, s!) - wanted;
  }
  return at;
}

export function validZone(zone: string): boolean {
  try { wallClock(0, zone); return true; } catch { return false; }
}

/** When the present stretch began, and when the next begins. */
export function stretch(period: Period, zone: string, now = Date.now()): { from: number; until: number | null } {
  if (period === 'once') return { from: 0, until: null };
  const [year, month, day] = wallClock(now, zone);
  return period === 'day' ? { from: midnight(year!, month!, day!, zone), until: midnight(year!, month!, day! + 1, zone) } : { from: midnight(year!, month!, 1, zone), until: midnight(year!, month! + 1, 1, zone) };
}

// ---- what a request took of one ----

/** The columns of a request that matter here. `cost` is at list price. */
export interface FreeRequest { free: string | null; model: string; tokens: number; cost: number; started: number }

export interface FreeState {
  allowance: Allowance;
  used: Used;
  /** Of the tightest limit, from 0 to 1, with the reserve taken off. Null when it has no known limit. */
  left: number | null;
  /** Nothing can be sent on it now. */
  out: boolean;
  /** The provider said so, rather than the app's count. */
  told: boolean;
  resetsAt: number | null;
}

/** What may happen with the next call to a model. */
export type Verdict = { pay: false; allowance: Allowance | null } | { pay: true } | { blocked: string; resetsAt: number | null };

export class FreeUsage {
  private cached = new Map<string, { from: number; used: Used }>();
  private starts = new Map<string, number[]>();

  /** `live` gives the requests that are under way, which the database is behind on. */
  constructor(private db: Db, private live: () => FreeRequest[]) {}

  private view(row: AllowanceRow): Allowance {
    return { id: row.id, connectionId: row.connection_id, name: row.name, models: parseJson<string[]>(row.models, []), shared: row.shared === 1, requests: row.requests, tokens: row.tokens, value: row.value, perMinute: row.per_minute, period: row.period, zone: row.zone, reserve: row.reserve, overflow: row.overflow };
  }

  on(connectionId: string): Allowance[] {
    return this.db.all<AllowanceRow>('SELECT * FROM allowances WHERE connection_id = ? ORDER BY rowid', connectionId).map((row) => this.view(row));
  }

  of(connectionId: string, model: string): Allowance | null {
    return this.on(connectionId).find((allowance) => allowance.models.includes(model)) ?? null;
  }

  save(allowance: Omit<Allowance, 'id'> & { id?: string }): string {
    const id = allowance.id ?? newId('free');
    this.db.run(
      `INSERT INTO allowances (id, connection_id, name, models, shared, requests, tokens, value, per_minute, period, zone, reserve, overflow) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, models = excluded.models, shared = excluded.shared, requests = excluded.requests, tokens = excluded.tokens, value = excluded.value, per_minute = excluded.per_minute,
         period = excluded.period, zone = excluded.zone, reserve = excluded.reserve, overflow = excluded.overflow`,
      id, allowance.connectionId, allowance.name, JSON.stringify(allowance.models), allowance.shared ? 1 : 0, allowance.requests, allowance.tokens, allowance.value, allowance.perMinute, allowance.period, allowance.zone, allowance.reserve, allowance.overflow,
    );
    this.changed();
    return id;
  }

  remove(id: string): void {
    this.db.run('DELETE FROM allowances WHERE id = ?', id);
    this.changed();
  }

  /** A request settled, or an allowance is different now. */
  changed(): void { this.cached.clear(); }

  /** What was used since the present stretch began, on the whole allowance or, where each model has its own, on this one. */
  used(allowance: Allowance, model: string, now = Date.now()): Used {
    const { from } = stretch(allowance.period, allowance.zone, now);
    const key = `${allowance.id} ${allowance.shared ? '' : model}`;
    let known = this.cached.get(key);
    if (!known || known.from !== from) {
      // As cappedCost in usage.ts works it out: the provider's own count once it is there.
      const row = this.db.get<{ requests: number; tokens: number | null; value: number | null }>(
        `SELECT COUNT(*) AS requests, SUM(CASE WHEN prov_input IS NULL AND prov_output IS NULL THEN app_input + app_output ELSE COALESCE(prov_input, 0) + COALESCE(prov_output, 0) END) AS tokens,
           SUM(CASE WHEN prov_input IS NULL AND prov_output IS NULL
             THEN (app_input - app_cached) * rate_input + app_cached * COALESCE(rate_cached, rate_input) + app_output * rate_output
             ELSE (COALESCE(prov_input, 0) - COALESCE(prov_cached, 0) - COALESCE(prov_cache_write, 0)) * rate_input + COALESCE(prov_cached, 0) * COALESCE(rate_cached, rate_input)
               + COALESCE(prov_cache_write, 0) * COALESCE(rate_cache_write, rate_input) + COALESCE(prov_output, 0) * rate_output END) / 1000000.0 AS value
         FROM requests WHERE free = ? AND started_at >= ? AND status != 'in_flight' ${allowance.shared ? '' : 'AND model = ?'}`, allowance.id, from, ...(allowance.shared ? [] : [model]),
      )!;
      known = { from, used: { requests: row.requests, tokens: row.tokens ?? 0, value: row.value ?? 0 } };
      this.cached.set(key, known);
    }
    const total = { ...known.used };
    for (const request of this.live()) {
      if (request.free !== allowance.id || (!allowance.shared && request.model !== model) || request.started < from) continue;
      total.requests += 1;
      total.tokens += request.tokens;
      total.value += request.cost;
    }
    return total;
  }

  private spentUntil(allowance: Allowance, model: string): number | null {
    const spent = parseJson<Record<string, number>>(this.db.get<{ spent: string }>('SELECT spent FROM allowances WHERE id = ?', allowance.id)?.spent, {});
    return spent[allowance.shared ? '' : model] ?? null;
  }

  /** Count it as used up until it starts again, because the provider or the user says so; or take that back. */
  mark(allowance: Allowance, model: string, out: boolean): void {
    const spent = parseJson<Record<string, number>>(this.db.get<{ spent: string }>('SELECT spent FROM allowances WHERE id = ?', allowance.id)?.spent, {});
    const key = allowance.shared ? '' : model;
    if (out) spent[key] = stretch(allowance.period, allowance.zone).until ?? Number.MAX_SAFE_INTEGER;
    else delete spent[key];
    this.db.run('UPDATE allowances SET spent = ? WHERE id = ?', JSON.stringify(spent), allowance.id);
  }

  /** `input` is the size of the call that is about to be made, where that is known. `whole` counts in what is kept back. */
  state(allowance: Allowance, model: string, input = 0, whole = false): FreeState {
    const now = Date.now();
    const used = this.used(allowance, model, now);
    const { until } = stretch(allowance.period, allowance.zone, now);
    const spent = this.spentUntil(allowance, model);
    const told = spent !== null && spent > now;
    // What may be used of a limit: all of it, or all but what is kept back. Rounded, so that 20% of 10 is 2 and not a hair less.
    const kept = (limit: number) => keptOf(limit, whole ? 0 : allowance.reserve);
    const parts = ([[allowance.requests, used.requests], [allowance.tokens, used.tokens], [allowance.value, used.value]] as const)
      .flatMap(([limit, taken]) => (limit === null ? [] : [limit > 0 ? Math.max(0, 1 - taken / kept(limit)) : 0]));
    let out = told || parts.some((left) => left <= 0) || (allowance.requests !== null && used.requests + 1 > kept(allowance.requests));
    // A call that will not fit would be billed, so it is not begun.
    if (!out && allowance.tokens !== null) out = used.tokens + input + this.reply(allowance.connectionId, model) > kept(allowance.tokens);
    if (!out && allowance.value !== null) {
      const rate = this.db.get<{ input: number | null; output: number | null }>('SELECT input_rate AS input, output_rate AS output FROM models WHERE connection_id = ? AND model = ?', allowance.connectionId, model);
      out = used.value + (input * (rate?.input ?? 0) + this.reply(allowance.connectionId, model) * (rate?.output ?? 0)) / 1_000_000 > kept(allowance.value);
    }
    return { allowance, used, left: told ? 0 : parts.length ? Math.min(...parts) : null, out, told, resetsAt: until };
  }

  /** How long this model's replies have been lately. */
  private reply(connectionId: string, model: string): number {
    const seen = this.db.get<{ tokens: number | null }>("SELECT AVG(prov_output) AS tokens FROM (SELECT prov_output FROM requests WHERE connection_id = ? AND model = ? AND status = 'done' AND prov_output > 0 ORDER BY rowid DESC LIMIT ?)", connectionId, model, REPLIES);
    return Math.ceil(seen?.tokens ?? FIRST_REPLY);
  }

  /** Whether the next call to a model may be made, and on what. `intoReserve` lets it use what is kept back, for an agent's last turn. */
  next(connectionId: string, model: string, spending: Spending, input = 0, intoReserve = false): Verdict {
    const conn = this.db.get<{ kind: string; name: string }>('SELECT kind, name FROM connections WHERE id = ?', connectionId);
    const rate = this.db.get<{ input: number | null; output: number | null; unit: number | null }>('SELECT input_rate AS input, output_rate AS output, unit_rate AS unit FROM models WHERE connection_id = ? AND model = ?', connectionId, model);
    const priced = !!rate && rate.input !== null && rate.output !== null;
    const allowance = this.of(connectionId, model);
    if (allowance) {
      const state = this.state(allowance, model, input, intoReserve);
      if (!state.out) return { pay: false, allowance };
      const mayPay = spending === 'free_first' || (spending === 'as_set' && allowance.overflow === 'pay');
      if (mayPay && priced) return { pay: true };
      return { blocked: `The free usage "${allowance.name}" on ${conn?.name ?? 'its connection'} is used up${state.resetsAt ? ` and starts again ${when(state.resetsAt)}` : ''}.${mayPay ? ` ${model} has no price, so it cannot go on as paid.` : ''}`, resetsAt: state.resetsAt };
    }
    if (conn?.kind === 'local' || (priced && rate.input === 0 && rate.output === 0 && !rate.unit)) return { pay: false, allowance: null };
    if (spending === 'free_only') return { blocked: `${model} on ${conn?.name ?? 'its connection'} has no free usage, and this run may only use what is free.`, resetsAt: null };
    return { pay: true };
  }

  /** How long to wait so as to stay within an allowance's calls per minute, in ms. 0 when one can go now. */
  wait(connectionId: string, model: string, now = Date.now()): number {
    const allowance = this.of(connectionId, model);
    if (!allowance?.perMinute) return 0;
    const recent = this.recent(allowance, model, now);
    return recent.length < allowance.perMinute ? 0 : recent[recent.length - allowance.perMinute]! + 60_000 - now;
  }

  /** A call is on its way; kept in memory, since it only matters for a minute. */
  sent(connectionId: string, model: string, now = Date.now()): void {
    const allowance = this.of(connectionId, model);
    if (allowance?.perMinute) this.recent(allowance, model, now).push(now);
  }

  private recent(allowance: Allowance, model: string, now: number): number[] {
    const key = `${allowance.id} ${allowance.shared ? '' : model}`;
    const recent = (this.starts.get(key) ?? []).filter((at) => at > now - 60_000);
    this.starts.set(key, recent);
    return recent;
  }
}

/** For agents and the user: "at 00:00 UTC on Dec 26". The server may be in another zone than whoever reads it. */
function when(at: number): string {
  const date = new Date(at);
  return `at ${date.toISOString().slice(11, 16)} UTC on ${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })}`;
}

/** Whatever a provider gives away, as a start for the user's own. Amounts change, so each says where to look. */
export interface FreePreset { key: string; provider: string; title: string; /** Which models it is for, where their names show it. Otherwise the user ticks them. */ match: 'all' | 'free' | 'none'; name: string; shared: boolean; requests: number | null; tokens: number | null; value: number | null; perMinute: number | null; period: Period; zone: string; note: string; link: string;
  /** The provider sells none of its models by use, so without this they have no price and cannot run. Models that are added get it by themselves. */
  always?: true }

export const FREE_AS_OF = '2026-12-24';
const base = { shared: true, requests: null, tokens: null, value: null, perMinute: null, period: 'day', zone: 'UTC' } as const;
const OPENAI = { ...base, provider: 'openai', match: 'none', link: 'https://platform.openai.com/settings/organization/data-controls/sharing' } as const;
const OPENAI_NOTE = 'Only for organizations that OpenAI invites, that share their inputs and outputs with it, and that have a positive balance. A call that would go past the amount is billed in full. OpenAI also leaves out "tool use" without saying what that covers, most likely its own hosted tools, which this app never uses. Free calls show on your OpenAI usage page as "data sharing incentive tier".';
export const FREE_PRESETS: FreePreset[] = [
  { ...OPENAI, key: 'openai-premium', title: 'OpenAI, premium models (Build tier)', name: 'Daily premium tokens', tokens: 250_000, note: `${OPENAI_NOTE} Launch and Grow tiers get 1,000,000.` },
  { ...OPENAI, key: 'openai-other', title: 'OpenAI, other models (Build tier)', name: 'Daily tokens', tokens: 2_500_000, note: `${OPENAI_NOTE} Launch and Grow tiers get 10,000,000.` },
  { ...base, key: 'openrouter-50', provider: 'openrouter', match: 'free', title: 'OpenRouter free models', name: 'Free models', requests: 50, perMinute: 20, note: 'For models whose id ends in ":free", and openrouter/free. Once you have bought $10 in credits it is 1,000 a day.', link: 'https://openrouter.ai/collections/free-models' },
  { ...base, key: 'openrouter-1000', provider: 'openrouter', match: 'free', title: 'OpenRouter free models, after buying $10 in credits', name: 'Free models', requests: 1000, perMinute: 20, note: 'For models whose id ends in ":free", and openrouter/free.', link: 'https://openrouter.ai/collections/free-models' },
  { ...base, key: 'cloudflare', provider: 'cloudflare', match: 'all', title: 'Cloudflare Workers AI, 10,000 neurons a day', name: '10,000 neurons', value: 0.11, note: 'Neurons are counted by what they are worth: 10,000 are $0.11 at list price. So each model needs its price.', link: 'https://developers.cloudflare.com/workers-ai/platform/pricing/' },
  { ...base, key: 'groq', provider: 'groq', match: 'all', title: 'Groq, for each model', name: 'Free plan', shared: false, requests: 100, tokens: 200_000, perMinute: 10, note: 'The amounts differ by model. Groq also limits tokens per minute, which the app waits out.', link: 'https://console.groq.com/docs/rate-limits' },
  { ...base, key: 'google', provider: 'google', match: 'none', title: 'Google Gemini free tier', name: 'Free tier', shared: false, zone: 'America/Los_Angeles', note: 'Google shows your own limits only in your account; enter them here, or leave them empty to go on until Google says no. What you send on the free tier may be used to improve its products and read by people.', link: 'https://aistudio.google.com/rate-limit' },
  { ...base, key: 'cohere', provider: 'cohere', match: 'all', title: 'Cohere trial key', name: 'Trial calls', requests: 1000, perMinute: 20, period: 'month', note: 'For a trial key, not a production one.', link: 'https://docs.cohere.com/docs/rate-limits' },
  { ...base, key: 'nvidia', provider: 'nvidia', match: 'all', title: 'NVIDIA development endpoints', name: 'Free endpoints', perMinute: 40, always: true, note: 'NVIDIA has no price per token for the models it hosts: they are free, for trying things out, up to a number of calls a minute. For most models that is said to be 40; your account there shows your own. Serving customers needs a license from NVIDIA.', link: 'https://build.nvidia.com/' },
];
