import { AIHandler, profileFor, type ChatMessage, type Connection, type GovernancePolicy, type KeySource, type ToolSchema } from '@jxburros/ai-nugget';
import { detectedCapabilities, reportedCapabilities, type Capabilities } from './capabilities.js';
import type { MediaKind } from './media.js';
import { RESPONSES_SOUND, sendingSound, soundAsFiles } from './responses-sound.js';
import { modelFacts, reportedFacts, toldFacts, type ModelFacts, type ToldFacts } from './facts.js';
import { newId, type Db } from './db.js';
import type { EventHub } from './events.js';
import { FREE_PRESETS, validZone, type Allowance, type FreePreset, type FreeState } from './free.js';
import { bundledCatalog, findRate, seedRate } from './rates.js';
import type { Ledger } from './usage.js';
import { DECISION_FORMS, FORM_OF_PROVIDER, alsoWrites, looksLikeDecision } from './decisions.js';
import { MODEL_KINDS, kindsOf, type ModelKind } from './kinds.js';
import { MAKERS, isMaker } from './makers.js';
import { effortsFor, fastOption, takesSampling, type Effort, type ModelSettings } from './model-settings.js';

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
  ['cloudflare', 'Cloudflare Workers AI'],
  ['cohere', 'Cohere'],
  ['nvidia', 'NVIDIA'],
  ['typesafe', 'TypeSafe (Jev, decision models)'],
  ['ollama', 'Ollama (local)'],
  ['lmstudio', 'LM Studio (local)'],
  ['llamacpp', 'llama.cpp (local)'],
  ['vllm', 'vLLM (local)'],
];

/** Providers the model library does not know by name. They speak OpenAI's format, or at least list their models and take a key as it does. */
const HOSTED: Record<string, string> = { nvidia: 'https://integrate.api.nvidia.com/v1', typesafe: 'https://api.typesafe.ai/v1' };
/** Whether a connection reaches a program on the computer itself, so that its models stay behind in a move. */
export const onThisComputer = (row: { kind: string; base_url: string | null }) => row.kind === 'local' || /^https?:\/\/(localhost|127\.\d+\.\d+\.\d+|\[::1\]|0\.0\.0\.0|host\.docker\.internal)(?=[:/]|$)/i.test(row.base_url ?? '');
/** The setting that holds the connections that came from another computer and have not been tested here yet. */
export const MOVED_LOCAL = 'moved.local';

const libraryName = (provider: string) => (provider === 'custom' || HOSTED[provider] ? 'openai-compat' : provider);
const baseUrlOf = (row: { provider: string; base_url: string | null }) => row.base_url ?? HOSTED[row.provider] ?? profileFor(libraryName(row.provider)).defaultBaseUrl ?? null;

/** What a model's free usage looks like to the user. */
export type FreeView = { kind: 'local' } | { kind: 'always' } | { kind: 'left' | 'out'; id: string; name: string; left: number | null; told: boolean; resetsAt: number | null; overflow: 'stop' | 'pay' };
const allowanceView = ({ allowance, used, left, out, told, resetsAt }: FreeState) => ({ used, left, out, told, resetsAt, overflow: allowance.overflow });

