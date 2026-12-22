import { AIHandler, allowAllPolicy, profileFor, type Connection, type KeySource } from '@jxburros/ai-nugget';
import { newId, type Db } from './db.js';
import type { EventHub } from './events.js';
import { seedRate } from './rates.js';
import type { Ledger } from './usage.js';

export class InputError extends Error {
  readonly status = 400;
}

export interface Preset {
  provider: string;
  label: string;
  local: boolean;
  defaultBaseUrl: string | null;
  needsBaseUrl: boolean;
  needsKey: boolean;
}

const PRESET_LABELS: Array<[string, string]> = [
  ['openai', 'OpenAI'],
  ['anthropic', 'Anthropic'],
  ['google', 'Google Gemini'],
  ['meta', 'Meta'],
  ['moonshot', 'Moonshot (Kimi)'],
  ['openrouter', 'OpenRouter'],
  ['groq', 'Groq'],
  ['mistral', 'Mistral'],
  ['deepseek', 'DeepSeek'],
  ['together', 'Together'],
  ['ollama', 'Ollama (local)'],
  ['lmstudio', 'LM Studio (local)'],
  ['llamacpp', 'llama.cpp (local)'],
  ['vllm', 'vLLM (local)'],
];

export function presets(): Preset[] {
  const known = PRESET_LABELS.map(([provider, label]) => {
    const profile = profileFor(provider);
    return {
      provider,
      label,
      local: profile.capabilities.local,
      defaultBaseUrl: profile.defaultBaseUrl ?? null,
      needsBaseUrl: !profile.defaultBaseUrl,
      needsKey: !profile.capabilities.local,
    };
  });
  return [...known, { provider: 'custom', label: 'Other OpenAI-compatible endpoint', local: false, defaultBaseUrl: null, needsBaseUrl: true, needsKey: false }];
}

export interface ConnectionRow {
  id: string;
  name: string;
  provider: string;
  base_url: string | null;
  kind: 'managed' | 'local';
  tool_mode: 'auto' | 'native' | 'promptJson';
  max_concurrent: number;
  cap_no_more: number;
  cap_stop: number;
  currency: string;
  cycle_id: string;
  last_test_ok: number | null;
  last_test_message: string | null;
  last_test_at: number | null;
  created_at: number;
  deleted_at: number | null;
}

export interface ModelRow {
  connection_id: string;
  model: string;
  enabled: number;
  input_rate: number | null;
  output_rate: number | null;
  cached_input_rate: number | null;
  cache_write_rate: number | null;
  max_output_tokens: number | null;
  effective_date: string | null;
  rate_source: string | null;
  catalog_version: string | null;
}

export interface ConnectionInput {
  name?: unknown;
  provider?: unknown;
  baseUrl?: unknown;
  kind?: unknown;
  toolMode?: unknown;
  maxConcurrent?: unknown;
  capNoMore?: unknown;
  capStop?: unknown;
  apiKey?: unknown;
}

const DEFAULT_MANAGED_OUTPUT_TOKENS = 16000;

function optionalRate(value: unknown, label: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new InputError(`${label} must be zero or more.`);
  return number;
}

export class Providers {
  readonly handler: AIHandler;

  constructor(private db: Db, private ledger: Ledger, private hub: EventHub) {
    const keySource: KeySource = {
      resolve: async (ref) => {
        if (ref.kind === 'none') return { ok: true, apiKey: null };
        if (ref.kind !== 'stored') return { ok: false, reason: 'denied' };
        const row = this.db.get<{ api_key: string }>('SELECT api_key FROM secrets WHERE connection_id = ?', ref.ref);
        if (!row) return { ok: false, reason: 'missing' };
        // "$NAME" or "${NAME}" stores a reference to an environment variable instead of the key itself.
        const env = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(row.api_key);
        if (env) {
          const value = process.env[env[1]!]?.trim();
          return value ? { ok: true, apiKey: value } : { ok: false, reason: 'missing' };
        }
        return { ok: true, apiKey: row.api_key };
      },
    };
    // Retries are the runner's job: each one is a model call that has to pass
    // the caps and the run limits, so the library must not retry on its own.
    this.handler = new AIHandler({ keySource, policy: allowAllPolicy(), retry: { maxAttempts: 1 } });
  }

