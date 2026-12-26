import type { Capabilities } from './capabilities.js';
import { parseJson } from './db.js';
import { InputError } from './providers.js';

/**
 * How an agent uses its model: how hard it thinks, whether it pays for faster
 * answers, and anything else its provider lets a request say. All of it is
 * optional, and what is not set is not sent, so the provider's own default holds.
 */
export const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];

export interface ModelSettings {
  effort?: Effort;
  /** Paid for at the model's fast price. */
  fast?: true;
  temperature?: number;
  topP?: number;
  /** Further fields for the request, as the provider names them. Only those in EXTRAS. */
  extra?: Record<string, unknown>;
}

/**
 * Fields a user may add. A list of what is allowed and not of what is
 * forbidden: a field that is unknown here could give agents a way to the
 * internet, replace their tools or conversation, or change what a call costs
 * without the caps knowing.
 */
const EXTRAS: Record<string, 'value' | readonly string[]> = {
  top_k: 'value', min_p: 'value', seed: 'value', verbosity: 'value', frequency_penalty: 'value', presence_penalty: 'value', repetition_penalty: 'value', repeat_penalty: 'value',
  parallel_tool_calls: 'value', stop: 'value', logit_bias: 'value', keep_alive: 'value',
  text: ['verbosity'],
  generationConfig: ['topK', 'seed', 'presencePenalty', 'frequencyPenalty', 'stopSequences', 'mediaResolution'],
  options: ['num_ctx', 'num_predict', 'num_gpu', 'num_thread', 'num_batch', 'top_k', 'min_p', 'typical_p', 'seed', 'repeat_penalty', 'repeat_last_n', 'presence_penalty', 'frequency_penalty', 'mirostat', 'mirostat_eta', 'mirostat_tau', 'stop'],
  chat_template_kwargs: ['enable_thinking', 'thinking', 'reasoning_effort', 'preserve_thinking'],
};
const MAX_EXTRA_CHARS = 4000;

const plain = (value: unknown): boolean => value === null || ['string', 'number', 'boolean'].includes(typeof value) || (Array.isArray(value) && value.every((one) => ['string', 'number'].includes(typeof one)));
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

function readExtra(input: unknown): Record<string, unknown> | undefined {
  if (input === undefined || input === null || input === '') return undefined;
  let given = input;
  if (typeof input === 'string') {
    try { given = JSON.parse(input); } catch { throw new InputError('Further options have to be JSON, such as {"top_k": 40}.'); }
  }
  if (!isRecord(given)) throw new InputError('Further options have to be JSON with names and values, such as {"top_k": 40}.');
  if (JSON.stringify(given).length > MAX_EXTRA_CHARS) throw new InputError('That is too much for further options.');
  for (const [key, value] of Object.entries(given)) {
    const allowed = Object.hasOwn(EXTRAS, key) ? EXTRAS[key]! : null;
    if (/^(service_tier|speed)$/.test(key)) throw new InputError(`${key} changes what a call costs. Choose Fast under Speed instead, so that the caps count the right price.`);
    if (/effort|thinking|reasoning|^think$/i.test(key)) throw new InputError(`Set how hard it thinks under Effort, not as ${key}.`);
    if (allowed === null) throw new InputError(`${key} is not an option that can be set here. These can: ${Object.keys(EXTRAS).join(', ')}.`);
    if (allowed === 'value') {
      if (!plain(value) && !(key === 'logit_bias' && isRecord(value) && Object.values(value).every(plain))) throw new InputError(`${key} takes a plain value.`);
      continue;
    }
    if (!isRecord(value)) throw new InputError(`${key} takes names and values.`);
    for (const [name, inner] of Object.entries(value)) if (!allowed.includes(name) || !plain(inner)) throw new InputError(`${key}.${name} is not an option that can be set here. These can: ${allowed.join(', ')}.`);
  }
  return Object.keys(given).length ? given : undefined;
}

