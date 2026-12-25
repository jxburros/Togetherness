import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { pathToFileURL } from 'node:url';

/**
 * A program of the user's that gives agents tools, started by the app and
 * spoken to over its own input and output with the Model Context Protocol. This
 * is the only way in: there is no code here that connects to an address, so a
 * tool on another computer cannot be added.
 *
 * The program is one the user chose and runs as the user. What the app does
 * about it: it is started without a shell, in an empty folder, with a short list
 * of environment variables, and without a network where the system can do that.
 */

/** It could not be started, stopped by itself, or did not answer in time. */
export class ToolError extends Error {}

export interface ToolProgram {
  name: string;
  /** Absolute path. */
  command: string;
  /** {folder} stands for the folder it is to work in. */
  args: string[];
}

export interface ServedTool { name: string; description: string; inputSchema: Record<string, unknown> }
export interface Served { version: string; instructions: string; tools: ServedTool[] }
export interface ToolContent { type: string; text?: string; data?: string; mimeType?: string; uri?: string; name?: string; resource?: { uri?: string; text?: string } }
export interface ToolResult { content: ToolContent[]; structuredContent?: unknown; isError: boolean }

const PROTOCOL = '2025-06-18';
export const START_MS = 30_000;
const callMs = () => Number(process.env.TOGETHERNESS_TOOL_MS ?? 120_000);
/** One message of a program. Pictures come inside them. */
const MAX_MESSAGE_CHARS = 48 * 1024 * 1024;
const MAX_LIST_PAGES = 20;

/** Variables a program gets if they are set. Anything else, such as a key for some service, is left out. */
const PASSED_ON = new Set([
  'path', 'home', 'user', 'logname', 'lang', 'language', 'tz', 'xdg_config_home', 'xdg_data_home', 'xdg_cache_home', 'xdg_data_dirs', 'fontconfig_path', 'fontconfig_file',
  'systemroot', 'windir', 'systemdrive', 'comspec', 'pathext', 'userprofile', 'username', 'homedrive', 'homepath', 'appdata', 'localappdata', 'programdata',
  'programfiles', 'programfiles(x86)', 'programw6432', 'commonprogramfiles', 'number_of_processors', 'processor_architecture',
]);
/** Nothing listens here. Programs that go through a proxy when told to get no further. */
const NOWHERE = 'http://127.0.0.1:9';

export function toolEnvironment(temp: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const kept = Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined && (PASSED_ON.has(entry[0].toLowerCase()) || /^LC_/.test(entry[0])));
  return {
    ...Object.fromEntries(kept),
    TMPDIR: temp, TEMP: temp, TMP: temp,
    HTTP_PROXY: NOWHERE, HTTPS_PROXY: NOWHERE, ALL_PROXY: NOWHERE, NO_PROXY: '', ...(process.platform === 'win32' ? {} : { http_proxy: NOWHERE, https_proxy: NOWHERE, all_proxy: NOWHERE, no_proxy: '' }),
    VIXL_OFFLINE: '1', UV_OFFLINE: '1', PIP_NO_INDEX: '1', npm_config_offline: 'true',
    PYTHONUTF8: '1',
  };
}

