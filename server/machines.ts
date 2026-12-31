import { RenderStore, type ExportTarget } from './render-store.js';
import { prepareWheels } from './wheels.js';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import tls from 'node:tls';
import { pathToFileURL } from 'node:url';
import { newId, parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { findAppFile } from './paths.js';
import { InputError } from './providers.js';
import { resolveInside } from './workspace.js';

/**
 * Computers set apart for running what agents write: a virtual machine, or a PC
 * on the same network or at the end of a cable. Each runs the small program in
 * runner/togetherness-runner.mjs.
 *
 * This side starts every connection, and only to an address nearby. The machine
 * is sent copies of files and a command, and never an API key, the database or
 * an address of this computer. What comes back is taken as coming from a
 * stranger: sizes are limited, names are checked, and files reach the working
 * folder only through the checks any agent's edit passes.
 */

interface Message { header: Record<string, any>; body: Buffer | null }
export interface CatalogEntry {id:string; revision:number; name:string; kind:string; location:'Host'|'Workspace'; program:string; setup:string; platforms:string[]}
export interface Selection {showSpace?:string; id:string; revision:number; file:string; timezone:string; action:string; input:Record<string,unknown>}
interface RunnerModule {
  catalog: CatalogEntry[];
  DEFAULT_PORT: number; VERSION: string;
  readCode(text: unknown): string | null;
  clientOptions(code: string): tls.ConnectionOptions;
  send(socket: tls.TLSSocket, header: Record<string, unknown>, body?: Buffer | null): Promise<void>;
  receive(socket: tls.TLSSocket, limits?: { maxHeader?: number; maxBody?: number }): AsyncGenerator<Message>;
  hashOf(data: Buffer): string;
  isNear(address: string): boolean;
}

export const RUNNER_FILE = 'runner/togetherness-runner.mjs';
let loaded: Promise<RunnerModule> | null = null;
const runner = () => (loaded ??= import(pathToFileURL(findAppFile(RUNNER_FILE)).href) as Promise<RunnerModule>);

const CONNECT_MS = 8000;
const ANSWER_MS = 30_000;
const MAX_FILE_BACK = 25 * 1024 * 1024;
const MAX_FILES_BACK = 200;
/** What is kept of a long output: how it began, and more of how it ended. */
const HEAD_CHARS = 6000;
const TAIL_CHARS = 18_000;
export const DEFAULT_SECONDS = 120;
export const MAX_SECONDS = 900;

export type MachineKind = 'vm' | 'computer';
/** What a machine said about itself when it was last asked. */
export interface MachineInfo {
  version: string; platform: string; release: string; arch: string; hostname: string; cpus: number; memory: number; disk: { free: number; size: number } | null;
  tools: Record<string, string>;
  /** Commands are kept from the network and from other programs by the system itself. */
  shutIn: boolean;
  /** The runner was started as root. */
  admin: boolean;
  /** A command could reach the internet. */
  internet: boolean;
}
interface MachineRow { id: string; name: string; kind: string; address: string; port: number; code: string; info: string | null; problem: string | null; checked_at: number | null; created_at: number }

export class MachineError extends Error {}

export interface CommandResult {
  /** Null when it was stopped. */
  code: number | null;
  timedOut: boolean;
  output: string;
  ms: number;
  /** Files of the folder the command changed, now in the copy on this side. */
  changed: string[];
  /** Files that were asked for by name, likewise. */
  kept: string[];
  /** Files it made that were left there. */
  made: Array<{ path: string; bytes: number }>;
  moreMade: number;
  /** Files of the folder that the command deleted from its copy. */
  gone: string[];
  notes: string[];
}

const text = (value: unknown, most: number) => (typeof value === 'string' ? value.replace(/[\0-\x08\x0b-\x1f]/g, ' ').slice(0, most) : '');
const amount = (value: unknown) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0);

