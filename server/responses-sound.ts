import type { ChatMessage, ContentPart } from '@jxburros/ai-nugget';

/**
 * Sound for OpenAI's Responses API, which takes it as `input_audio` with a data
 * URL. The model library knows no such part there and refuses the whole
 * request, so sound goes through it as a file, and becomes what OpenAI expects
 * on its way out. Once the library can do this, this file can go.
 */

/** What OpenAI lists for it. FLAC is not among them. */
export const RESPONSES_SOUND = new Set(['audio/wav', 'audio/mpeg', 'audio/mp4', 'audio/webm', 'audio/ogg']);

/** Messages without sound stay the same objects: the library remembers things about them. */
export function soundAsFiles(messages: ChatMessage[]): ChatMessage[] {
  return messages.map((message) => (Array.isArray(message.content) && message.content.some((part) => part.type === 'audio')
    ? { ...message, content: message.content.map((part): ContentPart => (part.type === 'audio' ? { ...part, type: 'file' } : part)) } : message));
}

/** Only files that hold sound are touched. */
export function filesAsSound(body: string): string {
  if (!body.includes('"data:audio/')) return body;
  const request = JSON.parse(body) as { input?: unknown };
  if (!Array.isArray(request.input)) return body;
  for (const item of request.input as Array<{ content?: unknown }>) {
    if (!Array.isArray(item?.content)) continue;
    item.content = item.content.map((part) => (part?.type === 'input_file' && String(part.file_data).startsWith('data:audio/') ? { type: 'input_audio', audio_url: part.file_data } : part));
  }
  return JSON.stringify(request);
}

export function sendingSound(transport: typeof fetch): typeof fetch {
  return (input, init) => transport(input, typeof init?.body === 'string' ? { ...init, body: filesAsSound(init.body) } : init);
}