/** A program by its name, looked for where the system would. Relative entries on the path are skipped. */
export function findProgram(name: string, env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string | null {
  const windows = platform === 'win32';
  const at = (file: string) => fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
  const dirs = (Object.entries(env).find(([key]) => key.toLowerCase() === 'path')?.[1] ?? '').split(windows ? ';' : ':').map((dir) => dir.replace(/^"|"$/g, ''));
  for (const dir of dirs) {
    if (!path.isAbsolute(dir)) continue;
    // Also a .cmd, so that the user can be told why it does not do.
    for (const ending of windows ? (path.extname(name) ? [''] : ['.exe', '.com', '.cmd', '.bat']) : ['']) {
      const file = path.join(dir, name + ending);
      try { if (at(file)) return file; } catch { /* not readable, so not usable */ }
    }
  }
  return null;
}

let blocker: string | null | undefined;
/** What takes the network away from a program here, or null when nothing can. Only Linux lets an ordinary user do it. */
function networkBlocker(): string | null {
  if (blocker !== undefined) return blocker;
  blocker = null;
  if (process.platform === 'linux') {
    const unshare = findProgram('unshare');
    if (unshare && spawnSync(unshare, ['--user', '--map-current-user', '--net', '--', process.execPath, '-e', '0'], { timeout: 10_000, stdio: 'ignore' }).status === 0) blocker = unshare;
  }
  return blocker;
}
export const blocksNetwork = (): boolean => networkBlocker() !== null;

interface Waiting { resolve: (value: any) => void; reject: (error: Error) => void }

export class ToolProcess {
  private child: ChildProcess;
  private waiting = new Map<number, Waiting>();
  private next = 0;
  private said = '';
  private ended: string | null = null;
  /** Settled when the program is gone. */
  readonly gone: Promise<void>;

  /** `dir` is the app's own folder for this program; `folder` is what the program is to work in. */
  private constructor(private program: ToolProgram, private folder: string, dir: string) {
    const desk = path.join(dir, 'desk');
    const temp = path.join(dir, 'temp');
    // Not the folder with the agents' files: Python, for one, runs what lies next to it under the right name.
    for (const each of [desk, temp]) fs.mkdirSync(each, { recursive: true });
    const args = program.args.map((arg) => arg.replaceAll('{folder}', folder));
    const unshare = networkBlocker();
    const [file, all] = unshare ? [unshare, ['--user', '--map-current-user', '--net', '--', program.command, ...args]] : [program.command, args];
    this.child = spawn(file, all, { cwd: desk, env: toolEnvironment(temp), stdio: 'pipe', shell: false, windowsHide: true, detached: process.platform !== 'win32' });
    this.gone = new Promise((resolve) => {
      this.child.once('error', (error) => { this.fail(`It could not be started: ${error.message}`); resolve(); });
      this.child.once('close', (code, signal) => { this.fail(`It ended by itself (${signal ?? `code ${code}`}).`); resolve(); });
    });
    this.child.stdin!.on('error', () => undefined);
    this.child.stderr!.setEncoding('utf8').on('data', (text: string) => { this.said = (this.said + text).slice(-2000); });
    this.listen();
  }

  /** Start it and shake hands. */
  static async start(program: ToolProgram, folder: string, dir: string, signal?: AbortSignal): Promise<{ process: ToolProcess; served: Omit<Served, 'tools'> }> {
    const started = new ToolProcess(program, folder, dir);
    try {
      const hello = await started.request('initialize', { protocolVersion: PROTOCOL, capabilities: { roots: {} }, clientInfo: { name: 'Togetherness', version: '1' } }, START_MS, signal);
      started.send({ method: 'notifications/initialized' });
      const words = (value: unknown) => (typeof value === 'string' ? value : '');
      return { process: started, served: { version: words(hello?.serverInfo?.version).slice(0, 40), instructions: words(hello?.instructions) } };
    } catch (error) {
      started.stop();
      throw error;
    }
  }

  async tools(signal?: AbortSignal): Promise<ServedTool[]> {
    const found: ServedTool[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < MAX_LIST_PAGES; page += 1) {
      const answer = await this.request('tools/list', cursor ? { cursor } : {}, START_MS, signal);
      for (const tool of Array.isArray(answer?.tools) ? answer.tools : []) {
        if (typeof tool?.name !== 'string' || !tool.name) continue;
        found.push({ name: tool.name, description: typeof tool.description === 'string' ? tool.description : '', inputSchema: typeof tool.inputSchema === 'object' && tool.inputSchema ? tool.inputSchema : {} });
      }
      cursor = typeof answer?.nextCursor === 'string' && answer.nextCursor ? answer.nextCursor : undefined;
      if (!cursor) break;
    }
    return found;
  }

  async call(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<ToolResult> {
    const answer = await this.request('tools/call', { name, arguments: args }, callMs(), signal);
    return { content: Array.isArray(answer?.content) ? answer.content.filter((entry: unknown) => typeof entry === 'object' && entry !== null) : [], structuredContent: answer?.structuredContent, isError: answer?.isError === true };
  }

  get running(): boolean { return this.ended === null; }

  /** End it and whatever it started. */
  stop(): void {
    this.fail('It was stopped.');
    const { pid } = this.child;
    if (pid === undefined || this.child.exitCode !== null || this.child.signalCode !== null) return;
    this.child.stdin!.destroy();
    if (process.platform === 'win32') {
      const killer = path.win32.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
      spawn(killer, ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true }).on('error', () => this.child.kill());
    } else try { process.kill(-pid, 'SIGKILL'); } catch { this.child.kill('SIGKILL'); }
  }

  private fail(why: string): void {
    if (this.ended !== null) return;
    this.ended = why;
    const said = this.said.trim();
    for (const { reject } of this.waiting.values()) reject(new ToolError(`${this.program.name} did not answer. ${why}${said ? ` The last it said: ${said.slice(-800)}` : ''}`));
    this.waiting.clear();
  }

  private send(message: Record<string, unknown>): void {
    if (this.ended === null) this.child.stdin!.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  private request(method: string, params: unknown, ms: number, signal?: AbortSignal): Promise<any> {
    return new Promise((resolve, reject) => {
      if (this.ended !== null) { reject(new ToolError(`${this.program.name} is not running. ${this.ended}`)); return; }
      if (signal?.aborted) { reject(new ToolError('The run was stopped.')); return; }
      const id = this.next += 1;
      const settle = (then: () => void) => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', aborted);
        this.waiting.delete(id);
        then();
      };
      const aborted = () => settle(() => { this.stop(); reject(new ToolError('The run was stopped.')); });
      // It may still be at it and change files later, so it cannot go on.
      const timer = setTimeout(() => settle(() => { this.stop(); reject(new ToolError(`${this.program.name} did not answer within ${Math.round(ms / 1000)} seconds and was stopped.`)); }), ms);
      signal?.addEventListener('abort', aborted, { once: true });
      this.waiting.set(id, { resolve: (value) => settle(() => resolve(value)), reject: (error) => settle(() => reject(error)) });
      this.send({ id, method, params });
    });
  }

  private listen(): void {
    const decoder = new StringDecoder('utf8');
    let parts: string[] = [];
    let length = 0;
    this.child.stdout!.on('data', (data: Buffer) => {
      const lines = decoder.write(data).split('\n');
      for (const [index, line] of lines.entries()) {
        parts.push(line);
        length += line.length;
        if (length > MAX_MESSAGE_CHARS) { this.fail('It sent more than can be taken in.'); this.stop(); return; }
        if (index === lines.length - 1) break;
        const whole = parts.join('');
        parts = [];
        length = 0;
        this.receive(whole);
      }
    });
  }

  private receive(line: string): void {
    let message: any;
    // Some programs also print other things.
    try { message = JSON.parse(line); } catch { return; }
    if (typeof message !== 'object' || message === null) return;
    if (typeof message.method === 'string') {
      if (message.id === undefined) return;
      // It may ask where to work and whether anybody is there. It gets no model to use and nobody to ask.
      if (message.method === 'ping') this.send({ id: message.id, result: {} });
      else if (message.method === 'roots/list') this.send({ id: message.id, result: { roots: [{ uri: pathToFileURL(this.folder).href, name: 'Working folder' }] } });
      else this.send({ id: message.id, error: { code: -32601, message: 'Not available here.' } });
      return;
    }
    const waiting = this.waiting.get(message.id);
    if (!waiting) return;
    if (message.error) waiting.reject(new ToolError(`${this.program.name}: ${String(message.error.message ?? 'it refused the request').slice(0, 2000)}`));
    else waiting.resolve(message.result);
  }
}
