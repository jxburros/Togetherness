import { catalogEntry } from './capabilities.js';
import { parseJson } from './db.js';

/**
 * What is known about a model besides what it can do. Everything is optional:
 * what neither the provider nor the list that ships with the app says is left out.
 */
export interface ModelFacts {
  /** Most tokens it can take in at once. */
  context?: number;
  /** Most tokens in one reply. */
  output?: number;
  /** Where its training data ends: YYYY-MM or YYYY-MM-DD. */
  knowledge?: string;
  released?: string;
  /** Its provider is withdrawing it: from this date, or true when no date is given. */
  retiring?: string | true;
}

const object = (value: unknown): Record<string, any> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {});
const limit = (value: unknown) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : undefined);
const date = (value: unknown) => (typeof value === 'string' ? /^\d{4}-(?:0[1-9]|1[0-2])(?:-\d{2})?/.exec(value)?.[0] : undefined);

/** Keep only what is well formed. */
function clean(input: unknown): ModelFacts {
  const { context, output, knowledge, released, retiring } = object(input);
  const facts = { context: limit(context), output: limit(output), knowledge: date(knowledge), released: date(released), retiring: retiring === true ? true as const : date(retiring) };
  return Object.fromEntries(Object.entries(facts).filter(([, value]) => value !== undefined));
}

export const storedFacts = (text: unknown): ModelFacts => clean(parseJson<unknown>(text, null));

/** What the provider reported when its models were last listed, then the list that ships with the app. */
export function modelFacts(provider: string, model: string, reported: unknown): ModelFacts {
  return { ...clean(catalogEntry(provider, model)), ...storedFacts(reported) };
}

/** One entry of a provider's model list. OpenAI and Google say nothing here that the app reads. */
export function reportedFacts(provider: string, entry: unknown): ModelFacts {
  const row = object(entry);
  if (provider === 'anthropic') return clean({ context: row.max_input_tokens, output: row.max_tokens });
  if (provider === 'moonshot') return clean({ context: row.context_length });
  if (provider === 'mistral') return clean({ context: row.max_context_length, retiring: row.deprecation });
  if (provider === 'groq') return clean({ context: row.context_window, output: row.max_completion_tokens });
  // Its `created` is when OpenRouter added the model, which is not when it came out.
  if (provider === 'openrouter') return clean({ context: row.context_length, output: row.top_provider?.max_completion_tokens, knowledge: row.knowledge_cutoff, retiring: row.expiration_date });
  return {};
}

/** What an agent may hear about a model. `output` is what a reply can be here, after the limit the user set. */
export type ToldFacts = Pick<ModelFacts, 'context' | 'output' | 'knowledge'>;

export function toldFacts(facts: ModelFacts, maxOutputTokens: number | null): ToldFacts {
  const output = Math.min(facts.output ?? Infinity, maxOutputTokens ?? Infinity);
  return clean({ context: facts.context, output, knowledge: facts.knowledge });
}

const month = (text: string) => new Date(`${text.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

/** In words, or nothing when nothing is known. */
export function describeFacts(facts: ToldFacts): string {
  return [
    ...(facts.context ? [`Context limit: ${facts.context.toLocaleString('en-US')} tokens.`] : []),
    ...(facts.output ? [`Longest reply: ${facts.output.toLocaleString('en-US')} tokens.`] : []),
    ...(facts.knowledge ? [`Knowledge cutoff: ${month(facts.knowledge)}.`] : []),
  ].join(' ');
}
