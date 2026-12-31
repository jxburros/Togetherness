import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Installation } from './catalog.js';
import type { ToolSchema } from '@jxburros/ai-nugget';
import { newId, parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { InputError } from './providers.js';
import { BUILT_IN_NAMES } from './runner/tools.js';
import { blocksNetwork, findProgram, ToolError, ToolProcess, type Served, type ServedTool, type ToolProgram } from './tool-process.js';

/**
 * The user's own programs that agents can be given, such as Vixl. The list is
 * kept in Settings; a run gets those chosen for it on New run. See
 * tool-process.ts for how one is started and tool-copy.ts for what it can
 * change.
 */

const MAX_NAME_CHARS = 40;
const MAX_ARGS = 40;
const MAX_TOOLS = 60;
const MAX_DESCRIPTION_CHARS = 3000;
const MAX_INSTRUCTION_CHARS = 4000;
/** Kinds of file that would run when somebody opens them. */
const RUNS = /^\.(exe|com|bat|cmd|ps1|psm1|vbs|vbe|js|jse|wsf|wsh|msi|msix|scr|pif|cpl|dll|sys|lnk|url|reg|hta|jar|sh|bash|command|app|desktop|so|dylib|appimage|deb|rpm)$/;

interface OutsideRow { catalog: string | null; id: string; name: string; command: string; args: string; endings: string; off: string; served: string; checked_at: number; created_at: number }

/** One program as a run uses it. */
export interface Kit {
  fixed?: (input: Record<string,unknown>, signal: AbortSignal) => Promise<unknown>;
  catalog?: Installation;
  id: string;
  name: string;
  program: ToolProgram;
  /** Endings of files that are not text and that it may leave in the working folder. */
  endings: string[];
  instructions: string;
  /** As agents are offered them. */
  schemas: ToolSchema[];
  /** The program's own name for each. */
  names: Map<string, string>;
}

/** Which agents of a run have a program: all of them, or those with these ids. */
export const fixedTools: Record<string,ToolSchema> = {
  numpy: { name:'numpy', description:'Return count, minimum, maximum, mean and median of up to 4096 finite numbers.',
    parameters:{type:'object',properties:{values:{type:'array',items:{type:'number'}}},required:['values'],additionalProperties:false} },
  networkx: { name:'networkx', description:'Find an unweighted shortest path in an undirected graph. Each edge is a pair of node names.',
    parameters:{type:'object',properties:{edges:{type:'array',items:{type:'array',items:{type:'string'}}},source:{type:'string'},target:{type:'string'}},required:['edges','source','target'],additionalProperties:false} },
  pint: { name:'pint', description:'Convert a number between two named units such as meters and feet.',
    parameters:{type:'object',properties:{value:{type:'number'},from:{type:'string'},to:{type:'string'}},required:['value','from','to'],additionalProperties:false} },
};

export interface Grant { fixed?:boolean; id: string; name: string; agents: string[] | null }

// ---- what a program says about its tools, in a form every provider takes ----

/**
 * Providers differ in how much of JSON Schema they accept, so agents get a
 * simple version: no references, no unions, nothing unusual. The program checks
 * what it is sent against its own.
 */
export function simpleSchema(input: unknown): Record<string, unknown> {
  const root = (typeof input === 'object' && input !== null ? input : {}) as Record<string, any>;
  const simplify = (from: any, depth: number): Record<string, unknown> => {
    let node = from;
    for (let hops = 0; hops < 10; hops += 1) {
      if (typeof node?.$ref === 'string') {
        const found = node.$ref.startsWith('#/') ? node.$ref.slice(2).split('/').reduce((at: any, key: string) => at?.[key.replaceAll('~1', '/').replaceAll('~0', '~')], root) : null;
        const { $ref: _ref, ...rest } = node;
        node = { ...found, ...rest };
      } else if (Array.isArray(node?.allOf)) {
        const { allOf, ...rest } = node;
        node = Object.assign({}, ...allOf, rest);
      } else break;
    }
    if (typeof node !== 'object' || node === null) return { type: 'string' };
    const notes: string[] = typeof node.description === 'string' && node.description.trim() ? [node.description.trim().replace(/([^.!?:;…])$/, '$1.')] : [];
    const either = [node.anyOf, node.oneOf].find(Array.isArray) as any[] | undefined;
    const options: any[] | null = either ?? (Array.isArray(node.type) ? node.type.map((type: string) => ({ ...node, type })) : null);
    if (options) {
      const real = options.filter((option) => option?.type !== 'null');
      const first = simplify({ ...(real[0] ?? {}), description: undefined, default: undefined }, depth);
      const others = [...new Set(real.slice(1).map((option) => (Array.isArray(option?.enum) ? option.enum.join(', ') : option?.type === 'array' ? `a list${option.items?.type ? ` (${option.items.type})` : ''}` : option?.type ?? 'something else')))];
      if (others.length) notes.push(`Also taken: ${others.join('; ')}.`);
      if (node.default !== undefined && node.default !== null) notes.push(`Default: ${JSON.stringify(node.default)}.`);
      const inner = typeof first.description === 'string' ? [first.description] : [];
      return { ...first, ...(notes.length || inner.length ? { description: [...notes, ...inner].join(' ') } : {}) };
    }
    const choices = Array.isArray(node.enum) ? node.enum : node.const !== undefined ? [node.const] : null;
    const type = typeof node.type === 'string' && node.type !== 'null' ? node.type : node.properties ? 'object' : node.items ? 'array' : 'string';
    const simple: Record<string, unknown> = { type };
    if (choices) {
      // Not every provider takes a choice of anything but words.
      if (type === 'string' && choices.every((choice: unknown) => typeof choice === 'string' && choice !== '')) simple.enum = choices;
      else notes.push(`One of: ${choices.map((choice: unknown) => JSON.stringify(choice)).join(', ')}.`);
    }
    if (type === 'object' && depth < 8 && typeof node.properties === 'object' && node.properties) {
      simple.properties = Object.fromEntries(Object.entries(node.properties).map(([key, value]) => [key, simplify(value, depth + 1)]));
      const required = Array.isArray(node.required) ? node.required.filter((key: unknown) => typeof key === 'string' && Object.hasOwn(node.properties, key)) : [];
      if (required.length) simple.required = required;
    }
    if (type === 'array') simple.items = depth < 8 ? simplify(node.items ?? {}, depth + 1) : { type: 'string' };
    if (node.default !== undefined && node.default !== null) notes.push(`Default: ${JSON.stringify(node.default).slice(0, 200)}.`);
    if (notes.length) simple.description = notes.join(' ');
    return simple;
  };
  const simple = simplify(root, 0);
  return simple.type === 'object' ? { ...simple, properties: simple.properties ?? {} } : { type: 'object', properties: {} };
}

/** Vixl's vixl_apply stays that; another program's save becomes program_save, so that two can never be mistaken for each other or for the app's own. */
function offered(name: string, tool: string, taken: Set<string>): string {
  const plain = (text: string) => text.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '');
  const prefix = plain(name.toLowerCase()).slice(0, 20) || 'tool';
  const own = plain(tool) || 'use';
  const full = (own.toLowerCase().startsWith(`${prefix}_`) ? own : `${prefix}_${own}`).slice(0, 60);
  let free = full;
  for (let n = 2; taken.has(free); n += 1) free = `${full}_${n}`;
  taken.add(free);
  return free;
}

