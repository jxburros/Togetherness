import { createHash } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import { InputError } from './providers.js';

interface Source { path: string; bytes: number; read(): Buffer }
const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');

/** One bounded member at a time. A trailer covers names, lengths, order and data. */
export function* bundle(files: Source[]) {
  if (!files.length || files.length > 15000) throw new InputError('Choose a nonempty bundle of up to 15,000 files.');
  const hash = createHash('sha256');
  const add = (data: Buffer) => { hash.update(data); return data; };
  yield add(Buffer.from('TGPACK1\n'));
  for (const file of files) {
    const data = file.read();
    if (data.length !== file.bytes || data.length > 120*1024*1024) throw new InputError('Bundle member changed or too large.');
    const header = Buffer.from(JSON.stringify([file.path,file.bytes,digest(data)]));
    const len = Buffer.alloc(4);
    len.writeUInt32BE(header.length);
    yield add(len);
    yield add(header);
    yield add(data);
  }
  yield add(Buffer.alloc(4));
  yield hash.digest();
}

export async function sendBundle(res: Response, name: string, files: Source[]) {
  res.attachment('togetherness-'+name+'.tgpack').set({'Content-Type':'application/octet-stream','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
  try { await pipeline(Readable.from(bundle(files)), res); }
  catch (error) { if (!res.headersSent && !res.destroyed) throw error; res.destroy(); }
}
