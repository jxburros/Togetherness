import fs from 'node:fs';
import { parseJson } from './db.js';
import { findAppFile } from './paths.js';

/**
 * What a model can do, in broad terms. This is about the model: what an agent
 * can do in a run also depends on the tools the app gives it.
 *
 * To add one, add it here and to CAPABILITIES in web/src/Capabilities.tsx, and
 * fill it in from the sources below.
 */
export const CAPABILITY_IDS = ['text', 'tools', 'reasoning', 'vision', 'documents', 'audio', 'video', 'images'] as const;
export type Capability = (typeof CAPABILITY_IDS)[number];

/** Yes or no for each; one that is left out is not known. */
export type Capabilities = Partial<Record<Capability, boolean>>;

/** How agents are told each one. */
const WORDS: Record<Capability, string> = {
  text: 'text',
  tools: 'tool calling',
  reasoning: 'reasoning',
  vision: 'vision (image input)',
  documents: 'PDF input',
  audio: 'audio input',
  video: 'video input',
  images: 'image generation',
};

/** Who is told what the agents on a run can do: nobody, each agent about itself only, or everyone about everyone. */
export type CapabilityView = 'hidden' | 'own' | 'all';
export const isCapabilityView = (value: unknown): value is CapabilityView => value === 'hidden' || value === 'own' || value === 'all';

/** The ones known to be there, in words. */
export function describeCapabilities(capabilities: Capabilities): string {
  return CAPABILITY_IDS.filter((id) => capabilities[id]).map((id) => WORDS[id]).join(', ') || 'none known';
}

/** Keep only known capabilities with a plain yes or no. Null if `input` is not an object. */
export function cleanCapabilities(input: unknown): Capabilities | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const record = input as Record<string, unknown>;
  return Object.fromEntries(CAPABILITY_IDS.filter((id) => typeof record[id] === 'boolean').map((id) => [id, record[id]])) as Capabilities;
}

export const storedCapabilities = (text: unknown): Capabilities => cleanCapabilities(parseJson<unknown>(text, null)) ?? {};

// ---- the list that ships with the app ----

/** `can` lists capabilities; the rest is read by facts.ts. */
type CatalogEntry = { can: Capability[] } & Record<string, unknown>;
let bundled: Record<string, Record<string, CatalogEntry>> | null = null;

export function catalogEntry(provider: string, model: string): CatalogEntry | undefined {
  bundled ??= (JSON.parse(fs.readFileSync(findAppFile('catalog/capabilities.json'), 'utf8')) as { providers: NonNullable<typeof bundled> }).providers;
  const models = bundled[provider];
  if (!models) return undefined;
  // A dated or "latest" version of a listed model counts as that model; any other suffix may be a different one.
  return Object.hasOwn(models, model) ? models[model] : models[model.replace(/[-@](?:\d{4}-?\d{2}-?\d{2}|\d{4}|latest)$/, '')];
}

function fromCatalog(provider: string, model: string): Capabilities {
  const can = catalogEntry(provider, model)?.can;
  return can ? Object.fromEntries(CAPABILITY_IDS.map((id) => [id, can.includes(id)])) : {};
}

/** What is known about a model: what its provider reported, then the list that ships with the app. */
export function detectedCapabilities(provider: string, model: string, reported: unknown): Capabilities {
  return { text: true, ...fromCatalog(provider, model), ...storedCapabilities(reported) };
}

// ---- what providers report in their model lists ----

const object = (value: unknown): Record<string, any> => (value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, any> : {});
const strings = (value: unknown): string[] | null => (Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : null);

/** One entry of a provider's model list. Most providers say nothing here; anything not stated is left out. */
export function reportedCapabilities(provider: string, entry: unknown): Capabilities {
  const row = object(entry);
  const can = object(row.capabilities);
  const found: Partial<Record<Capability, unknown>> = {};
  if (provider === 'anthropic') {
    Object.assign(found, { reasoning: can.thinking?.supported, vision: can.image_input?.supported, documents: can.pdf_input?.supported });
  } else if (provider === 'moonshot') {
    Object.assign(found, { reasoning: row.supports_reasoning, vision: row.supports_image_in, video: row.supports_video_in });
  } else if (provider === 'mistral') {
    Object.assign(found, { tools: can.function_calling, reasoning: can.reasoning, vision: can.vision, audio: can.audio });
  } else if (provider === 'openrouter') {
    const takes = strings(row.architecture?.input_modalities);
    const makes = strings(row.architecture?.output_modalities);
    const settings = strings(row.supported_parameters);
    if (takes) Object.assign(found, { vision: takes.includes('image'), documents: takes.includes('file'), audio: takes.includes('audio'), video: takes.includes('video') });
    if (makes) found.images = makes.includes('image');
    if (settings) Object.assign(found, { tools: settings.includes('tools'), reasoning: settings.includes('reasoning') });
  } else if (provider === 'ollama') {
    const list = strings(row.capabilities);
    if (list) Object.assign(found, { tools: list.includes('tools'), reasoning: list.includes('thinking'), vision: list.includes('vision') });
  }
  return cleanCapabilities(found)!;
}
