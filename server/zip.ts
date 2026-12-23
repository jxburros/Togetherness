import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

export interface ZipEntry {
  /** Forward-slash relative path. */
  name: string;
  data: string | Buffer;
}

const UTF8_NAMES = 0x0800;
const DEFLATE = 8;

/** A plain zip archive in memory. Enough for an export or a release package; no zip64, so entries and the total stay under 4 GB. */
export function zip(entries: ZipEntry[], at = new Date()): Buffer {
  const time = (at.getHours() << 11) | (at.getMinutes() << 5) | (at.getSeconds() >> 1);
  const date = ((at.getFullYear() - 1980) << 9) | ((at.getMonth() + 1) << 5) | at.getDate();
  const body: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8');
    const data = typeof entry.data === 'string' ? Buffer.from(entry.data, 'utf8') : entry.data;
    const packed = zlib.deflateRawSync(data);
    // Everything from "version needed" to "extra length" is the same in both headers.
    const common = Buffer.alloc(26);
    common.writeUInt16LE(20, 0);
    common.writeUInt16LE(UTF8_NAMES, 2);
    common.writeUInt16LE(DEFLATE, 4);
    common.writeUInt16LE(time, 6);
    common.writeUInt16LE(date, 8);
    common.writeUInt32LE(zlib.crc32(data), 10);
    common.writeUInt32LE(packed.length, 14);
    common.writeUInt32LE(data.length, 18);
    common.writeUInt16LE(name.length, 22);

    const local = Buffer.concat([Buffer.from('PK\x03\x04', 'latin1'), common, name, packed]);
    const tail = Buffer.alloc(14);
    tail.writeUInt32LE(offset, 10);
    directory.push(Buffer.concat([Buffer.from('PK\x01\x02\x14\x00', 'latin1'), common, tail, name]));
    body.push(local);
    offset += local.length;
  }
  const index = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.write('PK\x05\x06', 0, 'latin1');
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...body, index, end]);
}

const SYMLINK = 0o120000;
const FILE_TYPE = 0o170000;

/**
 * The files under `prefix`, without the prefix. Reads the central directory,
 * checks every checksum, and refuses links and any name that could land
 * outside the folder it is unpacked in.
 */
export function* zipFiles(archive: Buffer, prefix = ''): Generator<{ name: string; data: Buffer }> {
  const end = archive.lastIndexOf(Buffer.from('PK\x05\x06', 'latin1'));
  if (end < 0) throw new Error('Not a zip archive.');
  let at = archive.readUInt32LE(end + 16);
  for (let i = archive.readUInt16LE(end + 10); i > 0; i -= 1) {
    if (archive.readUInt32LE(at) !== 0x02014b50) throw new Error('The archive is damaged.');
    const method = archive.readUInt16LE(at + 10);
    const crc = archive.readUInt32LE(at + 16);
    const packed = archive.readUInt32LE(at + 20);
    const size = archive.readUInt32LE(at + 24);
    const nameLength = archive.readUInt16LE(at + 28);
    const mode = archive.readUInt32LE(at + 38) >>> 16;
    const local = archive.readUInt32LE(at + 42);
    const name = archive.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + archive.readUInt16LE(at + 30) + archive.readUInt16LE(at + 32);
    if (!name.startsWith(prefix) || name.endsWith('/')) continue;
    if (!safeName(name.slice(prefix.length)) || (mode & FILE_TYPE) === SYMLINK) throw new Error(`The archive has an unsafe entry: ${name}`);
    const start = local + 30 + archive.readUInt16LE(local + 26) + archive.readUInt16LE(local + 28);
    const raw = archive.subarray(start, start + packed);
    const data = method === 0 ? raw : method === DEFLATE ? zlib.inflateRawSync(raw, { maxOutputLength: Math.max(1, size) }) : null;
    if (!data || data.length !== size || zlib.crc32(data) !== crc) throw new Error(`The archive is damaged at ${name}.`);
    yield { name: name.slice(prefix.length), data };
  }
}

/** A relative path that stays inside the folder it is joined to, on every platform. */
export function safeName(name: string): boolean {
  return name.split('/').every((part) => part && part !== '.' && part !== '..' && !/[\\:\0]/.test(part));
}

/** Unpack the entries under `prefix` into `target`, without the prefix. */
export function unzipTo(archive: Buffer, target: string, prefix = ''): void {
  let found = 0;
  for (const { name, data } of zipFiles(archive, prefix)) {
    const file = path.join(target, ...name.split('/'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, data);
    found += 1;
  }
  if (!found) throw new Error('The archive does not have the expected contents.');
}