/**
 * The first argument that names a place outside the folder a program works in.
 * This stops an agent from pointing a program somewhere else; it cannot stop
 * the program itself.
 */
export function outsidePath(value: unknown, folder: string): string | null {
  if (Array.isArray(value)) {
    for (const entry of value) { const found = outsidePath(entry, folder); if (found) return found; }
    return null;
  }
  if (typeof value === 'object' && value !== null) return outsidePath(Object.values(value), folder);
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > 1000 || /[\n\r]/.test(text)) return null;
  const leaves = (target: string) => {
    const from = path.relative(folder, target);
    return from === '..' || from.startsWith(`..${path.sep}`) || path.isAbsolute(from);
  };
  if (/^file:/i.test(text) || /^\\\\/.test(text) || /^~[\\/]/.test(text)) return text;
  if (/^[A-Za-z]:[\\/]/.test(text)) return process.platform !== 'win32' || leaves(path.resolve(text)) ? text : null;
  const slashed = text.replaceAll('\\', '/');
  if (slashed.startsWith('/')) {
    // A lone "/x" is as likely a web address or a pointer into data. It counts once there is such a place.
    const inside = slashed === folder.replaceAll('\\', '/') || slashed.startsWith(`${folder.replaceAll('\\', '/')}/`);
    if (inside && !slashed.split('/').includes('..')) return null;
    const parent = path.posix.dirname(path.posix.normalize(slashed));
    return slashed !== '/' && (fs.existsSync(slashed) || (parent !== '/' && fs.existsSync(parent))) ? text : null;
  }
  return slashed.split('/').includes('..') && !/\s/.test(slashed) && leaves(path.resolve(folder, slashed)) ? text : null;
}

