// Brings the OpenRouter part of catalog/rates.json up to date from OpenRouter's own model list, and
// says where the other providers' prices differ from models.dev. Those are kept by hand, from each
// provider's pricing page: models.dev can lag behind, so a difference is a reason to look, not to copy.
// Run it by hand: npm run rates
import fs from 'node:fs';
import path from 'node:path';
import { reachesInternet } from '../server/providers.js';
import type { CatalogEntry } from '../server/rates.js';

const file = path.join(path.dirname(import.meta.dirname), 'catalog', 'rates.json');
const SOURCE = 'https://openrouter.ai/api/v1/models';
/** Our provider ids, and those of models.dev where they differ. */
const PROVIDERS: Record<string, string> = { openai: 'openai', anthropic: 'anthropic', google: 'google', meta: 'meta', moonshot: 'moonshotai', groq: 'groq', mistral: 'mistral', deepseek: 'deepseek', together: 'togetherai' };

async function get(url: string): Promise<any> {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}.`);
  return response.json();
}

/** Dollars per token, as text, to dollars per million. */
const perMillion = (price: string | undefined) => (price === undefined ? undefined : Number((Number(price) * 1e6).toPrecision(8)));

function fromOpenRouter(model: any): CatalogEntry | null {
  if (!model.supported_parameters?.includes('tools') || !model.architecture?.output_modalities?.includes('text')) return null;
  // Batch variants do not answer right away, and routers have no price of their own.
  if (model.id.endsWith(':batch') || Number(model.pricing.prompt) < 0 || reachesInternet('openrouter', model.id)) return null;
  const overrides: any[] = model.pricing.overrides ?? [];
  // Where the price depends on the time, the highest counts, so that a spending cap is not passed unnoticed.
  const timed = overrides.filter((entry) => entry.min_prompt_tokens === undefined);
  const long = overrides.filter((entry) => entry.min_prompt_tokens !== undefined).sort((a, b) => a.min_prompt_tokens - b.min_prompt_tokens)[0];
  const highest = (key: string) => {
    const prices = [model.pricing, ...timed].map((entry) => perMillion(entry[key])).filter((price) => price !== undefined);
    return prices.length ? Math.max(...prices) : undefined;
  };
  const [cachedInput, cacheWrite] = [highest('input_cache_read'), highest('input_cache_write')];
  const notes = [
    ...(timed.length ? ['Varies with the time of day; the highest price is shown.'] : []),
    ...(long ? [`Prompts from ${long.min_prompt_tokens / 1000}K tokens cost ${perMillion(long.prompt)} / ${perMillion(long.completion)}.`] : []),
  ];
  return {
    provider: 'openrouter', model: model.id, input: highest('prompt')!, output: highest('completion')!,
    ...(cachedInput === undefined ? {} : { cachedInput }), ...(cacheWrite === undefined ? {} : { cacheWrite }),
    source: SOURCE, ...(notes.length ? { note: notes.join(' ') } : {}),
  };
}

const catalog = JSON.parse(fs.readFileSync(file, 'utf8')) as { entries: CatalogEntry[]; [key: string]: unknown };
const kept = catalog.entries.filter((entry) => entry.provider !== 'openrouter');
const openrouter = ((await get(SOURCE)).data as any[]).map(fromOpenRouter).filter((entry) => entry !== null).sort((a, b) => (a.model < b.model ? -1 : 1));
if (openrouter.length < 50) throw new Error(`OpenRouter listed only ${openrouter.length} usable models, so nothing was changed.`);

const { entries: _entries, ...head } = catalog;
const today = new Date().toISOString().slice(0, 10);
const groups = [...new Set(kept.map((entry) => entry.provider))].map((provider) => kept.filter((entry) => entry.provider === provider));
fs.writeFileSync(file, `${JSON.stringify({ ...head, version: today, effectiveDate: today }, null, 2).replace(/\n}$/, '')},\n  "entries": [\n${
  [...groups, openrouter].map((group) => group.map((entry) => `    ${JSON.stringify(entry)}`).join(',\n')).join(',\n\n')}\n  ]\n}\n`);
console.log(`Wrote ${openrouter.length} OpenRouter prices; kept ${kept.length} others.`);

const listed = await get('https://models.dev/api.json');
for (const [ours, theirs] of Object.entries(PROVIDERS)) {
  const models = listed[theirs]?.models ?? {};
  for (const entry of kept.filter((candidate) => candidate.provider === ours)) {
    const cost = models[entry.model]?.cost;
    if (!cost) continue;
    const pairs: Array<[string, number | null | undefined, number | undefined]> = [['input', entry.input, cost.input], ['output', entry.output, cost.output], ['cached input', entry.cachedInput, cost.cache_read], ['cache write', entry.cacheWrite, cost.cache_write]];
    for (const [what, mine, other] of pairs) if ((mine ?? undefined) !== other) console.log(`${ours} ${entry.model}: ${what} is ${mine ?? 'not set'} here, ${other ?? 'not set'} on models.dev`);
  }
  const have = new Set(kept.filter((entry) => entry.provider === ours).map((entry) => entry.model));
  const missing = Object.values<any>(models).filter((model) => model.tool_call && model.cost && !have.has(model.id) && !reachesInternet(ours, model.id)).map((model) => model.id);
  if (missing.length) console.log(`${ours}: no price here for ${missing.join(', ')}`);
}
