import path from 'node:path';
import type { Db } from './db.js';
import type { ModelKind } from './kinds.js';
import { mediaType } from './media.js';
import type { Providers } from './providers.js';
import type { Ledger } from './usage.js';

/**
 * Agents that do one thing: make a picture, write down what is said in a
 * recording, read a document, speak a text. They stand by, are called on with a
 * task, answer with a file or a text, and stand by again. They have no
 * conversation, no turn and no tools.
 *
 * Each kind says what it takes, what it gives and how it is paid for. The
 * requests follow the providers' documentation as read in December 2026:
 * OpenAI's (POST /images/generations, /images/edits, /audio/transcriptions and
 * /audio/speech), which Groq and many others share, Google's Interactions API
 * for pictures, and Mistral's POST /ocr.
 */
export const MAKER_KINDS = ['image', 'speech', 'transcribe', 'document'] as const;
export type MakerKind = (typeof MAKER_KINDS)[number];
export const isMaker = (kind: unknown): kind is MakerKind => MAKER_KINDS.includes(kind as MakerKind);

interface About {
  /** What it does, for agents and in lists. */
  does: string;
  /** Files it can be pointed at, by what a provider takes. */
  takes: Array<'image' | 'audio' | 'video' | 'file'>;
  most: number;
  needsFile: boolean;
  /** What one unit of a price by amount is. */
  unit: string;
}
export const MAKERS: Record<MakerKind, About> = {
  image: { does: 'makes a picture from a description, or changes pictures it is pointed at', takes: ['image'], most: 4, needsFile: false, unit: 'picture' },
  speech: { does: 'speaks the text of its task and gives back a sound file', takes: [], most: 0, needsFile: false, unit: '1,000 characters' },
  transcribe: { does: 'writes down what is said in a recording it is pointed at', takes: ['audio', 'video'], most: 1, needsFile: true, unit: 'minute' },
  document: { does: 'reads a PDF or a picture of a page it is pointed at and gives back its text with headings and tables', takes: ['file', 'image'], most: 1, needsFile: true, unit: 'page' },
};
/** Endings a result may have, the usual one first. */
const ENDINGS: Record<MakerKind, string[]> = { image: ['.png', '.jpg', '.jpeg', '.webp'], speech: ['.mp3', '.wav', '.flac'], transcribe: ['.txt', '.md'], document: ['.md', '.txt'] };

const timeoutMs = () => Number(process.env.TOGETHERNESS_MAKER_TIMEOUT_MS ?? 300_000);
const MAX_ANSWER_BYTES = 40 * 1024 * 1024;
const MAX_TASK_CHARS = 30_000;
const DEFAULT_VOICE = 'alloy';

export class MakerError extends Error {}

export interface MakerFile { path: string; data: Buffer }
export interface Made { data: Buffer | null; text: string | null; cost: number; currency: string }

/** The name a result gets. Refuses one whose ending says something else than what it is. */
export function resultName(kind: MakerKind, wanted: unknown): string | null {
  if (wanted === undefined || wanted === null || String(wanted).trim() === '') return null;
  const name = String(wanted).trim();
  if (!ENDINGS[kind].includes(path.posix.extname(name).toLowerCase())) throw new MakerError(`save_as has to end in ${ENDINGS[kind].join(', ')}.`);
  return name;
}
export const usualEnding = (kind: MakerKind) => ENDINGS[kind][0]!;

/**
 * How long a recording is, in seconds. Exact for WAV. For the rest it is taken
 * to be as long as a low bit rate would make it, so that a cap is reached early
 * rather than late; what the provider reports replaces it.
 */
export function secondsOf(data: Buffer): number {
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WAVE') {
    const rate = data.length > 32 ? data.readUInt32LE(28) : 0;
    if (rate > 0) return Math.max(1, (data.length - 44) / rate);
  }
  return Math.max(1, data.length / 4000);
}

const dataUrl = (file: MakerFile) => `data:${mediaType(file.data)?.mime ?? 'application/octet-stream'};base64,${file.data.toString('base64')}`;
/** A size a provider takes for the shape that was asked for. */
const SIZES: Record<string, string> = { square: '1024x1024', wide: '1536x1024', tall: '1024x1536' };
const RATIOS: Record<string, string> = { square: '1:1', wide: '3:2', tall: '2:3' };
export const SHAPES = Object.keys(SIZES);

interface Job { kind: MakerKind; provider: string; base: string; key: string | null; model: string; task: string; files: MakerFile[]; shape: string; ending: string; voice: string }
interface Wire { url: string; headers?: Record<string, string>; body: FormData | Record<string, unknown>; /** Answers with the file itself. */ raw?: boolean; read: (reply: any) => Omit<Reply, 'data'> & { data?: string } }
interface Reply { data: Buffer | null; text: string | null; input: number | null; output: number | null; units: number | null }