/** Only what is expected, in sizes that are expected. */
function readInfo(from: Record<string, any>): MachineInfo {
  const tools = typeof from.tools === 'object' && from.tools ? Object.entries(from.tools as Record<string, unknown>).slice(0, 30) : [];
  return {
    version: text(from.version, 20), platform: text(from.platform, 20), release: text(from.release, 60), arch: text(from.arch, 20), hostname: text(from.hostname, 80), cpus: amount(from.cpus), memory: amount(from.memory),
    disk: from.disk ? { free: amount(from.disk.free), size: amount(from.disk.size) } : null,
    tools: Object.fromEntries(tools.filter(([name]) => /^[a-z0-9+]{1,20}$/i.test(name)).map(([name, version]) => [name, text(version, 80)])),
    shutIn: from.shutIn === true, admin: from.admin === true, internet: from.internet === true,
  };
}

/** A conversation with a machine: ask, and hear the answer. */
class Line {
  private constructor(private socket: tls.TLSSocket, private incoming: AsyncGenerator<Message>, private module: RunnerModule) {}

  static async open(row: Pick<MachineRow, 'name' | 'address' | 'port' | 'code'>, signal?: AbortSignal): Promise<Line> {
    const module = await runner();
    if (!row.code) throw new MachineError(`${row.name} has no pairing code here. Enter it in Settings, under Workspaces.`);
    let host = row.address;
    if (!net.isIP(host)) {
      try { host = (await dns.lookup(host)).address; } catch { throw new MachineError(`No computer called ${row.address} was found on this network.`); }
    }
    if (!module.isNear(host)) throw new MachineError(`${row.address} is not on this network. Only a virtual machine, a computer on a cable or one at home can be used.`);
    const socket = tls.connect({ host, port: row.port, ...module.clientOptions(row.code) });
    socket.setNoDelay(true);
    await new Promise<void>((resolve, reject) => {
      const fail = (error: MachineError) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); socket.destroy(); reject(error); };
      const timer = setTimeout(() => fail(new MachineError(`${row.name} does not answer at ${row.address}. Check that it is on, that the runner is started there, and that its firewall lets this computer in.`)), CONNECT_MS);
      const stop = () => fail(new MachineError('Stopped.'));
      signal?.addEventListener('abort', stop, { once: true });
      socket.once('secureConnect', () => { clearTimeout(timer); signal?.removeEventListener('abort', stop); resolve(); });
      socket.once('error', (error: NodeJS.ErrnoException) => fail(new MachineError(/^ERR_SSL|EPROTO/.test(error.code ?? '') ? `${row.name} did not accept the pairing code.` : error.code === 'ECONNREFUSED' ? `${row.address} is there, but no runner is listening on port ${row.port}. Start it on ${row.name}.` : `${row.name} could not be reached at ${row.address} (${error.code ?? error.message}).`)));
    });
    socket.on('error', () => undefined);
    signal?.addEventListener('abort', () => socket.destroy(), { once: true });
    return new Line(socket, module.receive(socket, { maxHeader: 4 * 1024 * 1024, maxBody: MAX_FILE_BACK }), module);
  }

  async ask(header: Record<string, unknown>, body: Buffer | null = null, ms = ANSWER_MS, onOutput?: (data: Buffer) => void): Promise<Message> {
    const timer = setTimeout(() => this.socket.destroy(), ms);
    try {
      await this.module.send(this.socket, header, body);
      for (;;) {
        const { value, done } = await this.incoming.next();
        if (done) throw new MachineError('The machine ended the connection.');
        if (value.header.out === true) { onOutput?.(value.body ?? Buffer.alloc(0)); continue; }
        if (value.header.ok !== true) throw new MachineError(text(value.header.error, 500) || 'The machine could not do that.');
        return value;
      }
    } catch (error) {
      if (error instanceof MachineError) throw error;
      throw new MachineError(`The connection to the machine was lost (${error instanceof Error ? error.message.slice(0, 200) : 'unknown'}).`);
    } finally { clearTimeout(timer); }
  }

  close(): void { this.socket.destroy(); }
}