export function presets(): Preset[] {
  const known = PRESET_LABELS.map(([provider, label]) => {
    const profile = profileFor(libraryName(provider));
    const defaultBaseUrl = HOSTED[provider] ?? profile.defaultBaseUrl ?? null;
    const local = !HOSTED[provider] && profile.capabilities.local;
    return {
      provider,
      label,
      local,
      defaultBaseUrl,
      needsBaseUrl: !defaultBaseUrl,
      needsKey: !local,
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
  /** The form of request its decision models take. Null as its provider has it. */
  decision_form: string | null;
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
  /** What the provider reported when its models were last listed, as JSON. */
  capabilities: string | null;
  facts: string | null;
  /** 1 for a decision model: it answers from fixed options. */
  decision: number;
  /** 1 for a decision model that is an ordinary one as well. */
  writes: number;
  fast_input_rate: number | null;
  fast_output_rate: number | null;
  /** What the user says it is for. Null as its name suggests. */
  kind: string | null;
  unit_rate: number | null;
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
  /** 'openai', 'gemini' or 'systemone'; empty for what the provider has. */
  decisionForm?: unknown;
}

/** One model of a provider's list, with what is known about it before it is added. */
export interface OfferedModel {
  model: string;
  added: boolean;
  kinds: ModelKind[];
  capabilities: Capabilities;
  facts: ModelFacts;
  /** Per million tokens. Null when neither the provider nor the app's own list says. */
  price: { input: number; output: number; cachedInput: number | null; /** For one picture, minute or page, with what it is for. */ unit?: number; per?: string; from: 'provider' | 'catalog' | 'local'; note: string | null } | null;
  fast: boolean;
  efforts: Effort[];
  /** Why it cannot be added, if it cannot. */
  blocked: string | null;
}

const DEFAULT_MANAGED_OUTPUT_TOKENS = 50000;
export const MAX_CONCURRENT = 25;

/**
 * Agents have no internet access. The app gives them no network tool and never
 * asks a provider to run one on their behalf, but some models search the web
 * by themselves whatever a request contains. Those are refused by name.
 */
const WEB_MODEL = /(^|[-_/:.])(search|online|sonar|browse|browsing|web|deep-research)([-_/:.]|$)/i;
const WEB_HOST = /(^|\.)perplexity\.ai$/i;

export function reachesInternet(provider: string, model: string, baseUrl?: string | null): string | null {
  if (provider === 'perplexity') return 'Perplexity models search the web on every request.';
  if (baseUrl) {
    try {
      if (WEB_HOST.test(new URL(baseUrl).hostname)) return 'This endpoint searches the web on every request.';
    } catch { /* not a URL; validated elsewhere */ }
  }
  if (WEB_MODEL.test(model)) return `"${model}" looks like a model that searches or browses the web by itself.`;
  return null;
}

/**
 * Enforced inside the model library on every call: no web-browsing model, and
 * no provider-hosted MCP server under any circumstances.
 */
export const offlinePolicy: GovernancePolicy = {
  checkModel(provider, model) {
    const reason = reachesInternet(provider, model);
    return reason ? { allowed: false, reason: `${reason} Agents may not reach the internet by themselves.` } : { allowed: true };
  },
  checkMcpServer() {
    return { allowed: false, reason: 'Provider-hosted tools are not allowed: agents may not reach the internet by themselves.' };
  },
};

/**
 * OpenAI's own API takes tool calls from reasoning models only on the
 * Responses endpoint: Chat Completions either refuses them or runs with
 * reasoning switched off. Other hosts that speak OpenAI's format stay on Chat
 * Completions, which is the part they reliably implement.
 */
export function usesResponsesApi(baseUrl: string | null | undefined): boolean {
  try {
    return /(^|\.)api\.openai\.com$/i.test(new URL(baseUrl ?? '').hostname);
  } catch {
    return false;
  }
}

const catalogOrNull = () => { try { return bundledCatalog(); } catch { return null; } };

/** Per million tokens, from a provider whose model list has prices. OpenRouter's are dollars per token, as text. */
function reportedPrice(provider: string, entry: unknown): { input: number; output: number; cachedInput: number | null } | null {
  const pricing = provider === 'openrouter' ? (entry as { pricing?: Record<string, unknown> } | null)?.pricing : null;
  if (!pricing) return null;
  const perMillion = (value: unknown) => (value === undefined || value === null || value === '' || !(Number(value) >= 0) ? null : Number((Number(value) * 1e6).toPrecision(8)));
  const [input, output] = [perMillion(pricing.prompt), perMillion(pricing.completion)];
  return input === null || output === null ? null : { input, output, cachedInput: perMillion(pricing.input_cache_read) };
}

function optionalRate(value: unknown, label: string): number | null {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new InputError(`${label} must be zero or more.`);
  return number;
}

export class Providers {
  readonly handler: AIHandler;
  /** What each connection's latest model list said, for models that are added afterwards. */
  private reported = new Map<string, Map<string, { capabilities: Capabilities; facts: ModelFacts; price: { input: number; output: number; cachedInput: number | null } | null }>>();

  constructor(private db: Db, private ledger: Ledger, private hub: EventHub) {
    const keySource: KeySource = {
      resolve: async (ref) => {
        if (ref.kind === 'none') return { ok: true, apiKey: null };
        if (ref.kind !== 'stored') return { ok: false, reason: 'denied' };
        if (!this.hasKey(ref.ref)) return { ok: false, reason: 'missing' };
        const apiKey = this.apiKey(ref.ref);
        return apiKey ? { ok: true, apiKey } : { ok: false, reason: 'missing' };
      },
    };
    // Retries are the runner's job: each one is a model call that has to pass
    // the caps and the run limits, so the library must not retry on its own.
    this.handler = new AIHandler({ keySource, policy: offlinePolicy, retry: { maxAttempts: 1 } });
    this.fillFast();
  }

  /** Models that were added before the app knew what faster service costs. */
  private fillFast(): void {
    for (const row of this.db.all<{ connection_id: string; model: string; provider: string }>("SELECT m.connection_id, m.model, c.provider FROM models m JOIN connections c ON c.id = m.connection_id WHERE m.rate_source = 'catalog' AND m.fast_input_rate IS NULL AND c.provider IN ('openai', 'anthropic')")) {
      const fast = seedRate(row.provider, row.model)?.entry.fast;
      if (fast) this.db.run('UPDATE models SET fast_input_rate = ?, fast_output_rate = ? WHERE connection_id = ? AND model = ?', fast.input, fast.output, row.connection_id, row.model);
    }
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

  /** The key itself, for requests the app sends without the model library. It never leaves the server. Null when there is none. */
  apiKey(id: string): string | null {
    const row = this.db.get<{ api_key: string }>('SELECT api_key FROM secrets WHERE connection_id = ?', id);
    if (!row) return null;
    // "$NAME" or "${NAME}" stores a reference to an environment variable instead of the key itself.
    const env = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?$/.exec(row.api_key);
    return env ? process.env[env[1]!]?.trim() || null : row.api_key;
  }

  /** Whether a model answers from fixed options. */
  isDecision(connectionId: string, model: string): boolean {
    return !!this.db.get('SELECT 1 FROM models WHERE connection_id = ? AND model = ? AND decision = 1', connectionId, model);
  }

  /** Whether an agent with this model only answers: its model can do nothing else, or it was made to. */
  answersOnly(connectionId: string, model: string, kind: string | null): boolean {
    const row = this.db.get<{ decision: number; writes: number }>('SELECT decision, writes FROM models WHERE connection_id = ? AND model = ?', connectionId, model);
    return row?.decision === 1 && (row.writes !== 1 || kind === 'decision');
  }

  /** What an agent with this model does, if it is one thing only. Null for one that reads, writes and uses tools. */
  limitedKind(connectionId: string, model: string, kind: string | null): ModelKind | null {
    if (this.answersOnly(connectionId, model, kind)) return 'decision';
    const row = this.row(connectionId);
    const found = this.db.get<ModelRow>('SELECT * FROM models WHERE connection_id = ? AND model = ?', connectionId, model);
    const kinds = row && found ? this.kinds(row, found) : ['full' as const];
    return kinds.includes('full') ? null : kinds[0]!;
  }

  /** Whether a connection reached a program on a computer this was moved from, and has not answered here yet. */
  movedHere(id: string): boolean {
    return this.db.getSetting<string[]>(MOVED_LOCAL, []).includes(id);
  }

  private seenHere(id: string): void {
    const left = this.db.getSetting<string[]>(MOVED_LOCAL, []);
    if (left.includes(id)) this.db.setSetting(MOVED_LOCAL, left.filter((one) => one !== id));
  }

  /** Everything the Providers screen shows. Never includes a credential. */
  list() {
    const rows = this.db.all<ConnectionRow>('SELECT * FROM connections WHERE deleted_at IS NULL ORDER BY created_at');
    return rows.map((row) => this.view(row));
  }

  view(row: ConnectionRow) {
    return {
      id: row.id,
      name: row.name,
      provider: row.provider,
      baseUrl: row.base_url,
      effectiveBaseUrl: baseUrlOf(row),
      kind: row.kind,
      toolMode: row.tool_mode,
      resolvedToolMode: this.toolModeOf(row),
      maxConcurrent: row.max_concurrent,
      capNoMore: row.cap_no_more,
      capStop: row.cap_stop,
      currency: row.currency,
      hasKey: this.hasKey(row.id),
      /** The form of request its decision models take: as set, else as its provider has it, else null. */
      decisionForm: DECISION_FORMS.find((form) => form === row.decision_form) ?? FORM_OF_PROVIDER[row.provider] ?? null,
      decisionFormSet: row.decision_form,
      lastTest: row.last_test_at ? { ok: !!row.last_test_ok, message: row.last_test_message, at: row.last_test_at } : null,
      /** It came from another computer with a move, reached a program there, and has not been tested here. */
      movedHere: this.movedHere(row.id),
      cap: this.ledger.capState(row.id),
      usage: this.ledger.connectionUsage(row.id),
      allowances: this.ledger.free.on(row.id).map((allowance) => ({
        ...allowance,
        // One count for all of them, or one for each.
        counts: (allowance.shared ? [''] : allowance.models).map((model) => ({ model, ...allowanceView(this.ledger.free.state(allowance, model || (allowance.models[0] ?? ''))) })),
      })),
      /** For a provider that has no prices because its models are free: why, and which models still need to be told so. */
      freeOffer: this.freeOffer(row),
      models: this.models(row.id).map((model) => ({
        model: model.model,
        enabled: !!model.enabled,
        decision: model.decision === 1,
        writes: model.decision !== 1 || model.writes === 1,
        kinds: this.kinds(row, model),
        efforts: effortsFor(row.provider, model.model, detectedCapabilities(row.provider, model.model, model.capabilities)),
        sampling: takesSampling(row.provider, model.model, detectedCapabilities(row.provider, model.model, model.capabilities)),
        unitRate: model.unit_rate,
        /** What a price by amount is for, for a model that can have one. */
        unit: this.unitOf(row, model),
        /** What faster answers cost. Null when they cannot be had, or not at a price that is known. */
        fastRates: fastOption(row.provider, this.responsesApi(row)) && model.fast_input_rate !== null && model.fast_output_rate !== null ? { input: model.fast_input_rate, output: model.fast_output_rate } : null,
        fastPossible: fastOption(row.provider, this.responsesApi(row)) !== null,
        inputRate: model.input_rate,
        outputRate: model.output_rate,
        cachedInputRate: model.cached_input_rate,
        cacheWriteRate: model.cache_write_rate,
        maxOutputTokens: model.max_output_tokens,
        effectiveDate: model.effective_date,
        rateSource: model.rate_source,
        catalogVersion: model.catalog_version,
        capabilities: detectedCapabilities(row.provider, model.model, model.capabilities),
        facts: modelFacts(row.provider, model.model, model.facts),
        speed: this.ledger.speed(row.id, model.model),
        runnable: this.ledger.ratesFor(row.id, model.model) !== null,
        free: this.freeView(row, model),
      })),
    };
  }

  private kinds(row: ConnectionRow, model: ModelRow): ModelKind[] {
    if (model.decision === 1) return model.writes === 1 ? ['full', 'decision'] : ['decision'];
    if (MODEL_KINDS.some((kind) => kind === model.kind)) return [model.kind as ModelKind];
    const kinds = kindsOf(row.provider, model.model, detectedCapabilities(row.provider, model.model, model.capabilities)).filter((kind) => kind !== 'decision');
    return kinds.length ? kinds : ['full'];
  }

  private unitOf(row: ConnectionRow, model: ModelRow): string | null {
    const kind = this.kinds(row, model)[0];
    return isMaker(kind) ? MAKERS[kind].unit : null;
  }

  /** Null for a model that is only ever paid for. */
  private freeView(row: ConnectionRow, model: ModelRow): FreeView | null {
    const allowance = this.ledger.free.of(row.id, model.model);
    if (allowance) {
      const { left, out, told, resetsAt } = this.ledger.free.state(allowance, model.model);
      return { kind: out ? 'out' : 'left', id: allowance.id, name: allowance.name, left, told, resetsAt, overflow: allowance.overflow };
    }
    if (row.kind === 'local') return { kind: 'local' };
    return model.input_rate === 0 && model.output_rate === 0 && !model.unit_rate ? { kind: 'always' } : null;
  }

  /** What a provider gives that has no prices. Not for the same programs run elsewhere, which can cost anything. */
  private alwaysFree(row: ConnectionRow): FreePreset | null {
    if (row.kind === 'local' || (row.base_url && row.base_url !== HOSTED[row.provider])) return null;
    return FREE_PRESETS.find((preset) => preset.always && preset.provider === row.provider) ?? null;
  }

  private freeOffer(row: ConnectionRow): { note: string; link: string; models: string[] } | null {
    const preset = this.alwaysFree(row);
    return preset && { note: preset.note, link: preset.link, models: this.models(row.id).filter((model) => model.enabled && this.ledger.ratesFor(row.id, model.model) === null).map((model) => model.model) };
  }

  /** Put the models that have no price on the provider's free usage. */
  takeFreeOffer(id: string): void {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    const models = this.freeOffer(row)?.models ?? [];
    if (!models.length) throw new InputError('There is no model here that this would help.');
    this.putOnFree(row, this.alwaysFree(row)!, models);
  }

  private putOnFree(row: ConnectionRow, preset: FreePreset, models: string[]): void {
    const now = this.ledger.free.on(row.id);
    // With one amount for the whole account, a second would allow twice the calls a minute.
    if (now.length === 1) this.changeAllowance(now[0]!.id, { models: [...now[0]!.models, ...models] });
    else this.saveAllowance(row.id, { ...preset, models });
  }

  /** Add an allowance to a connection, or change one. A model can be on one at most. */
  saveAllowance(connectionId: string, input: Partial<Record<keyof Allowance, unknown>>, id?: string): { id: string } {
    if (!this.row(connectionId)) throw new InputError('Unknown connection.');
    const others = this.ledger.free.on(connectionId).filter((allowance) => allowance.id !== id);
    if (id && others.length === this.ledger.free.on(connectionId).length) throw new InputError('That free usage is no longer there.');
    const name = String(input.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name || name.length > 60) throw new InputError('Give the free usage a name of up to 60 characters.');
    const known = this.models(connectionId).map((model) => model.model);
    const models = [...new Set(Array.isArray(input.models) ? input.models.map(String) : [])];
    if (!models.length) throw new InputError('Choose the models it is for.');
    const strange = models.find((model) => !known.includes(model));
    if (strange) throw new InputError(`${strange} is not on this connection.`);
    for (const other of others) {
      const twice = models.find((model) => other.models.includes(model));
      if (twice) throw new InputError(`${twice} already has the free usage "${other.name}".`);
    }
    const amount = (key: 'requests' | 'tokens' | 'value' | 'perMinute', label: string, whole: boolean) => {
      const value = input[key];
      if (value === null || value === undefined || value === '') return null;
      const number = Number(value);
      if (!Number.isFinite(number) || number <= 0 || (whole && !Number.isInteger(number))) throw new InputError(`${label} must be ${whole ? 'a whole number' : 'an amount'} above zero, or empty.`);
      return number;
    };
    const period = input.period === 'month' || input.period === 'once' ? input.period : 'day';
    const zone = String(input.zone || 'UTC');
    if (!validZone(zone)) throw new InputError(`"${zone}" is not a time zone, such as UTC or America/Los_Angeles.`);
    const reserve = Number(input.reserve ?? 0);
    if (!Number.isFinite(reserve) || reserve < 0 || reserve > 0.9) throw new InputError('What is kept back goes from 0 to 90 percent.');
    const value = amount('value', 'The worth', false);
    if (value !== null) {
      const unpriced = this.models(connectionId).find((model) => models.includes(model.model) && (model.input_rate === null || model.output_rate === null));
      if (unpriced) throw new InputError(`An amount in money needs a price for every model, and ${unpriced.model} has none.`);
    }
    const saved = this.ledger.free.save({ ...(id ? { id } : {}), connectionId, name, models, shared: input.shared !== false, requests: amount('requests', 'Calls', true), tokens: amount('tokens', 'Tokens', true), value, perMinute: amount('perMinute', 'Calls a minute', true), period, zone, reserve, overflow: input.overflow === 'pay' ? 'pay' : 'stop' });
    this.freeChanged(connectionId);
    return { id: saved };
  }

  private allowance(id: string): Allowance {
    const row = this.db.get<{ connection_id: string }>('SELECT connection_id FROM allowances WHERE id = ?', id);
    const found = row && this.ledger.free.on(row.connection_id).find((allowance) => allowance.id === id);
    if (!found) throw new InputError('That free usage is no longer there.');
    return found;
  }

  changeAllowance(id: string, input: Partial<Record<keyof Allowance, unknown>>): void {
    const now = this.allowance(id);
    this.saveAllowance(now.connectionId, { ...now, ...input }, id);
  }

  /** Say that it is used up although the app counted less, for example because the account is used elsewhere too; or take that back. */
  markAllowance(id: string, model: unknown, out: boolean): void {
    const allowance = this.allowance(id);
    this.ledger.free.mark(allowance, String(model ?? ''), out);
    this.freeChanged(allowance.connectionId);
  }

  removeAllowance(id: string): void {
    const allowance = this.allowance(id);
    this.ledger.free.remove(id);
    this.freeChanged(allowance.connectionId);
  }

  private freeChanged(connectionId: string): void {
    // Agents that waited for free usage may go on, or have to stop.
    this.ledger.notify(connectionId);
    this.hub.emit('providers');
  }

  /** The starting points that fit a connection. */
  freePresets() { return FREE_PRESETS; }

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
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > MAX_CONCURRENT) throw new InputError(`Requests at once must be a whole number from 1 to ${MAX_CONCURRENT}.`);
    const capNoMore = Number(input.capNoMore ?? existing?.cap_no_more);
    const capStop = Number(input.capStop ?? existing?.cap_stop);
    // Both caps are positive amounts, so a zero-rate local connection can never reach them and stays available.
    if (!Number.isFinite(capNoMore) || capNoMore <= 0) throw new InputError('The soft cap must be a positive amount.');
    if (!Number.isFinite(capStop) || capStop <= 0) throw new InputError('The hard cap must be a positive amount.');
    if (capStop < capNoMore) throw new InputError('The hard cap may not be lower than the soft cap.');
    const formInput = input.decisionForm === undefined ? existing?.decision_form ?? null : String(input.decisionForm ?? '').trim() || null;
    if (formInput !== null && !DECISION_FORMS.some((form) => form === formInput)) throw new InputError(`The form of request for decision models is one of: ${DECISION_FORMS.join(', ')}.`);
    return { name, provider, baseUrl, kind, toolMode: toolModeInput as ConnectionRow['tool_mode'], maxConcurrent, capNoMore, capStop, decisionForm: formInput };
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
        `INSERT INTO connections (id, name, provider, base_url, kind, tool_mode, max_concurrent, cap_no_more, cap_stop, cycle_id, created_at, decision_form)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, fields.name, fields.provider, fields.baseUrl, fields.kind, fields.toolMode, fields.maxConcurrent, fields.capNoMore, fields.capStop, cycleId, now, fields.decisionForm,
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
        'UPDATE connections SET name = ?, base_url = ?, kind = ?, tool_mode = ?, max_concurrent = ?, cap_no_more = ?, cap_stop = ?, decision_form = ? WHERE id = ?',
        fields.name, fields.baseUrl, fields.kind, fields.toolMode, fields.maxConcurrent, fields.capNoMore, fields.capStop, fields.decisionForm, id,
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
    if (HOSTED[row.provider]) return 'native';
    const profile = profileFor(libraryName(row.provider), row.base_url ?? undefined);
    return profile.capabilities.nativeTools ? 'native' : 'promptJson';
  }

  /** Whether this connection speaks the Responses API, where reasoning happens out of sight. */
  responsesApi(row: ConnectionRow): boolean {
    return usesResponsesApi(baseUrlOf(row));
  }

  /** Whether this connection's API has no way to send such a file, whatever the model takes. */
  cannotSend(row: ConnectionRow, kind: MediaKind, mime?: string): boolean {
    return this.responsesApi(row) && (kind === 'video' || (kind === 'audio' && mime !== undefined && !RESPONSES_SOUND.has(mime)));
  }

  /** The conversation the way the model library can pass it on; see responses-sound.ts. */
  sendable(row: ConnectionRow, messages: ChatMessage[]): ChatMessage[] {
    return this.responsesApi(row) ? soundAsFiles(messages) : messages;
  }

  /**
   * Responses turns tool schemas strict unless told otherwise, which makes every
   * optional argument (base_revision, reply_to, ...) required. The library does
   * not send that flag, so the same tools are passed through with it set.
   */
  toolOptions(row: ConnectionRow, tools: ToolSchema[]): Record<string, unknown> | undefined {
    if (!this.responsesApi(row)) return undefined;
    return { tools: tools.map(({ name, description, parameters }) => ({ type: 'function', name, description, parameters, strict: false })) };
  }

  /**
   * Ask the provider to send back readable reasoning, which most leave out
   * unless asked. This only covers models that reason anyway: it changes what
   * is shown, not how the model works or what it costs. Other providers either
   * send their reasoning unasked or have no way to ask.
   */
  reasoningOptions(row: ConnectionRow, model: string): Record<string, unknown> | undefined {
    if (this.responsesApi(row)) return { reasoning: { summary: 'auto' } };
    // Claude 4 and earlier think only when told to, and this would switch it on. Later models always do by default.
    if (row.provider === 'anthropic') return /^claude-(?:[1-3]|(?:opus|sonnet|haiku)-4)/.test(model) ? undefined : { thinking: { type: 'adaptive', display: 'summarized' } };
    if (row.provider === 'google') return { generationConfig: { thinkingConfig: { includeThoughts: true } } };
    return undefined;
  }

  /**
   * What goes into a request for the way an agent uses its model. The library
   * has an effort of its own, but it replaces what asks for readable reasoning,
   * and does not know the newest models, so providers whose form is known here
   * are given it directly.
   */
  callOptions(row: ConnectionRow, model: string, settings: ModelSettings, askReasoning: boolean): { temperature?: number; topP?: number; reasoningEffort?: Effort; providerOptions: Record<string, unknown> } {
    const { effort, temperature, topP, extra } = settings;
    const asked = askReasoning ? this.reasoningOptions(row, model) : undefined;
    const options: Record<string, any> = { ...extra, ...asked };
    let general: Effort | undefined;
    if (effort) {
      if (this.responsesApi(row)) options.reasoning = { ...options.reasoning, effort };
      else if (row.provider === 'anthropic') options.output_config = { effort };
      else if (row.provider === 'google') {
        const major = /^(?:models\/)?gemini-(\d+)/.exec(model)?.[1];
        const how = major !== undefined && Number(major) < 3 ? { thinkingBudget: { minimal: 1024, low: 2048, medium: 8192 }[effort as 'low'] ?? 16384 } : { thinkingLevel: ['none', 'xhigh', 'max'].includes(effort) ? (effort === 'none' ? 'minimal' : 'high') : effort };
        options.generationConfig = { ...options.generationConfig, thinkingConfig: { ...options.generationConfig?.thinkingConfig, ...how } };
      } else general = effort;
    }
    if (extra?.generationConfig) options.generationConfig = { ...extra.generationConfig as object, ...options.generationConfig };
    if (settings.fast) Object.assign(options, fastOption(row.provider, this.responsesApi(row)) ?? {});
    return { ...(temperature !== undefined ? { temperature } : {}), ...(topP !== undefined ? { topP } : {}), ...(general ? { reasoningEffort: general } : {}), providerOptions: options };
  }

  /** The connection as the model library wants it. The key is only ever a reference here. */
  connection(row: ConnectionRow, transport?: typeof fetch): Connection {
    return {
      // Without a transport it is only asked for its models or tested, which sends no sound.
      ...(transport ? { fetch: this.responsesApi(row) ? sendingSound(transport) : transport } : {}),
      id: row.id,
      provider: libraryName(row.provider),
      baseUrl: row.base_url ?? HOSTED[row.provider],
      ...(this.responsesApi(row) ? { protocol: 'responses' as const } : {}),
      keyRef: this.hasKey(row.id) ? { kind: 'stored', ref: row.id } : { kind: 'none' },
      // A reply at the default output limit can take well over ten minutes.
      timeoutMs: 30 * 60 * 1000,
      // OpenAI may send nothing while a model reasons, so silence there is not yet a fault.
      idleTimeoutMs: row.kind === 'local' || this.responsesApi(row) ? 10 * 60 * 1000 : 3 * 60 * 1000,
    };
  }

  async test(id: string) {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    const result = await this.handler.testConnection(this.connection(row));
    this.db.run('UPDATE connections SET last_test_ok = ?, last_test_message = ?, last_test_at = ? WHERE id = ?', result.ok ? 1 : 0, result.message, Date.now(), id);
    if (result.ok) this.seenHere(id);
    this.hub.emit('providers');
    return result;
  }

  /** The provider's whole list, with what each model can do and costs, for choosing before adding. */
  offered(id: string, models: string[]): OfferedModel[] {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    const added = new Set(this.models(id).map((model) => model.model));
    const always = this.alwaysFree(row);
    const catalog = catalogOrNull();
    return [...new Set([...models, ...added])].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).map((model) => {
      const told = this.reported.get(id)?.get(model);
      const capabilities = detectedCapabilities(row.provider, model, told ? JSON.stringify(told.capabilities) : null);
      const entry = catalog && findRate(catalog, row.provider, model);
      const price = told?.price ? { ...told.price, from: 'provider' as const, note: null }
        : entry ? { input: entry.input, output: entry.output, cachedInput: entry.cachedInput ?? null, ...(entry.unit !== undefined ? { unit: entry.unit, per: MAKERS[kindsOf(row.provider, model, capabilities)[0] as 'image']?.unit } : {}), from: 'catalog' as const, note: entry.note ?? null }
          : row.kind === 'local' ? { input: 0, output: 0, cachedInput: null, from: 'local' as const, note: null }
            : always ? { input: 0, output: 0, cachedInput: null, from: 'catalog' as const, note: always.note } : null;
      return {
        model, added: added.has(model), kinds: kindsOf(row.provider, model, capabilities), capabilities, facts: { ...modelFacts(row.provider, model, null), ...told?.facts }, price,
        fast: !!entry?.fast && fastOption(row.provider, this.responsesApi(row)) !== null, efforts: effortsFor(row.provider, model, capabilities), blocked: reachesInternet(row.provider, model, row.base_url),
      };
    });
  }

  async availableModels(id: string): Promise<string[]> {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    // The library drops most of what providers say about a model, so their own entries are read as they pass.
    const entries: unknown[] = [];
    const listing: typeof fetch = async (input, init) => {
      const response = await fetch(input, init);
      const body = await response.clone().json().catch(() => null) as { data?: unknown } | null;
      if (response.ok && Array.isArray(body?.data)) entries.push(...body.data);
      return response;
    };
    // Details are Ollama's: what each installed model can do takes a request of its own.
    const models = await this.handler.listModels(this.connection(row, listing), { details: true });
    this.learn(row, row.provider === 'ollama' ? models : entries);
    return [...new Set(models.map((model) => model.id))].sort();
  }

  /** Keep what a provider's model list says about its models. */
  private learn(row: ConnectionRow, entries: unknown[]): void {
    const known = new Map<string, { capabilities: Capabilities; facts: ModelFacts; price: { input: number; output: number; cachedInput: number | null } | null }>();
    for (const entry of entries) {
      const id = (entry as { id?: unknown } | null)?.id;
      const capabilities = reportedCapabilities(row.provider, entry);
      const facts = reportedFacts(row.provider, entry);
      const price = reportedPrice(row.provider, entry);
      if (typeof id === 'string' && (price || Object.keys({ ...capabilities, ...facts }).length)) known.set(id, { capabilities, facts, price });
    }
    this.reported.set(row.id, known);
    let changed = false;
    for (const model of this.models(row.id)) {
      const found = known.get(model.model);
      if (!found) continue;
      const [capabilities, facts] = [JSON.stringify(found.capabilities), JSON.stringify(found.facts)];
      if (capabilities === model.capabilities && facts === model.facts) continue;
      this.db.run('UPDATE models SET capabilities = ?, facts = ? WHERE connection_id = ? AND model = ?', capabilities, facts, row.id, model.model);
      changed = true;
    }
    if (changed) this.hub.emit('providers');
  }

  /** What is known about a model on a connection. */
  capabilitiesOf(connectionId: string, model: string): Capabilities {
    const reported = this.db.get<{ capabilities: string | null }>('SELECT capabilities FROM models WHERE connection_id = ? AND model = ?', connectionId, model)?.capabilities;
    return detectedCapabilities(this.row(connectionId)?.provider ?? '', model, reported);
  }

  /** What agents may be told about a model besides its capabilities. */
  factsFor(connectionId: string, model: string): ToldFacts {
    const row = this.db.get<ModelRow>('SELECT * FROM models WHERE connection_id = ? AND model = ?', connectionId, model);
    return toldFacts(modelFacts(this.row(connectionId)?.provider ?? '', model, row?.facts), row?.max_output_tokens ?? null);
  }

  /** Add a model to a connection (seeding its rates from the bundled catalog) or edit its rates. */
  saveModel(id: string, model: string, input: { enabled?: unknown; inputRate?: unknown; outputRate?: unknown; cachedInputRate?: unknown; cacheWriteRate?: unknown; maxOutputTokens?: unknown; decision?: unknown; writes?: unknown; fastInputRate?: unknown; fastOutputRate?: unknown; kind?: unknown; unitRate?: unknown }) {
    const row = this.row(id);
    if (!row) throw new InputError('Unknown connection.');
    const name = model.trim();
    if (!name) throw new InputError('A model id is required.');
    const blocked = reachesInternet(row.provider, name, row.base_url);
    if (blocked) throw new InputError(`${blocked} Agents may not reach the internet by themselves, so it cannot be added.`);
    const existing = this.db.get<ModelRow>('SELECT * FROM models WHERE connection_id = ? AND model = ?', id, name);
    // Not when the user took a model off it: then the next one is theirs to decide about as well.
    const always = !existing && this.models(id).every((model) => this.ledger.free.of(id, model.model)) ? this.alwaysFree(row) : null;
    if (!existing) {
      const seeded = seedRate(row.provider, name);
      const reported = this.reported.get(id)?.get(name);
      const local = row.kind === 'local';
      this.db.run(
        `INSERT INTO models (connection_id, model, enabled, input_rate, output_rate, cached_input_rate, cache_write_rate, max_output_tokens, effective_date, rate_source, catalog_version, capabilities, facts, decision, writes, fast_input_rate, fast_output_rate, unit_rate)
         VALUES (?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, name,
        seeded?.entry.input ?? (local ? 0 : null),
        seeded?.entry.output ?? (local ? 0 : null),
        seeded?.entry.cachedInput ?? null,
        seeded?.entry.cacheWrite ?? null,
        local ? null : DEFAULT_MANAGED_OUTPUT_TOKENS,
        seeded?.effectiveDate ?? null,
        seeded ? 'catalog' : local ? 'local' : null,
        seeded?.version ?? null,
        reported ? JSON.stringify(reported.capabilities) : null,
        reported ? JSON.stringify(reported.facts) : null,
        // A guess from its name. The user can say otherwise.
        looksLikeDecision(name, row.provider) ? 1 : 0, alsoWrites(name) ? 1 : 0,
        seeded?.entry.fast?.input ?? null, seeded?.entry.fast?.output ?? null, seeded?.entry.unit ?? null,
      );
    }
    if ('decision' in input) {
      const decision = input.decision === true;
      const user = decision ? null : this.db.get<{ name: string }>('SELECT name FROM agents WHERE lead_connection_id = ? AND lead_model = ? AND deleted_at IS NULL LIMIT 1', id, name);
      if (user) throw new InputError(`${user.name} is led by this model, which only a decision model can do.`);
      this.db.run('UPDATE models SET decision = ? WHERE connection_id = ? AND model = ?', decision ? 1 : 0, id, name);
    }
    if ('kind' in input) {
      const kind = input.kind ? MODEL_KINDS.find((one) => one === input.kind && one !== 'decision') : null;
      if (kind === undefined) throw new InputError(`What a model is for is one of: ${MODEL_KINDS.filter((one) => one !== 'decision').join(', ')}.`);
      this.db.run('UPDATE models SET kind = ? WHERE connection_id = ? AND model = ?', kind, id, name);
    }
    if ('unitRate' in input) this.db.run('UPDATE models SET unit_rate = ? WHERE connection_id = ? AND model = ?', optionalRate(input.unitRate, 'The price'), id, name);
    if ('writes' in input) this.db.run('UPDATE models SET writes = ? WHERE connection_id = ? AND model = ?', input.writes === true ? 1 : 0, id, name);
    if ('fastInputRate' in input || 'fastOutputRate' in input) {
      const now = this.db.get<ModelRow>('SELECT * FROM models WHERE connection_id = ? AND model = ?', id, name)!;
      const next = [input.fastInputRate === undefined ? now.fast_input_rate : optionalRate(input.fastInputRate, 'Fast input rate'), input.fastOutputRate === undefined ? now.fast_output_rate : optionalRate(input.fastOutputRate, 'Fast output rate')] as const;
      this.db.run('UPDATE models SET fast_input_rate = ?, fast_output_rate = ? WHERE connection_id = ? AND model = ?', ...next, id, name);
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
    if (always && this.ledger.ratesFor(id, name) === null) this.putOnFree(row, always, [name]);
    this.ledger.notify(id);
    this.hub.emit('providers');
  }

  removeModel(id: string, model: string): void {
    const inUse = this.db.get<{ name: string }>('SELECT name FROM agents WHERE ((connection_id = ? AND model = ?) OR (lead_connection_id = ? AND lead_model = ?)) AND deleted_at IS NULL LIMIT 1', id, model, id, model);
    if (inUse) throw new InputError(`Agent "${inUse.name}" uses this model.`);
    this.db.run('DELETE FROM models WHERE connection_id = ? AND model = ?', id, model);
    const allowance = this.ledger.free.of(id, model);
    if (allowance?.models.length === 1) this.ledger.free.remove(allowance.id);
    else if (allowance) this.ledger.free.save({ ...allowance, models: allowance.models.filter((other) => other !== model) });
    this.hub.emit('providers');
  }
}