const nothing = { text: null, input: null, output: null, units: null };
const blob = (file: MakerFile) => new Blob([new Uint8Array(file.data)], { type: mediaType(file.data)?.mime ?? 'application/octet-stream' });

function wireFor(job: Job): Wire {
  const { kind, provider, base, key, model, task, files } = job;
  const bearer: Record<string, string> = key ? { Authorization: `Bearer ${key}` } : {};
  if (kind === 'image' && provider === 'google') {
    return {
      url: `${/\/v1(beta)?$/.test(base) ? base : `${base}/v1beta`}/interactions`, headers: key ? { 'x-goog-api-key': key, 'Api-Revision': '2026-05-20' } : {},
      body: {
        model, input: files.length ? [...files.map((file) => ({ type: 'image', data: file.data.toString('base64'), mime_type: mediaType(file.data)!.mime })), { type: 'text', text: task }] : task,
        response_format: { type: 'image', mime_type: /jpe?g/.test(job.ending) ? 'image/jpeg' : 'image/png', aspect_ratio: RATIOS[job.shape] },
      },
      read: (reply) => {
        const parts = (Array.isArray(reply?.steps) ? reply.steps : []).filter((step: any) => step?.type === 'model_output').flatMap((step: any) => (Array.isArray(step.content) ? step.content : []));
        return { ...nothing, data: parts.findLast((part: any) => part?.type === 'image')?.data, input: reply?.usage?.total_input_tokens ?? null, output: reply?.usage?.total_output_tokens ?? null, units: 1 };
      },
    };
  }
  if (kind === 'image') {
    const read: Wire['read'] = (reply) => ({ ...nothing, data: reply?.data?.[0]?.b64_json, input: reply?.usage?.input_tokens ?? null, output: reply?.usage?.output_tokens ?? null, units: 1 });
    const format = { '.jpg': 'jpeg', '.jpeg': 'jpeg', '.webp': 'webp' }[job.ending] ?? 'png';
    if (!files.length) return { url: `${base}/images/generations`, headers: bearer, body: { model, prompt: task, n: 1, size: SIZES[job.shape], output_format: format }, read };
    const form = new FormData();
    form.set('model', model);
    form.set('prompt', task);
    form.set('size', SIZES[job.shape]!);
    form.set('output_format', format);
    for (const file of files) form.append('image[]', blob(file), path.posix.basename(file.path));
    return { url: `${base}/images/edits`, headers: bearer, body: form, read };
  }
  if (kind === 'speech') {
    return { url: `${base}/audio/speech`, headers: bearer, body: { model, input: task, voice: job.voice, response_format: job.ending.slice(1) }, raw: true, read: () => ({ ...nothing, units: task.length / 1000 }) };
  }
  if (kind === 'transcribe') {
    const form = new FormData();
    form.set('model', model);
    form.set('file', blob(files[0]!), path.posix.basename(files[0]!.path));
    if (task) form.set('prompt', task.slice(0, 800));
    return {
      url: `${base}/audio/transcriptions`, headers: bearer, body: form,
      read: (reply) => { const seconds = Number(reply?.usage?.seconds ?? reply?.duration ?? secondsOf(files[0]!.data)); return { ...nothing, text: typeof reply?.text === 'string' ? reply.text : null, input: reply?.usage?.input_tokens ?? null, output: reply?.usage?.output_tokens ?? null, units: (Number.isFinite(seconds) ? seconds : secondsOf(files[0]!.data)) / 60 }; },
    };
  }
  const file = files[0]!;
  const picture = mediaType(file.data)?.kind === 'image';
  return {
    url: `${base}/ocr`, headers: bearer, body: { model, document: picture ? { type: 'image_url', image_url: dataUrl(file) } : { type: 'document_url', document_url: dataUrl(file) } },
    read: (reply) => { const pages: any[] = Array.isArray(reply?.pages) ? reply.pages : []; return { ...nothing, text: pages.length ? pages.map((page) => String(page?.markdown ?? '')).join('\n\n') : null, units: reply?.usage_info?.pages_processed ?? pages.length }; },
  };
}

/** Asks models that make one thing, and pays for them through the same ledger as every other call. */
export class Makers {
  private closing = new AbortController();

  constructor(private db: Db, private providers: Providers, private ledger: Ledger, private fetcher: typeof fetch = (...args) => fetch(...args)) {}

  close(): void { this.closing.abort(); }

  /** Why it cannot be asked now, or null when it can. */
  problem(ref: { connectionId: string; model: string }, kind: ModelKind | null): string | null {
    const row = this.providers.row(ref.connectionId);
    if (!row) return 'Its connection no longer exists.';
    const model = this.providers.models(row.id).find((candidate) => candidate.model === ref.model);
    if (!model || !model.enabled) return `${ref.model} is not enabled on ${row.name}.`;
    if (!isMaker(kind)) return `${ref.model} makes nothing the app can use.`;
    if (!this.ledger.ratesFor(row.id, ref.model)) return `${ref.model} on ${row.name} needs a price before it can be used.`;
    if (this.ledger.capState(row.id).noMore) return `${row.name} is at its spending cap.`;
    return null;
  }

