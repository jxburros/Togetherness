import type { Readable } from 'node:stream';

/**
 * Just enough of the tar format to stream a move from one computer to another:
 * plain files with their time and whether they can be run. Long names and sizes
 * go in pax headers, so any other tar program can open the result too.
 */

const BLOCK = 512;

const padding = (size: number) => (BLOCK - (size % BLOCK)) % BLOCK;

function block(name: string, size: number, type: string, mode: number, seconds: number): Buffer {
  const header = Buffer.alloc(BLOCK);
  const octal = (value: number, at: number, length: number) => header.write(`${value.toString(8).padStart(length - 1, '0')}\0`, at, 'latin1');
  header.write(name, 0, 100, 'utf8');
  octal(mode, 100, 8);
  octal(0, 108, 8);
  octal(0, 116, 8);
  // One this large is in the pax header, which wins.
  octal(size < 0o77777777777 ? size : 0, 124, 12);
  octal(Math.max(0, Math.floor(seconds)), 136, 12);
  header.write('        ', 148, 'latin1');
  header.write(type, 156, 'latin1');
  header.write('ustar\0' + '00', 257, 'latin1');
  header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0')}\0 `, 148, 'latin1');
  return header;
}

function paxLine(key: string, value: string): string {
  const rest = ` ${key}=${value}\n`;
  let length = Buffer.byteLength(rest) + 1;
  while (Buffer.byteLength(`${length}${rest}`) !== length) length = Buffer.byteLength(`${length}${rest}`);
  return `${length}${rest}`;
}

/** What goes before a file's content. */
export function fileHeader(name: string, size: number, mtimeMs: number, runnable = false): Buffer {
  const pax = Buffer.from(paxLine('path', name) + paxLine('size', String(size)) + paxLine('mtime', String(mtimeMs / 1000)), 'utf8');
  return Buffer.concat([block('pax', pax.length, 'x', 0o644, mtimeMs / 1000), pax, Buffer.alloc(padding(pax.length)), block('file', size, '0', runnable ? 0o755 : 0o644, mtimeMs / 1000)]);
}

/** What goes after it. */
export const fileEnd = (size: number): Buffer => Buffer.alloc(padding(size));
export const archiveEnd = (): Buffer => Buffer.alloc(BLOCK * 2);

export interface TarFile { name: string; size: number; mtimeMs: number; runnable: boolean; /** Read to the end before the next file is asked for. */ content: AsyncGenerator<Buffer> }

const MAX_PAX = 64 * 1024;

/** The files in an archive, in order. Throws when it is cut off or holds anything but files. */
export async function* tarFiles(source: Readable): AsyncGenerator<TarFile> {
  const chunks = source[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  let rest: Buffer = Buffer.alloc(0);
  const more = async () => {
    const next = await chunks.next();
    if (next.done) throw new Error('The file is not complete.');
    rest = next.value;
  };
  async function* take(size: number): AsyncGenerator<Buffer> {
    let left = size;
    while (left > 0) {
      if (!rest.length) await more();
      const part = rest.subarray(0, left);
      rest = rest.subarray(part.length);
      left -= part.length;
      if (part.length) yield part;
    }
  }
  const read = async (size: number) => {
    const parts: Buffer[] = [];
    for await (const part of take(size)) parts.push(part);
    return Buffer.concat(parts);
  };
  const number = (header: Buffer, at: number, length: number) => parseInt(header.toString('latin1', at, at + length).replace(/[\0 ]/g, '') || '0', 8);

  let pax = new Map<string, string>();
  for (;;) {
    const header = await read(BLOCK);
    if (header.every((byte) => byte === 0)) break;
    const sum = header.reduce((total, byte, at) => total + (at >= 148 && at < 156 ? 32 : byte), 0);
    if (header.toString('latin1', 257, 262) !== 'ustar' || sum !== number(header, 148, 8)) throw new Error('The file is damaged.');
    const type = header.toString('latin1', 156, 157);
    const size = Number(pax.get('size') ?? number(header, 124, 12));
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('The file is damaged.');
    if (type === 'x') {
      if (size > MAX_PAX) throw new Error('The file is damaged.');
      const text = await read(size);
      await read(padding(size));
      pax = new Map();
      for (let at = 0; at < text.length;) {
        const space = text.indexOf(32, at);
        const length = Number(text.toString('latin1', at, space));
        if (space < 0 || !(length > 0)) throw new Error('The file is damaged.');
        const line = text.toString('utf8', space + 1, at + length - 1);
        pax.set(line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1));
        at += length;
      }
      continue;
    }
    if (type !== '0') throw new Error('The file holds something other than files.');
    const name = pax.get('path') ?? header.toString('utf8', 0, 100).replace(/\0.*$/, '');
    const mtimeMs = Number(pax.get('mtime') ?? number(header, 136, 12)) * 1000;
    pax = new Map();
    const content = take(size);
    yield { name, size, mtimeMs, runnable: (number(header, 100, 8) & 0o100) !== 0, content };
    for await (const _ of content) { /* whatever was not read */ }
    await read(padding(size));
  }
  // To the end, so that a checksum behind the archive is looked at.
  while (!(await chunks.next()).done) { /* nothing follows */ }
}