  row(id: string): ConnectionRow | undefined {
    return this.db.get<ConnectionRow>('SELECT * FROM connections WHERE id = ? AND deleted_at IS NULL', id);
  }

  models(id: string): ModelRow[] {
    return this.db.all<ModelRow>('SELECT * FROM models WHERE connection_id = ? ORDER BY model', id);
  }

  hasKey(id: string): boolean {
    return !!this.db.get('SELECT 1 AS present FROM secrets WHERE connection_id = ?', id);
  }

  /** Everything the Providers screen shows. Never includes a credential. */
  list() {
    const rows = this.db.all<ConnectionRow>('SELECT * FROM connections WHERE deleted_at IS NULL ORDER BY created_at');
    return rows.map((row) => this.view(row));
  }

  view(row: ConnectionRow) {
    const profile = profileFor(row.provider === 'custom' ? 'openai-compat' : row.provider, row.base_url ?? undefined);
    return {
      id: row.id,
      name: row.name,
      provider: row.provider,
      baseUrl: row.base_url,
      effectiveBaseUrl: row.base_url ?? profile.defaultBaseUrl ?? null,
      kind: row.kind,
      toolMode: row.tool_mode,
      resolvedToolMode: this.toolModeOf(row),
      maxConcurrent: row.max_concurrent,
      capNoMore: row.cap_no_more,
      capStop: row.cap_stop,
      currency: row.currency,
      hasKey: this.hasKey(row.id),
      lastTest: row.last_test_at ? { ok: !!row.last_test_ok, message: row.last_test_message, at: row.last_test_at } : null,
      cap: this.ledger.capState(row.id),
      usage: this.ledger.connectionUsage(row.id),
      refresh: this.db.get<{ fetched_at: number; supported: number; scope: string | null; data: string | null }>(
        'SELECT fetched_at, supported, scope, data FROM usage_refreshes WHERE connection_id = ? ORDER BY id DESC LIMIT 1', row.id,
      ) ?? null,
      models: this.models(row.id).map((model) => ({
        model: model.model,
        enabled: !!model.enabled,
        inputRate: model.input_rate,
        outputRate: model.output_rate,
        cachedInputRate: model.cached_input_rate,
        cacheWriteRate: model.cache_write_rate,
        maxOutputTokens: model.max_output_tokens,
        effectiveDate: model.effective_date,
        rateSource: model.rate_source,
        catalogVersion: model.catalog_version,
        runnable: row.kind === 'local' || (model.input_rate !== null && model.output_rate !== null),
      })),
    };
  }