export class OutsideTools {
  /** Where programs get their copies of working folders. */
  private readonly dir: string;

  constructor(private db: Db, private hub: EventHub, dataDir: string, private inUse: (id: string) => boolean) {
    this.dir = path.join(dataDir, 'tool-copies');
    // Left from when the app was cut off.
    try { fs.rmSync(this.dir, { recursive: true, force: true }); } catch (error) { console.error('[tools] could not clean up', error); }
  }

  /** A new empty place for one program at work. `copy` is where it sees files. */
  place(): { dir: string; copy: string; clear: () => Promise<void> } {
    fs.mkdirSync(this.dir, { recursive: true });
    const dir = fs.realpathSync.native(fs.mkdtempSync(path.join(this.dir, 't-')));
    const copy = path.join(dir, 'files');
    fs.mkdirSync(copy);
    // On Windows files stay locked for a moment after a program has ended.
    return { dir, copy, clear: () => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch((error) => console.error('[tools] could not clean up', error)) };
  }

  private row(id: string): OutsideRow {
    const row = this.db.get<OutsideRow>('SELECT * FROM outside_tools WHERE id = ?', id);
    if (!row) throw new InputError('That tool is not on your list any more.');
    return row;
  }

  private rows(): OutsideRow[] {
    return this.db.all<OutsideRow>('SELECT * FROM outside_tools ORDER BY created_at, rowid');
  }

  state() {
    const vixl = findVixl();
    return {
      tools: this.rows().map((row) => {
        const served = parseJson<Served>(row.served, { version: '', instructions: '', tools: [] });
        const off = parseJson<string[]>(row.off, []);
        const kit = this.kitOf(row);
        return {
          id: row.id, name: row.name, command: row.command, args: parseJson<string[]>(row.args, []), endings: parseJson<string[]>(row.endings, []), version: served.version, checkedAt: row.checked_at,
          catalog: kit.catalog,
          missing: kit.catalog ? kit.catalog.status !== 'Ready' : !fs.existsSync(row.command),
          tools: served.tools.map((tool) => ({ name: tool.name, description: tool.description, on: !off.includes(tool.name) })),
          /** What its descriptions add to every call of an agent that has it, roughly. */
          tokens: Math.round((JSON.stringify(kit.schemas).length + kit.instructions.length) / 4),
        };
      }),
      /** Whether this computer can take the network away from a program. */
      blocksNetwork: blocksNetwork(),
      vixl: vixl && !this.rows().some((row) => row.command === vixl) ? { name: 'Vixl', command: vixl, args: ['mcp', '--workspace', '{folder}', '--offline'], endings: ['.vixl'] } : null,
    };
  }

  private kitOf(row: OutsideRow): Kit {
    const served = parseJson<Served>(row.served, { version: '', instructions: '', tools: [] });
    const off = parseJson<string[]>(row.off, []);
    const catalog=parseJson<Installation | undefined>(row.catalog,undefined);
    const taken = new Set([...BUILT_IN_NAMES,'open_tools','use_tool']);
    const names = new Map<string, string>();
    const schemas = served.tools.filter((tool) => !off.includes(tool.name)).map((tool): ToolSchema => {
      const name = catalog && catalog.kind !== 'MCP server' ? catalog.id : offered(catalog?.name ?? row.name, tool.name, taken);
      names.set(name, tool.name);
      return { name, description: tool.description.slice(0, MAX_DESCRIPTION_CHARS) || `${tool.name}, from ${row.name}.`, parameters: simpleSchema(tool.inputSchema) as ToolSchema['parameters'] };
    });
    return { catalog, id: row.id, name: row.name, program: { name: row.name, command: row.command, args: parseJson<string[]>(row.args, []) }, endings: parseJson<string[]>(row.endings, []), instructions: served.instructions.trim().slice(0, MAX_INSTRUCTION_CHARS), schemas, names };
  }

  // ---- the list ----