  async make(input: { ref: { connectionId: string; model: string }; kind: MakerKind; runId: string; agent: { id: string; name: string }; task: string; files: MakerFile[]; shape?: string; ending: string; voice?: string; signal: AbortSignal }): Promise<Made> {
    const { ref, kind, task, files } = input;
    const about = MAKERS[kind];
    const problem = this.problem(ref, kind);
    if (problem) throw new MakerError(problem);
    if (task.length > MAX_TASK_CHARS) throw new MakerError(`A task for it may be at most ${MAX_TASK_CHARS.toLocaleString('en-US')} characters.`);
    if (about.needsFile && !files.length) throw new MakerError(`It ${about.does}, so point at a file.`);
    if (files.length > about.most) throw new MakerError(about.most ? `It takes at most ${about.most === 1 ? 'one file' : `${about.most} files`} at a time.` : 'It takes no files, only the text of its task.');
    for (const file of files) if (!about.takes.includes(mediaType(file.data)?.kind as 'image')) throw new MakerError(`${file.path} is not something it can work with. It ${about.does}.`);
    const row = this.providers.row(ref.connectionId)!;
    const base = (this.providers.view(row).effectiveBaseUrl ?? '').replace(/\/+$/, '');
    if (!base) throw new MakerError(`${row.name} has no address to send requests to.`);
    const wire = wireFor({ kind, provider: row.provider, base, key: this.providers.apiKey(row.id), model: ref.model, task, files, shape: SHAPES.includes(input.shape ?? '') ? input.shape! : 'square', ending: input.ending, voice: input.voice || DEFAULT_VOICE });
    // What the app expects it to cost until the provider reports: a picture counts as the tokens a large one takes.
    const guess = { input: Math.ceil(task.length / 4) + files.length * 1500, output: kind === 'image' ? 7000 : 0 };
    const verdict = this.ledger.free.next(row.id, ref.model, 'as_set', guess.input);
    if ('blocked' in verdict) throw new MakerError(verdict.blocked);
    const units = { image: 1, speech: task.length / 1000, transcribe: files[0] ? secondsOf(files[0].data) / 60 : 0, document: files[0] ? Math.max(1, (files[0].data.toString('latin1').match(/\/Type\s*\/Page(?![a-z])/g) ?? []).length) : 1 }[kind];
    const id = this.ledger.begin({ connectionId: row.id, runId: input.runId, agentId: input.agent.id, agentName: input.agent.name, model: ref.model, purpose: 'maker', inputTokens: guess.input, units, free: verdict.pay ? null : verdict.allowance });
    this.ledger.setOutputFloor(id, guess.output * 4);
    const signal = AbortSignal.any([input.signal, this.closing.signal, AbortSignal.timeout(timeoutMs())]);
    let failure: string | null = null;
    let refused = false;
    try {
      const form = wire.body instanceof FormData;
      const response = await this.fetcher(wire.url, { method: 'POST', headers: { ...(form ? {} : { 'Content-Type': 'application/json' }), ...wire.headers }, body: form ? wire.body as FormData : JSON.stringify(wire.body), signal });
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length > MAX_ANSWER_BYTES) throw new MakerError(`What ${row.name} sent back is too large.`);
      const json = () => { try { return JSON.parse(data.toString('utf8')) as any; } catch { return null; } };
      if (!response.ok) {
        refused = response.status >= 400 && response.status < 500;
        const said = json()?.error?.message ?? json()?.error ?? json()?.message ?? data.toString('utf8');
        throw new MakerError(`${row.name} answered ${response.status}${said ? `: ${String(typeof said === 'string' ? said : JSON.stringify(said)).slice(0, 500)}` : ''}.`);
      }
      const read = wire.read(wire.raw ? null : json());
      if (read.units !== null) this.ledger.setUnits(id, read.units);
      if (read.input !== null || read.output !== null) this.ledger.reconcile(id, { inputTokens: read.input ?? 0, outputTokens: read.output ?? 0, estimated: false });
      const made = wire.raw ? data : read.data ? Buffer.from(read.data, 'base64') : null;
      if (!made?.length && read.text === null) throw new MakerError(`${ref.model} sent back nothing that could be used.`);
      return { data: made, text: read.text, ...this.ledger.costOf(id) };
    } catch (error) {
      failure = error instanceof MakerError ? error.message : input.signal.aborted ? 'Stopped.' : signal.aborted ? `${ref.model} on ${row.name} did not finish in time.` : `${row.name} could not be reached: ${error instanceof Error ? error.message : String(error)}`;
      throw new MakerError(failure);
    } finally {
      this.ledger.finish(id, failure ? 'error' : 'done', failure ?? undefined, refused);
    }
  }
}