  private validate(input: ConnectionInput, existing?: ConnectionRow) {
    const name = String(input.name ?? existing?.name ?? '').trim();
    if (!name) throw new InputError('Give the connection a name.');
    const provider = String(input.provider ?? existing?.provider ?? '').trim();
    if (!provider) throw new InputError('Choose a provider.');
    const preset = presets().find((candidate) => candidate.provider === provider);
    if (!preset) throw new InputError(`Unknown provider "${provider}".`);
    let baseUrl = input.baseUrl === undefined ? existing?.base_url ?? null : String(input.baseUrl ?? '').trim() || null;
    if (baseUrl) {
      let parsed: URL;
      try { parsed = new URL(baseUrl); } catch { throw new InputError('The base URL is not a valid URL.'); }
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new InputError('The base URL must use http or https.');
      baseUrl = baseUrl.replace(/\/+$/, '');
    }
    if (preset.needsBaseUrl && !baseUrl) throw new InputError('This provider needs a base URL.');
    const kindInput = input.kind ?? existing?.kind ?? (preset.local ? 'local' : 'managed');
    const kind = kindInput === 'local' ? 'local' : 'managed';
    const toolModeInput = input.toolMode ?? existing?.tool_mode ?? 'auto';
    if (toolModeInput !== 'auto' && toolModeInput !== 'native' && toolModeInput !== 'promptJson') throw new InputError('Tool mode must be auto, native or promptJson.');
    const maxConcurrent = Number(input.maxConcurrent ?? existing?.max_concurrent ?? (kind === 'local' ? 1 : 3));
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > 16) throw new InputError('Requests at once must be a whole number from 1 to 16.');
    const capNoMore = Number(input.capNoMore ?? existing?.cap_no_more);
    const capStop = Number(input.capStop ?? existing?.cap_stop);
    // Both caps are positive amounts, so a zero-rate local connection can never reach them and stays available.
    if (!Number.isFinite(capNoMore) || capNoMore <= 0) throw new InputError('The No More Requests cap must be a positive amount.');
    if (!Number.isFinite(capStop) || capStop <= 0) throw new InputError('The Stop Now cap must be a positive amount.');
    if (capStop < capNoMore) throw new InputError('The Stop Now cap must be at least the No More Requests cap.');
    return { name, provider, baseUrl, kind, toolMode: toolModeInput as ConnectionRow['tool_mode'], maxConcurrent, capNoMore, capStop };
  }

  private storeKey(id: string, apiKey: unknown): void {
    if (apiKey === undefined) return;
    const value = String(apiKey ?? '').trim();
    if (!value) this.db.run('DELETE FROM secrets WHERE connection_id = ?', id);
    else this.db.run('INSERT INTO secrets (connection_id, api_key) VALUES (?, ?) ON CONFLICT(connection_id) DO UPDATE SET api_key = excluded.api_key', id, value);
  }

  create(input: ConnectionInput) {
    const fields = this.validate(input);
    const id = newId('conn');
    const cycleId = newId('cyc');
    const now = Date.now();
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO connections (id, name, provider, base_url, kind, tool_mode, max_concurrent, cap_no_more, cap_stop, cycle_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, fields.name, fields.provider, fields.baseUrl, fields.kind, fields.toolMode, fields.maxConcurrent, fields.capNoMore, fields.capStop, cycleId, now,
      );
      this.db.run('INSERT INTO cycles (id, connection_id, started_at) VALUES (?, ?, ?)', cycleId, id, now);
      this.storeKey(id, input.apiKey);
    });
    this.hub.emit('providers');
    return this.view(this.row(id)!);
  }

  update(id: string, input: ConnectionInput) {
    const existing = this.row(id);
    if (!existing) throw new InputError('Unknown connection.');
    const fields = this.validate({ ...input, provider: existing.provider }, existing);
    this.db.tx(() => {
      this.db.run(
        'UPDATE connections SET name = ?, base_url = ?, kind = ?, tool_mode = ?, max_concurrent = ?, cap_no_more = ?, cap_stop = ? WHERE id = ?',
        fields.name, fields.baseUrl, fields.kind, fields.toolMode, fields.maxConcurrent, fields.capNoMore, fields.capStop, id,
      );
      this.storeKey(id, input.apiKey);
    });
    // Caps are compared on every cap update as well as on every usage update.
    this.ledger.notify(id);
    this.hub.emit('providers');
    return this.view(this.row(id)!);
  }

  remove(id: string): void {
    const inUse = this.db.get<{ name: string }>('SELECT name FROM agents WHERE connection_id = ? AND deleted_at IS NULL LIMIT 1', id);
    if (inUse) throw new InputError(`Agent "${inUse.name}" uses this connection. Change or delete that agent first.`);
    this.db.tx(() => {
      this.db.run('UPDATE connections SET deleted_at = ? WHERE id = ?', Date.now(), id);
      this.db.run('DELETE FROM secrets WHERE connection_id = ?', id);
    });
    this.hub.emit('providers');
  }

  toolModeOf(row: ConnectionRow): 'native' | 'promptJson' {
    if (row.tool_mode !== 'auto') return row.tool_mode;
    const profile = profileFor(row.provider === 'custom' ? 'openai-compat' : row.provider, row.base_url ?? undefined);
    return profile.capabilities.nativeTools ? 'native' : 'promptJson';
  }

  /** The connection as the model library wants it. The key is only ever a reference here. */
  connection(row: ConnectionRow): Connection {
    return {
      id: row.id,
      provider: row.provider === 'custom' ? 'openai-compat' : row.provider,
      baseUrl: row.base_url ?? undefined,
      keyRef: this.hasKey(row.id) ? { kind: 'stored', ref: row.id } : { kind: 'none' },
      timeoutMs: 10 * 60 * 1000,
      idleTimeoutMs: row.kind === 'local' ? 10 * 60 * 1000 : 3 * 60 * 1000,
    };
  }

  async test(id: string) {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    const result = await this.handler.testConnection(this.connection(row));
    this.db.run('UPDATE connections SET last_test_ok = ?, last_test_message = ?, last_test_at = ? WHERE id = ?', result.ok ? 1 : 0, result.message, Date.now(), id);
    this.hub.emit('providers');
    return result;
  }

  async availableModels(id: string): Promise<string[]> {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    const models = await this.handler.listModels(this.connection(row), { details: false });
    return [...new Set(models.map((model) => model.id))].sort();
  }

  /** Add a model to a connection (seeding its rates from the bundled catalog) or edit its rates. */
  saveModel(id: string, model: string, input: { enabled?: unknown; inputRate?: unknown; outputRate?: unknown; cachedInputRate?: unknown; cacheWriteRate?: unknown; maxOutputTokens?: unknown }) {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    const name = model.trim();
    if (!name) throw new InputError('A model id is required.');
    const existing = this.db.get<ModelRow>('SELECT * FROM models WHERE connection_id = ? AND model = ?', id, name);
    if (!existing) {
      const seeded = seedRate(row.provider, name);
      const local = row.kind === 'local';
      this.db.run(
        `INSERT INTO models (connection_id, model, enabled, input_rate, output_rate, cached_input_rate, cache_write_rate, max_output_tokens, effective_date, rate_source, catalog_version)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, name,
        seeded?.entry.input ?? (local ? 0 : null),
        seeded?.entry.output ?? (local ? 0 : null),
        seeded?.entry.cachedInput ?? null,
        seeded?.entry.cacheWrite ?? null,
        local ? null : DEFAULT_MANAGED_OUTPUT_TOKENS,
        seeded?.effectiveDate ?? null,
        seeded ? 'catalog' : local ? 'local' : null,
        seeded?.version ?? null,
      );
    }
    const touchesRates = ['inputRate', 'outputRate', 'cachedInputRate', 'cacheWriteRate'].some((key) => key in input);
    if (touchesRates) {
      const current = this.db.get<ModelRow>('SELECT * FROM models WHERE connection_id = ? AND model = ?', id, name)!;
      const next = {
        input: 'inputRate' in input ? optionalRate(input.inputRate, 'Input rate') : current.input_rate,
        output: 'outputRate' in input ? optionalRate(input.outputRate, 'Output rate') : current.output_rate,
        cached: 'cachedInputRate' in input ? optionalRate(input.cachedInputRate, 'Cached-input rate') : current.cached_input_rate,
        cacheWrite: 'cacheWriteRate' in input ? optionalRate(input.cacheWriteRate, 'Cache-write rate') : current.cache_write_rate,
      };
      this.db.run(
        `UPDATE models SET input_rate = ?, output_rate = ?, cached_input_rate = ?, cache_write_rate = ?, rate_source = 'manual', effective_date = ? WHERE connection_id = ? AND model = ?`,
        next.input, next.output, next.cached, next.cacheWrite, new Date().toISOString().slice(0, 10), id, name,
      );
    }
    if ('enabled' in input) this.db.run('UPDATE models SET enabled = ? WHERE connection_id = ? AND model = ?', input.enabled ? 1 : 0, id, name);
    if ('maxOutputTokens' in input) {
      const raw = input.maxOutputTokens;
      const value = raw === null || raw === '' || raw === undefined ? null : Number(raw);
      if (value !== null && (!Number.isInteger(value) || value < 256)) throw new InputError('Max output tokens must be a whole number of at least 256, or empty.');
      this.db.run('UPDATE models SET max_output_tokens = ? WHERE connection_id = ? AND model = ?', value, id, name);
    }
    this.ledger.notify(id);
    this.hub.emit('providers');
  }

  removeModel(id: string, model: string): void {
    const inUse = this.db.get<{ name: string }>('SELECT name FROM agents WHERE connection_id = ? AND model = ? AND deleted_at IS NULL LIMIT 1', id, model);
    if (inUse) throw new InputError(`Agent "${inUse.name}" uses this model.`);
    this.db.run('DELETE FROM models WHERE connection_id = ? AND model = ?', id, model);
    this.hub.emit('providers');
  }

  /**
   * Manual "Refresh Usage": fetch whatever broader usage the provider exposes
   * for this key. The result is stored and shown separately, with its scope,
   * because it cannot be tied to this app's requests. Never polled.
   */
  async refreshUsage(id: string): Promise<{ supported: boolean; scope: string | null; data: Record<string, unknown> | null; message: string }> {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    let result: { supported: boolean; scope: string | null; data: Record<string, unknown> | null; message: string } = {
      supported: false,
      scope: null,
      data: null,
      message: 'Not supported for this connection. This provider has no usage endpoint that works with a regular API key.',
    };
    if (row.provider === 'moonshot') result = await this.moonshotBalance(row);
    this.db.run(
      'INSERT INTO usage_refreshes (connection_id, fetched_at, supported, scope, data) VALUES (?, ?, ?, ?, ?)',
      id, Date.now(), result.supported ? 1 : 0, result.scope, JSON.stringify({ message: result.message, ...(result.data ?? {}) }),
    );
    this.hub.emit('providers');
    return result;
  }

  private async moonshotBalance(row: ConnectionRow) {
    const scope = 'Whole Moonshot account balance (not limited to this app or period)';
    const secret = this.db.get<{ api_key: string }>('SELECT api_key FROM secrets WHERE connection_id = ?', row.id);
    if (!secret) return { supported: true, scope, data: null, message: 'No API key is stored for this connection.' };
    const env = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(secret.api_key);
    const key = env ? process.env[env[1]!]?.trim() : secret.api_key;
    if (!key) return { supported: true, scope, data: null, message: 'The API key could not be resolved.' };
    const base = (row.base_url ?? 'https://api.moonshot.ai/v1').replace(/\/+$/, '');
    try {
      const response = await fetch(`${base}/users/me/balance`, { headers: { Authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15000), redirect: 'error' });
      if (!response.ok) return { supported: true, scope, data: null, message: `The balance request failed with HTTP ${response.status}.` };
      const body = await response.json() as { data?: Record<string, unknown> };
      const data = body.data ?? {};
      const pick = (name: string) => (typeof data[name] === 'number' ? data[name] as number : null);
      return {
        supported: true,
        scope,
        data: { availableBalance: pick('available_balance'), cashBalance: pick('cash_balance'), voucherBalance: pick('voucher_balance'), currency: 'USD' },
        message: 'Balance fetched.',
      };
    } catch (error) {
      return { supported: true, scope, data: null, message: `The balance request failed: ${error instanceof Error ? error.name : 'error'}.` };
    }
  }
}
