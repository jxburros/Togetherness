import type { ContentPart } from '@jxburros/ai-nugget';

/** What a model has to be able to take in for a file to be any use to it. `file` is a PDF. */
export type MediaKind = 'image' | 'file' | 'audio' | 'video';

export interface MediaType { kind: MediaKind; mime: string }

export const MEDIA_WORDS: Record<MediaKind, string> = { image: 'pictures', file: 'PDF files', audio: 'audio', video: 'video' };

/**
 * Largest file of each kind. It travels with every later request of the agent
 * that opened it, and providers take about 20 MB in one request, a third of
 * which is lost to encoding.
 */
export const MAX_MEDIA_BYTES: Record<MediaKind, number> = { image: 3.5 * 1024 * 1024, file: 10 * 1024 * 1024, audio: 10 * 1024 * 1024, video: 10 * 1024 * 1024 };
/** For everything an agent has open at once. */
export const MAX_OPEN_MEDIA_BYTES = 13 * 1024 * 1024;
/** A longer PDF is read some pages at a time. */
export const MAX_WHOLE_PDF_PAGES = 20;

/** The kind of file, from its first bytes rather than its name; null for anything a provider would not take. */
export function mediaType(data: Buffer): MediaType | null {
  const ascii = (from: number, to: number) => data.toString('latin1', from, to);
  if (ascii(0, 5) === '%PDF-') return { kind: 'file', mime: 'application/pdf' };
  if (data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { kind: 'image', mime: 'image/png' };
  if (data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return { kind: 'image', mime: 'image/jpeg' };
  if (/^GIF8[79]a$/.test(ascii(0, 6))) return { kind: 'image', mime: 'image/gif' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return { kind: 'image', mime: 'image/webp' };
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return { kind: 'audio', mime: 'audio/wav' };
  if (ascii(0, 4) === 'OggS') return { kind: 'audio', mime: 'audio/ogg' };
  if (ascii(0, 4) === 'fLaC') return { kind: 'audio', mime: 'audio/flac' };
  // An MP3 starts with its tags, or straight away with a frame (layer 3).
  if (ascii(0, 3) === 'ID3' || (data[0] === 0xff && (data[1]! & 0xe6) === 0xe2)) return { kind: 'audio', mime: 'audio/mpeg' };
  if (ascii(4, 8) === 'ftyp') {
    const brand = ascii(8, 12);
    if (/^(hei|hev|mif|msf|avi)/.test(brand)) return null;
    if (/^M4[AB]/.test(brand)) return { kind: 'audio', mime: 'audio/mp4' };
    return { kind: 'video', mime: brand === 'qt  ' ? 'video/quicktime' : 'video/mp4' };
  }
  if (data.subarray(0, 4).equals(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))) return ascii(0, 64).includes('webm') ? { kind: 'video', mime: 'video/webm' } : null;
  return null;
}

/** Files that are not text and that a program may leave in the working folder, by the ending each kind must have. */
const KEEPABLE: Record<string, RegExp> = {
  'application/pdf': /\.pdf$/i, 'image/png': /\.png$/i, 'image/jpeg': /\.jpe?g$/i, 'image/gif': /\.gif$/i, 'image/webp': /\.webp$/i,
  'audio/wav': /\.wav$/i, 'audio/ogg': /\.(ogg|oga|opus)$/i, 'audio/flac': /\.flac$/i, 'audio/mpeg': /\.mp3$/i, 'audio/mp4': /\.m4a$/i, 'audio/midi': /\.midi?$/i,
  'video/mp4': /\.mp4$/i, 'video/quicktime': /\.mov$/i, 'video/webm': /\.webm$/i,
};
export const KEEPABLE_WORDS = 'text, PDF, PNG, JPEG, GIF, WebP, WAV, MP3, OGG, FLAC, M4A, MIDI, MP4, MOV and WebM';

/** The type of a file a program made, if its content is of a kind that may be kept and its name says the same. */
export function keepableType(name: string, data: Buffer): string | null {
  const mime = data.toString('latin1', 0, 4) === 'MThd' ? 'audio/midi' : mediaType(data)?.mime;
  return mime && KEEPABLE[mime]!.test(name) ? mime : null;
}

/**
 * About what a file costs to send, in tokens. Providers charge for a PDF by the
 * page and for sound and video by the second, which is guessed here from
 * ordinary bit rates; the provider's own count replaces the guess.
 */
export function mediaTokens(type: MediaType, bytes: number, pages: number | null): number {
  if (type.kind === 'file') return (pages ?? Math.max(1, Math.ceil(bytes / 50_000))) * 2500;
  if (type.kind === 'audio') return Math.max(100, Math.ceil(bytes / (type.mime === 'audio/wav' || type.mime === 'audio/flac' ? 4000 : 500)));
  if (type.kind === 'video') return Math.max(300, Math.ceil(bytes / 700));
  return 1500;
}

/** The app's own note of what a part costs, beside it because the part itself goes to the provider. */
const prices = new WeakMap<object, number>();
export function priced(part: ContentPart, tokens: number): ContentPart {
  prices.set(part, tokens);
  return part;
}
export const priceOf = (part: object): number | undefined => prices.get(part);