/** What the user entered, checked. */
export function readSettings(input: unknown): ModelSettings {
  if (input === undefined || input === null) return {};
  if (!isRecord(input)) throw new InputError('The options of the model are not in a form the app knows.');
  const number = (value: unknown, label: string, most: number) => {
    if (value === undefined || value === null || value === '') return undefined;
    const found = Number(value);
    if (!Number.isFinite(found) || found < 0 || found > most) throw new InputError(`${label} goes from 0 to ${most}.`);
    return found;
  };
  const effort = input.effort ? EFFORTS.find((one) => one === input.effort) : undefined;
  if (input.effort && !effort) throw new InputError(`Effort is one of: ${EFFORTS.join(', ')}.`);
  const temperature = number(input.temperature, 'Temperature', 2);
  const topP = number(input.topP, 'Top P', 1);
  const extra = readExtra(input.extra);
  return { ...(effort ? { effort } : {}), ...(input.fast === true ? { fast: true as const } : {}), ...(temperature !== undefined ? { temperature } : {}), ...(topP !== undefined ? { topP } : {}), ...(extra ? { extra } : {}) };
}

export const storedSettings = (text: unknown): ModelSettings => {
  const found = parseJson<ModelSettings | null>(text, null);
  return found && typeof found === 'object' ? found : {};
};

const EFFORT_WORDS: Record<Effort, string> = { none: 'none', minimal: 'minimal', low: 'low', medium: 'medium', high: 'high', xhigh: 'extra high', max: 'max' };

/** In words, for timelines and exports. Speed is left out unless asked for: it changes when an answer comes and what it costs, not what it is. */
export function settingsWords(settings: ModelSettings, withSpeed = false): string {
  return [
    ...(settings.effort ? [`effort ${EFFORT_WORDS[settings.effort]}`] : []),
    ...(withSpeed && settings.fast ? ['fast'] : []),
    ...(settings.temperature !== undefined ? [`temperature ${settings.temperature}`] : []),
    ...(settings.topP !== undefined ? [`top P ${settings.topP}`] : []),
    ...(settings.extra ? [JSON.stringify(settings.extra)] : []),
  ].join(', ') || 'Provider defaults';
}

/**
 * The efforts to offer for a model. Providers do not list them, so this
 * follows their documentation as of December 2026. Where a model takes fewer
 * than offered, the provider refuses the call and says so.
 */
export function effortsFor(provider: string, model: string, capabilities: Capabilities): Effort[] {
  if (capabilities.reasoning === false) return [];
  if (provider === 'anthropic') {
    if (/^claude-(?:(?:fable|mythos|opus|sonnet|haiku)-[5-9]|mythos-preview|opus-4-[78])/.test(model)) return ['low', 'medium', 'high', 'xhigh', 'max'];
    if (/^claude-(?:opus|sonnet)-4-6/.test(model)) return ['low', 'medium', 'high', 'max'];
    return /^claude-opus-4-5/.test(model) ? ['low', 'medium', 'high'] : [];
  }
  if (provider === 'openai') return [...(/astra|gpt-6\.1-sol/.test(model) ? [] : ['none' as const]), 'low', 'medium', 'high', 'xhigh', 'max'];
  if (provider === 'google') return ['minimal', 'low', 'medium', 'high'];
  // Ollama's switch for thinking is on or off.
  if (provider === 'ollama') return ['none', 'high'];
  return ['none', 'low', 'medium', 'high'];
}

/** Whether temperature and top P can be set. The latest Claude and OpenAI's reasoning models refuse them. */
export function takesSampling(provider: string, model: string, capabilities: Capabilities): boolean {
  if (provider === 'anthropic') return effortsFor(provider, model, capabilities).length === 0 || /-4-[56]/.test(model);
  return provider !== 'openai' || capabilities.reasoning === false;
}

/** How a provider is asked for its faster and dearer service. Null where it has none that the app knows a price for. */
export function fastOption(provider: string, responsesApi: boolean): Record<string, unknown> | null {
  if (provider === 'anthropic') return { speed: 'fast' };
  return responsesApi ? { service_tier: 'fast' } : null;
}
