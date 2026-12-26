import type { Capabilities } from './capabilities.js';
import { alsoWrites, looksLikeDecision } from './decisions.js';

/**
 * What a model is for. Only a 'full' one can be an agent that reads, writes
 * and uses tools. The others do one thing each.
 */
export const MODEL_KINDS = ['full', 'decision', 'image', 'speech', 'transcribe', 'document', 'video', 'music', 'embedding', 'other'] as const;
export type ModelKind = (typeof MODEL_KINDS)[number];

/** By name, for models whose provider does not say. The first that fits counts. */
const BY_NAME: Array<[RegExp, ModelKind]> = [
  [/embed|(^|[-/])(bge|gte|e5|minilm)([-.]|$)/i, 'embedding'],
  [/transcri|whisper|speech-to-text|(^|[-/])stt([-_]|$)|voxtral|scribe/i, 'transcribe'],
  [/(^|[-/_])tts([-_/.]|$)|text-to-speech|orpheus|(^|[-/])speech[-_]/i, 'speech'],
  [/(^|[-/_])ocr([-_/.]|$)/i, 'document'],
  [/gpt-image|dall-e|imagen|(^|[-/_])image([-_/.]|$)|flux|stable-diffusion|sdxl|seedream|ideogram|recraft/i, 'image'],
  [/(^|[-/])(veo|sora|kling|runway|wan)[-.\d]|video-gen/i, 'video'],
  [/lyria|music/i, 'music'],
  [/rerank|moderation|guard|realtime|(^|[-/])live([-_]|$)|computer-use|babbage|davinci|search-api|native-audio/i, 'other'],
];

export function kindsOf(provider: string, model: string, capabilities: Capabilities = {}): ModelKind[] {
  if (looksLikeDecision(model, provider)) return alsoWrites(model) ? ['full', 'decision'] : ['decision'];
  const named = BY_NAME.find(([pattern]) => pattern.test(model))?.[1];
  // One that is known to use tools is an ordinary model, whatever it is called.
  if (named && !capabilities.tools) return [named];
  return ['full'];
}
