import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { EventHub } from './events.js';
import { keepableType } from './media.js';
import { InputError } from './providers.js';

const MiB = 1024 * 1024;
const LIMIT = 512 * MiB;
type Render = { id: string; run: string; agent: string; name: string; bytes: number; received: number; ready: boolean };
export interface ExportTarget {
  run: string;
  agent: string;
  allowed: (name: string) => boolean;
}

/** Explicitly requested media only. Never placed among agent files or included in model input. */
export class RenderStore {
  private readonly dir: string;
  private readonly entries = new Map<string, Render>();
  constructor(dataDir: string, private hub: EventHub) {
    this.dir = path.join(dataDir, 'render-exports');
    fs.mkdirSync(this.dir, {recursive:true, mode:0o700});
    if (!fs.lstatSync(this.dir).isDirectory()) throw Error('Invalid render directory.');
    for (const name of fs.readdirSync(this.dir)) {
      if (!/^[a-f0-9-]{36}\.json$/.test(name)) continue;
      try {
        const file = path.join(this.dir, name);
        const stat = fs.lstatSync(file);
        if (!stat.isFile() || stat.size > 16384 || stat.nlink !== 1) continue;
        const row: Render = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (row.id + '.json' === name && this.present(row)) this.entries.set(row.id, row);
      } catch { /* A partial manifest never authorizes a download. */ }
    }
    for (const name of fs.readdirSync(this.dir)) {
      if (/^[a-f0-9-]{36}\.bin$/.test(name) && !this.entries.has(name.slice(0,-4))) {
        try { fs.unlinkSync(path.join(this.dir,name)); } catch { /* still open */ }
      }
    }
  }

  private present(row: Render) {
    const st = fs.lstatSync(path.join(this.dir, row.id + '.bin'), {throwIfNoEntry:false});
    return row.ready && st?.isFile() && st.size === row.bytes && st.nlink === 1;
  }

  list(run: string) {
    return [...this.entries.values()].filter(r => r.run === run);
  }

  download(run: string, id: string) {
    const row = this.entries.get(id);
    if (!row || row.run !== run || !this.present(row)) throw new InputError('This render is unavailable.');
    return {file:path.join(this.dir, id+'.bin'), name:path.posix.basename(row.name)};
  }

  remove(run: string, id: string) {
    const {file} = this.download(run,id);
    fs.unlinkSync(file);
    this.entries.delete(id);
    fs.rmSync(path.join(this.dir,id+'.json'),{force:true});
    this.hub.emit('run:'+run);
  }

  async receive(target: ExportTarget, name: string, bytes: number, signal: AbortSignal,
    read: (offset: number, length: number) => Promise<Buffer | null>) {
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > LIMIT) throw Error('The render limit is 512 MiB.');
    if (!target.allowed(name) || name.split('/').some(s => !s || s.startsWith('.') || /[\\:\x00-\x1f]/.test(s))) throw Error('That output path is unavailable.');
    const used = (rows: Render[]) => rows.reduce((n,r) => n + r.bytes, 0);
    if (used(this.list(target.run)) + bytes > 2 * 1024 * MiB || used([...this.entries.values()]) + bytes > 4 * 1024 * MiB)
      throw Error('Render storage is full. Remove saved downloads in Files.');
    const id = randomUUID();
    const row = { id, run:target.run, agent:target.agent, name, bytes, received:0, ready:false };
    const file = path.join(this.dir, id+'.bin');
    const fd = fs.openSync(file, 'wx', 0o600);
    this.entries.set(id,row);
    try {
      while (row.received < bytes) {
        signal.throwIfAborted();
        const length = Math.min(2 * MiB, bytes - row.received);
        const part = await read(row.received, length);
        signal.throwIfAborted();
        if (part?.length !== length) throw Error('Incomplete render transfer.');
        if (!row.received && !keepableType(name,part)) throw Error('Only supported media and PDFs with matching extensions can be exported.');
        if (fs.writeSync(fd,part) !== length) throw Error('Incomplete write.');
        row.received += length;
        this.hub.emit('run:'+row.run);
      }
      fs.writeFileSync(path.join(this.dir,id+'.json'),JSON.stringify({...row,ready:true}),{flag:'wx',mode:0o600});
      row.ready = true;
    } finally {
      fs.closeSync(fd);
      if (!row.ready) {
        this.entries.delete(id);
        fs.rmSync(file,{force:true});
      }
      this.hub.emit('run:'+row.run);
    }
  }
}