  async add(input: { name?: unknown; command?: unknown; args?: unknown; endings?: unknown; trusted?: unknown }): Promise<string> {
    const { program, endings } = this.read(input);
    const served = await this.ask(program);
    this.free(program.name);
    const id = newId('tool');
    this.db.run('INSERT INTO outside_tools (id, name, command, args, endings, off, served, checked_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', id, program.name, program.command, JSON.stringify(program.args), JSON.stringify(endings), '[]', JSON.stringify(served), Date.now(), Date.now());
    this.hub.emit('outside-tools');
    return id;
  }

  async change(id: string, input: { name?: unknown; command?: unknown; args?: unknown; endings?: unknown; trusted?: unknown }): Promise<void> {
    if(this.row(id).catalog) throw new InputError('Catalog installations are managed in Add tools.');
    this.idle(id);
    const { program, endings } = this.read(input, id);
    const served = await this.ask(program);
    this.row(id);
    this.idle(id);
    this.free(program.name, id);
    this.db.run('UPDATE outside_tools SET name = ?, command = ?, args = ?, endings = ?, served = ?, checked_at = ? WHERE id = ?', program.name, program.command, JSON.stringify(program.args), JSON.stringify(endings), JSON.stringify(served), Date.now(), id);
    this.hub.emit('outside-tools');
  }

  /** Ask the program again what it offers, for example after an update. */
  async check(id: string): Promise<void> {
    const row = this.row(id);
    if(row.catalog) throw new InputError('Check catalog installations in Add tools.');
    const served = await this.ask({ name: row.name, command: row.command, args: parseJson<string[]>(row.args, []) });
    this.db.run('UPDATE outside_tools SET served = ?, checked_at = ? WHERE id = ?', JSON.stringify(served), Date.now(), id);
    this.hub.emit('outside-tools');
  }

  /** Leave one of a program's tools out, or put it back. A run that is going keeps what it has. */
  switch(id: string, tool: unknown, on: unknown): void {
    const row = this.row(id);
    if (!parseJson<Served>(row.served, { version: '', instructions: '', tools: [] }).tools.some((one) => one.name === tool)) throw new InputError('It has no such tool.');
    const off = parseJson<string[]>(row.off, []).filter((name) => name !== tool);
    if (on !== true) off.push(String(tool));
    this.db.run('UPDATE outside_tools SET off = ? WHERE id = ?', JSON.stringify(off), id);
    this.hub.emit('outside-tools');
  }

  remove(id: string): void {
    this.row(id);
    this.idle(id);
    if(id.startsWith('catalog:')) this.db.run('DELETE FROM secrets WHERE connection_id = ?',id);
    this.db.run('DELETE FROM outside_tools WHERE id = ?', id);
    this.hub.emit('outside-tools');
  }

  private idle(id: string): void {
    if (this.inUse(id)) throw new InputError('A run is using this tool. Wait until it has ended.');
  }

  private free(name: string, but = ''): void {
    if (this.db.get('SELECT 1 FROM outside_tools WHERE name = ? COLLATE NOCASE AND id != ?', name, but)) throw new InputError(`There is already a tool called ${name}.`);
  }

  private read(input: { name?: unknown; command?: unknown; args?: unknown; endings?: unknown; trusted?: unknown }, but = ''): { program: ToolProgram; endings: string[] } {
    const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : '';
    if (!name) throw new InputError('Give the tool a name.');
    if (name.length > MAX_NAME_CHARS || !/[A-Za-z0-9]/.test(name)) throw new InputError(`A name has at most ${MAX_NAME_CHARS} characters, and at least one letter or digit from the English alphabet.`);
    this.free(name, but);
    if (input.trusted !== true) throw new InputError('Confirm that you trust this program.');
    const args = Array.isArray(input.args) ? input.args.map(String) : [];
    if (args.length > MAX_ARGS || args.some((arg) => arg.length > 2000 || arg.includes('\0'))) throw new InputError('Those are too many or too long arguments.');
    const endings = [...new Set((Array.isArray(input.endings) ? input.endings : []).map((ending) => `.${String(ending).trim().toLowerCase().replace(/^\*?\./, '')}`))].filter((ending) => ending !== '.');
    for (const ending of endings) {
      if (!/^\.[a-z0-9]{1,12}$/.test(ending)) throw new InputError(`${ending} is not the ending of a file name.`);
      if (RUNS.test(ending)) throw new InputError(`${ending} files run when they are opened, so tools cannot leave them in a working folder.`);
    }
    return { program: { name, command: programFile(input.command), args }, endings };
  }