/** The beginning and the end of what a command printed. */
class Output {
  private head = '';
  private tail = '';
  private cut = 0;
  private decoder = new TextDecoder();
  add(data: Buffer): void {
    let said = this.decoder.decode(data, { stream: true });
    if (this.head.length < HEAD_CHARS) { const part = said.slice(0, HEAD_CHARS - this.head.length); this.head += part; said = said.slice(part.length); }
    this.tail += said;
    if (this.tail.length > TAIL_CHARS * 2) this.trim();
  }
  private trim(): void {
    const over = this.tail.length - TAIL_CHARS;
    if (over > 0) { this.cut += over; this.tail = this.tail.slice(over); }
  }
  /** Colours and the like mean nothing to an agent. */
  text(): string {
    this.trim();
    return `${this.head}${this.cut ? `\n[... ${this.cut.toLocaleString('en-US')} characters left out ...]\n` : ''}${this.tail}`.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '').replace(/\r\n/g, '\n');
  }
}

/** Whether a path matches one that was asked for: the path itself, a folder, or with * for part of a name. */
function wanted(name: string, patterns: string[]): boolean {
  return patterns.some((pattern) => {
    const plain = pattern.replace(/^\.\//, '').replace(/\/+$/, '');
    if (!plain.includes('*')) return name === plain || name.startsWith(`${plain}/`);
    return new RegExp(`^${plain.split('**').map((part) => part.split('*').map((piece) => piece.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('[^/]*')).join('.*')}$`).test(name);
  });
}

export class Machines {
  readonly renders: RenderStore;

  constructor(private db: Db, private hub: EventHub, private inUse: (id: string) => boolean, dataDir: string) {
    this.renders = new RenderStore(dataDir,hub);
  }

  private rows(): MachineRow[] { return this.db.all<MachineRow>('SELECT * FROM machines ORDER BY created_at, rowid'); }
  private row(id: string): MachineRow {
    const row = this.db.get<MachineRow>('SELECT * FROM machines WHERE id = ?', id);
    if (!row) throw new InputError('That machine is not on your list any more.');
    return row;
  }

  private view(row: MachineRow) {
    return { id: row.id, name: row.name, kind: row.kind === 'vm' ? 'vm' as const : 'computer' as const, address: row.address, port: row.port, paired: row.code !== '', info: parseJson<MachineInfo | null>(row.info, null), problem: row.problem, checkedAt: row.checked_at };
  }

  /** For the user. The pairing code is never part of it. */
  list() { return this.rows().map((row) => this.view(row)); }
  get(id: string) { const row = this.db.get<MachineRow>('SELECT * FROM machines WHERE id = ?', id); return row ? this.view(row) : null; }

  private async read(input: Record<string, unknown>, existing?: MachineRow) {
    const module = await runner();
    const name = String(input.name ?? existing?.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name || name.length > 40) throw new InputError('Give the machine a name of up to 40 characters.');
    if (this.rows().some((row) => row.id !== existing?.id && row.name.toLowerCase() === name.toLowerCase())) throw new InputError(`There is already a machine called ${name}.`);
    const given = String(input.address ?? existing?.address ?? '').trim();
    const split = /^\[?([^\]]+?)\]?:(\d+)$/.exec(net.isIPv6(given) ? '' : given);
    const address = split ? split[1]! : given;
    if (!address || address.length > 200 || (!net.isIP(address) && !/^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?$/.test(address))) throw new InputError('Enter the address the runner shows, such as 192.168.56.10.');
    const port = Number(split?.[2] ?? (input.port || existing?.port || module.DEFAULT_PORT));
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InputError('A port is a number from 1 to 65535.');
    const typed = input.code === undefined || input.code === '' ? existing?.code ?? '' : module.readCode(input.code);
    if (!typed) throw new InputError('Enter the pairing code the runner shows: 25 letters and digits.');
    return { name, kind: (input.kind ?? existing?.kind) === 'vm' ? 'vm' : 'computer', address, port, code: typed };
  }

  /** Added once it answered, so that a mistake in the address or the code shows at once. */
  async add(input: Record<string, unknown>): Promise<{ id: string }> {
    const fields = await this.read(input);
    const info = await this.hello(fields);
    const id = newId('machine');
    this.db.run('INSERT INTO machines (id, name, kind, address, port, code, info, checked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, fields.name, fields.kind, fields.address, fields.port, fields.code, JSON.stringify(info), Date.now(), Date.now());
    this.hub.emit('folders');
    return { id };
  }

  async change(id: string, input: Record<string, unknown>): Promise<void> {
    const fields = await this.read(input, this.row(id));
    const info = await this.hello(fields);
    this.db.run('UPDATE machines SET name = ?, kind = ?, address = ?, port = ?, code = ?, info = ?, problem = NULL, checked_at = ? WHERE id = ?', fields.name, fields.kind, fields.address, fields.port, fields.code, JSON.stringify(info), Date.now(), id);
    this.hub.emit('folders');
  }

  private async hello(row: Pick<MachineRow, 'name' | 'address' | 'port' | 'code'>): Promise<MachineInfo> {
    try {
      const line = await Line.open(row);
      try { return readInfo((await line.ask({ do: 'hello' })).header); } finally { line.close(); }
    } catch (error) {
      if (error instanceof MachineError) throw new InputError(error.message);
      throw error;
    }
  }

  async check(id: string): Promise<void> {
    const row = this.row(id);
    try {
      const info = await this.hello(row);
      this.db.run('UPDATE machines SET info = ?, problem = NULL, checked_at = ? WHERE id = ?', JSON.stringify(info), Date.now(), id);
    } catch (error) {
      if (!(error instanceof InputError)) throw error;
      this.db.run('UPDATE machines SET problem = ?, checked_at = ? WHERE id = ?', error.message, Date.now(), id);
    }
    this.hub.emit('folders');
  }

  remove(id: string): void {
    const row = this.row(id);
    if (this.inUse(id)) throw new InputError(`A run is using ${row.name}. Wait until it has ended.`);
    this.db.tx(() => {
      this.db.run('UPDATE workspaces SET machine_id = NULL WHERE machine_id = ?', id);
      this.db.run('DELETE FROM machines WHERE id = ?', id);
    });
    this.hub.emit('folders');
  }

  /** Delete every copy and everything commands left there, for a clean start. */
  async wipe(id: string): Promise<void> {
    const row = this.row(id);
    if (this.inUse(id)) throw new InputError(`A run is using ${row.name}. Wait until it has ended.`);
    await this.once(row, { do: 'wipe', space: null });
  }

  private async once(row: MachineRow, header: Record<string, unknown>): Promise<Message> {
    try {
      const line = await Line.open(row);
      try { return await line.ask(header); } finally { line.close(); }
    } catch (error) {
      if (error instanceof MachineError) throw new InputError(error.message);
      throw error;
    }
  }

  /** Take one agent's copy away after its run. If the machine is off, it stays there until the machine is emptied. */
  async installWheels(id:string,ids:string[]) {
    const row=this.row(id);
    const info=await this.once(row,{do:'python_tags'});
    if(!Array.isArray(info.header.tags)) throw new InputError('Update the runner and install Python with pip first.');
    const files=await prepareWheels(ids,info.header.tags);
    await this.sendPack(id,files,()=>{});
    const line=await Line.open(row);
    try {
      await line.ask({do:'python_install',files:files.map(f=>[f.path,f.hash])},null,180000);
    } finally {line.close();}
  }

  async fixed(machineId:string, key:string, file:string, input:Record<string,unknown>, signal:AbortSignal) {
    const line = await Line.open(this.row(machineId),signal);
    try {
      const {header} = await line.ask({ do:'fixed', key, file, input });
      return header.result;
    } finally { line.close(); }
  }

  async catalog() { return (await runner()).catalog; }

  async inspect(id:string,key:string) {
    const row=this.row(id);
    const line=await Line.open(row);
    try {return (await line.ask({do:'inspect',key,timezone:Intl.DateTimeFormat().resolvedOptions().timeZone},null,75000)).header.entry;}
    finally {line.close();}
  }

  async clear(id: string, space: string): Promise<void> {
    const row = this.db.get<MachineRow>('SELECT * FROM machines WHERE id = ?', id);
    if (row) await this.once(row, { do: 'wipe', space }).catch(() => undefined);
  }

  /** Send files that commands should find, such as library packs. */
  async sendPack(id: string, files: Array<{ path: string; bytes: number; read: () => Buffer }>, onStep: (done: number, total: number) => void): Promise<number> {
    const row = this.row(id);
    try {
      const line = await Line.open(row);
      try {
        const known = new Map(files.map((file) => [file.path, file]));
        const {hashOf}=await runner();
        const digest=new Map(files.map(file=>[file.path,hashOf(file.read())]));
        const missing = ((await line.ask({ do: 'packs', files: files.map((file) => [file.path, file.bytes, digest.get(file.path)]) })).header.missing as unknown[]).map(String).filter((name) => known.has(name));
        for (const [index, name] of missing.entries()) {
          await line.ask({ do: 'pack', path: name, hash:digest.get(name) }, known.get(name)!.read());
          onStep(index + 1, missing.length);
        }
        return missing.length;
      } finally { line.close(); }
    } catch (error) {
      if (error instanceof MachineError) throw new InputError(error.message);
      throw error;
    }
  }

  /**
   * Run a command in a copy of what is in `root`. Files it changed, and those
   * named in `keep`, are put back into `root`, which is itself a copy: the
   * caller decides what of it reaches the working folder.
   */
  async run(id: string, space: string, root: string, files: string[], request: { command: string; seconds: number; keep: string[]; selection?:Selection }, signal: AbortSignal, exportTarget?: ExportTarget): Promise<CommandResult> {
    const row = this.db.get<MachineRow>('SELECT * FROM machines WHERE id = ?', id);
    if (!row) throw new MachineError('The machine was taken off the list.');
    const { hashOf } = await runner();
    const line = await Line.open(row, signal);
    try {
      const at = (name: string) => resolveInside(root, name).abs;
      const manifest = files.map((name) => [name, hashOf(fs.readFileSync(at(name)))] as const);
      const known = new Set(files);
      const missing = ((await line.ask({ do: 'need', space, files: manifest })).header.missing as unknown[]).map(String);
      for (const name of missing) if (known.has(name)) await line.ask({ do: 'put', space, path: name }, fs.readFileSync(at(name)));
      const output = new Output();
      const { header } = await line.ask({ do: request.selection ? 'catalog_exec' : 'exec', selection:request.selection, space, command: request.command, seconds: request.seconds, maxOutput: 2_000_000 }, null, (request.seconds + 60) * 1000, (data) => output.add(data));
      const listed = (value: unknown) => (Array.isArray(value) ? value : []).filter((one): one is { path: string; bytes: number } => typeof one?.path === 'string' && one.path.length < 1000 && typeof one.bytes === 'number');
      const made = listed(header.made);
      const notes: string[] = [];
      const back: { changed: string[]; kept: string[] } = { changed: [], kept: [] };
      const bring = [...listed(header.changed).filter((one) => known.has(one.path) && (!request.selection || wanted(one.path,request.keep))).map((one) => ({ ...one, into: 'changed' as const })), ...made.filter((one) => wanted(one.path, request.keep)).map((one) => ({ ...one, into: 'kept' as const }))];
      if(request.selection) for(let i=bring.length-1;i>=0;i--) {
        if(/\.(?:db|sqlite3?)(?:-wal|-shm|-journal)?$/i.test(bring[i]!.path)) {
          notes.push('Database copies stay on the machine. Export a document or JSON instead.');
          bring.splice(i,1);
        }
      }
      if (bring.length > MAX_FILES_BACK) notes.push(`Only ${MAX_FILES_BACK} files are brought back after one command; ${bring.length - MAX_FILES_BACK} were left on the machine.`);
      const exported = new Set<string>();
      for (const one of bring.slice(0, MAX_FILES_BACK)) {
        if (one.bytes > MAX_FILE_BACK && exportTarget && one.into === 'kept' && request.keep.includes(one.path) && !known.has(one.path)) {
          if (exported.has(one.path)) continue;
          try {
            if (resolveInside(root,one.path).rel !== one.path) throw Error('Invalid render name.');
            let stamp: string | undefined;
            await this.renders.receive(exportTarget,one.path,one.bytes,signal,async (offset,length) => {
              const part = await line.ask({do:'render_part', space, path:one.path, fileBytes:one.bytes, offset,length,stamp});
              if (typeof part.header.stamp !== 'string' || !part.header.stamp || (offset && stamp !== part.header.stamp)) throw Error('Render changed during export.');
              stamp = part.header.stamp;
              return part.body;
            });
            exported.add(one.path);
            notes.push(one.path+' is a separate download under Files. It is outside the working folder.');
          } catch (error) {
            if (signal.aborted) throw error;
            notes.push('Could not export '+text(one.path,200)+'. '+(error instanceof Error ? error.message : 'Transfer interrupted.'));
          }
          continue;
        }
        if (one.bytes > MAX_FILE_BACK) { notes.push(`${one.path} is larger than ${MAX_FILE_BACK / 1024 / 1024} MB and was left on the machine.`); continue; }
        let target: string;
        try { target = at(one.path); } catch { notes.push(`${text(one.path, 200)} was left on the machine: a file of that name cannot be in the working folder.`); continue; }
        const { body } = await line.ask({ do: 'get', space, path: one.path });
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, body ?? Buffer.alloc(0));
        back[one.into].push(one.path);
      }
      const missed = request.keep.filter((pattern) => !exported.has(pattern) && !back.kept.some((name) => wanted(name, [pattern])) && !back.changed.some((name) => wanted(name, [pattern])));
      if (missed.length) notes.push(`Nothing new was found for: ${missed.map((one) => text(one, 100)).join(', ')}. Folders that builds and package managers make, such as target and node_modules, are not looked into.`);
      return {
        code: typeof header.code === 'number' ? header.code : null, timedOut: header.timedOut === true, output: output.text(), ms: amount(header.ms), ...back,
        made: made.filter((one) => !exported.has(one.path) && !back.kept.includes(one.path)), moreMade: amount(header.more), gone: (Array.isArray(header.gone) ? header.gone : []).map(String).filter((name) => known.has(name)), notes,
      };
    } finally { line.close(); }
  }
}

/** What agents are told a machine has, in a line. */
export function machineWords(info: MachineInfo | null): string {
  if (!info) return '';
  const system = { linux: 'Linux', win32: 'Windows', darwin: 'macOS' }[info.platform] ?? info.platform;
  const names: Record<string, string> = { node: 'Node.js', npm: 'npm', python3: 'Python', go: 'Go', cargo: 'Cargo', rustc: 'Rust', git: 'Git', gcc: 'GCC', make: 'Make', java: 'Java', dotnet: '.NET' };
  const tools = Object.entries(info.tools).filter(([name]) => names[name]).map(([name, version]) => { const number = /\d+(?:\.\d+)+/.exec(version)?.[0]; return `${names[name]}${number ? ` ${number}` : ''}`; });
  return `It runs ${system} (${info.arch}).${tools.length ? ` Installed: ${tools.join(', ')}.` : ''}`;
}
