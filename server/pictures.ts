import crypto from 'node:crypto';
import type { Db } from './db.js';
import { InputError } from './providers.js';

export const MAX_PICTURE_BYTES = 512 * 1024;

const SIGNATURES: Record<string, (data: Buffer) => boolean> = {
  'image/png': (data) => data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': (data) => data.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  'image/webp': (data) => data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP',
};

/**
 * Store a picture sent as a data: URL and return its id, the hash of its bytes.
 * Only bitmap formats are kept: an SVG can carry script, so the browser turns
 * one into a bitmap before sending it.
 */
export function savePicture(db: Db, input: unknown): string {
  const match = typeof input === 'string' ? /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/]+={0,2})$/.exec(input) : null;
  if (!match) throw new InputError('An agent picture must be a PNG, JPEG or WebP image.');
  const mime = match[1]!;
  const data = Buffer.from(match[2]!, 'base64');
  if (data.length > MAX_PICTURE_BYTES) throw new InputError(`An agent picture may be at most ${MAX_PICTURE_BYTES / 1024} KB.`);
  if (!SIGNATURES[mime]!(data)) throw new InputError('That file is not the kind of image it says it is.');
  const id = crypto.createHash('sha256').update(data).digest('hex');
  db.run('INSERT OR IGNORE INTO pictures (id, mime, data, created_at) VALUES (?, ?, ?, ?)', id, mime, data, Date.now());
  return id;
}

export function readPicture(db: Db, id: string): { mime: string; data: Buffer } | null {
  const row = db.get<{ mime: string; data: Uint8Array }>('SELECT mime, data FROM pictures WHERE id = ?', id);
  return row ? { mime: row.mime, data: Buffer.from(row.data) } : null;
}

/** Drop pictures that no agent and no past run shows any more. */
export function prunePictures(db: Db): void {
  db.run(`DELETE FROM pictures WHERE id NOT IN (
    SELECT picture FROM agents WHERE picture IS NOT NULL AND deleted_at IS NULL
    UNION SELECT picture FROM run_agents WHERE picture IS NOT NULL)`);
}

/** The lowest default block no current agent has, so a small team never shares one. */
export function nextLook(db: Db): number {
  const used = new Set(db.all<{ look: number }>('SELECT look FROM agents WHERE deleted_at IS NULL').map((row) => row.look));
  let look = 0;
  while (used.has(look)) look += 1;
  return look;
}