  /** Start the program in an empty folder, see what it offers and end it. */
  private async ask(program: ToolProgram): Promise<Served> {
    if (!fs.existsSync(program.command)) throw new InputError(`There is no program at ${program.command} any more.`);
    const place = this.place();
    let running: ToolProcess | null = null;
    try {
      const { process, served } = await ToolProcess.start(program, place.copy, place.dir);
      running = process;
      const tools: ServedTool[] = await process.tools();
      if (!tools.length) throw new InputError(`${program.name} started, but offers no tools.`);
      if (tools.length > MAX_TOOLS) throw new InputError(`${program.name} offers ${tools.length} tools. At most ${MAX_TOOLS} can be handled; agents get worse at choosing long before that.`);
      return { ...served, tools };
    } catch (error) {
      if (error instanceof ToolError) throw new InputError(`${error.message} It has to be a program that speaks the Model Context Protocol (MCP) over its input and output.`);
      throw error;
    } finally {
      running?.stop();
      void (running?.gone ?? Promise.resolve()).then(place.clear);
    }
  }

  // ---- for runs ----

  /** What New run sent: for each program `true` for everyone, or the ids of the agents that get it. */
  grants(input: unknown, agentIds: string[], machineId?:string|null, commands=false, web=false): Grant[] {
    if (input === undefined || input === null) return [];
    if (typeof input !== 'object' || Array.isArray(input)) throw new InputError('Choose who gets each tool.');
    return Object.entries(input as Record<string, unknown>).flatMap(([id, who]): Grant[] => {
      const { name, command } = this.row(id);
      if (who !== true && !Array.isArray(who)) throw new InputError('Choose who gets each tool.');
      const agents = who === true ? null : [...new Set(who.map(String))];
      if (agents?.some((agent) => !agentIds.includes(agent))) throw new InputError(`${name} was given to an agent that is not on this run.`);
      if (agents && !agents.length) return [];
      const catalog=this.kit(id)?.catalog;
      if(catalog) {
        if(catalog.status!=='Ready') throw new InputError(name+' needs setup. Check it in Your tools.');
        if(catalog.machineId && ((!commands && !Object.hasOwn(fixedTools,catalog.id)) || catalog.machineId!==machineId)) throw new InputError(name+' requires commands on its assigned workspace machine.');
        if(!catalog.machineId && !web) throw new InputError(name+' needs web access on this run.');
      } else if (!fs.existsSync(command)) throw new InputError(`${name} is not at ${command} any more. Change it in Settings, or leave it out.`);
      return [{ id, name, agents, ...(catalog?.machineId && !commands ? { fixed:true } : {}) }];
    });
  }

  /** The program as it is on the list now, or null if it was taken off. */
  kit(id: string): Kit | null {
    const row = this.db.get<OutsideRow>('SELECT * FROM outside_tools WHERE id = ?', id);
    return row ? this.kitOf(row) : null;
  }
}

/** The program the user named, as an absolute path to something that can be started without a shell. */
function programFile(input: unknown): string {
  const wanted = typeof input === 'string' ? input.trim().replace(/^"(.*)"$/, '$1') : '';
  if (!wanted) throw new InputError('Name the program to start.');
  if (/^[a-z][a-z0-9+.-]+:\/\//i.test(wanted)) throw new InputError('Only programs on this computer can be added, not addresses.');
  const bare = !/[\\/]/.test(wanted);
  const file = bare ? findProgram(wanted) : path.isAbsolute(wanted) ? path.normalize(wanted) : null;
  if (!file) throw new InputError(bare ? `No program called ${wanted} was found. Enter its full path.` : 'Enter the full path of the program.');
  if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) throw new InputError(`There is no program at ${file}.`);
  if (/\.(cmd|bat|ps1)$/i.test(file)) throw new InputError(`${path.basename(file)} is a script that needs a shell, which the app does not use. Name the program it starts, such as node.exe or python.exe, and give the script as an argument.`);
  return file;
}

/** Vixl, where its installer puts it or on the path. */
function findVixl(): string | null {
  const installed = process.platform === 'win32' && process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, 'Programs', 'Vixl', 'bin', 'vixl.exe') : path.join(os.homedir(), '.local', 'bin', 'vixl');
  if (fs.existsSync(installed)) return installed;
  const found = findProgram('vixl');
  return found && !/\.(cmd|bat)$/i.test(found) ? found : null;
}
