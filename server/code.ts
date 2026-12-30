import { SourceMap } from 'node:module';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import type { Bundle, CodeFile, CodeTask, LibraryMap, Problem } from './code-worker.js';
import type { Libraries } from './libraries.js';
import type { Folder, PageViewer, Ran } from './viewer.js';
import { FileError, readText, resolveInside, type ListedFile } from './workspace.js';

/**
 * Checks and runs agents' code. Checking never runs it. Running happens in the
 * locked-down browser that also shows pages, on a copy of the working folder;
 * see viewer.ts.
 */

const CODE = /\.([cm]?[jt]sx?|json)$/i;
const PROGRAM = /\.([cm]?[jt]sx?)$/i;
const PYTHON = /\.py$/i;
/** For reading and translating code, including the libraries it uses. */
const READ_MS = 45_000;
/** Of the working folder, for a run in Python. */
const MAX_COPY_FILES = 1000;
const MAX_COPY_BYTES = 30 * 1024 * 1024;

export type RunLanguage = 'javascript' | 'python';
export interface RunRequest { path?: string; code?: string; language: RunLanguage; args: string[]; /** Files it makes that should be brought back. */ keep: string[] }

export interface CheckResult { checked: string[]; problems: Problem[]; more: number; notChecked: string[] }

export class CodeRunner {
  constructor(private libraries: Libraries, private viewer: PageViewer | null) {}

  /** What an agent on this computer could run now. */
  languages(): RunLanguage[] {
    return this.viewer ? ['javascript', ...(this.libraries.pythonDir ? ['python' as const] : [])] : [];
  }

  libraryNames(language: RunLanguage): string[] {
    return this.libraries.names(language);
  }

  async check(root: string, listed: ListedFile[], only: string | undefined, maxBytes: number, signal: AbortSignal): Promise<CheckResult> {
    const target = only === undefined ? null : resolveInside(root, only);
    if (target && !target.exists) throw new FileError(`Nothing at ${target.rel}.`);
    const within = (file: string) => !target || file === target.rel || (target.isDirectory && file.startsWith(`${target.rel}/`));
    const wanted = listed.filter((file) => within(file.path));
    const code = this.read(root, listed.filter((file) => CODE.test(file.path)), maxBytes);
    const have = new Set(code.map((file) => file.path));
    const python = this.viewer && this.libraries.pythonDir ? this.read(root, wanted.filter((file) => PYTHON.test(file.path)), maxBytes) : [];
    const checked = [...wanted.filter((file) => have.has(file.path)), ...python].map((file) => file.path);
    if (target && !target.isDirectory && !checked.length) {
      throw new FileError(PYTHON.test(target.rel) ? 'Python is not available here, so Python files cannot be checked.' : `${target.rel} is not of a kind that can be checked: JavaScript, TypeScript, JSON${this.libraries.pythonDir ? ' or Python' : ''}.`);
    }
    const found = checked.length > python.length ? await work<{ problems: Problem[]; more: number }>({ kind: 'check', files: code, only: checked, libraries: this.map() }, signal) : { problems: [], more: 0 };
    if (python.length) found.problems.push(...await this.viewer!.checkPython(this.libraries.pythonDir!, python, signal));
    return { checked, ...found, notChecked: wanted.filter((file) => !checked.includes(file.path)).map((file) => file.path) };
  }

  async run(root: string, listed: ListedFile[], request: RunRequest, maxBytes: number, signal: AbortSignal, hides?: (path: string) => boolean): Promise<Ran & { entry: string | null }> {
    if (!this.viewer) throw new FileError('Code cannot be run on this computer: it has no browser for it.');
    const folder: Folder = hides ? { root, hides } : root;
    let entry: string | null = null;
    if (request.path !== undefined) {
      const file = readText(root, request.path, maxBytes);
      entry = file.path;
      if (!(request.language === 'python' ? PYTHON : PROGRAM).test(entry)) throw new FileError(`${entry} is not a program that can be run: name a JavaScript, TypeScript or Python file.`);
    }
    if (request.language === 'python') {
      const { python } = this.libraries.available;
      if (!python) throw new FileError('Python is not available here.');
      let bytes = 0;
      const copied = listed.filter((file, index) => index < MAX_COPY_FILES && (bytes += file.bytes) <= MAX_COPY_BYTES).map((file) => file.path);
      const ran = await this.viewer.runPython(folder, { dir: this.libraries.pythonDir!, packages: Object.values(python.packages) }, { entry, code: request.code ?? '', args: request.args, files: copied, keep: request.keep }, signal);
      if (copied.length < listed.length) ran.notes.push(`Only ${copied.length} of the ${listed.length} files in the working folder were there, because together they are too large.`);
      return { ...ran, entry };
    }
    const files = this.read(root, listed.filter((file) => CODE.test(file.path)), maxBytes);
    // A name no file has, in the working folder itself so that imports work from there.
    let snippet = 'code.ts';
    while (files.some((file) => file.path === snippet)) snippet = `_${snippet}`;
    if (entry === null) files.push({ path: snippet, content: request.code ?? '' });
    else if (!files.some((file) => file.path === entry)) throw new FileError(`${entry} is not among the files that can be listed, so it cannot be run.`);
    const bundle = await work<Bundle>({ kind: 'bundle', files, entry: entry ?? snippet, libraries: this.map() }, signal);
    const ran = await this.viewer.runJavaScript(folder, bundle, request.args, request.keep, signal);
    return { ...ran, error: ran.error && originalPlaces(ran.error, bundle), entry };
  }

  private map(): LibraryMap {
    const { javascript } = this.libraries.available;
    return { dir: this.libraries.jsDir, ...javascript };
  }

  private read(root: string, listed: ListedFile[], maxBytes: number): CodeFile[] {
    return listed.flatMap((file) => {
      // Too large, or not text: left out here and named as not checked.
      try { return [{ path: file.path, content: readText(root, file.path, maxBytes).content }]; } catch { return []; }
    });
  }
}

export function work<T>(task: CodeTask, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new FileError('The run was stopped.')); return; }
    const file = path.join(import.meta.dirname, `code-worker${path.extname(import.meta.filename)}`);
    const worker = new Worker(file, { workerData: task, env: {}, resourceLimits: { maxOldGenerationSizeMb: 1024 } });
    const end = (settle: () => void) => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
      void worker.terminate();
      settle();
    };
    const stop = () => end(() => reject(new FileError('The run was stopped.')));
    const timer = setTimeout(() => end(() => reject(new FileError(`The code could not be read within ${READ_MS / 1000} seconds.`))), READ_MS);
    signal.addEventListener('abort', stop, { once: true });
    worker.once('message', (result: T) => end(() => resolve(result)));
    worker.once('error', (error) => {
      console.error('[code]', error);
      end(() => reject(new FileError(`The code could not be read: ${String((error as Error).message ?? error).slice(0, 300)}`)));
    });
    worker.once('exit', () => end(() => reject(new FileError('The code could not be read.'))));
  });
}

/** Line numbers in an error as they are in the agent's own files, and not in what the browser was given. */
export function originalPlaces(text: string, bundle: Bundle): string {
  const maps = new Map<string, SourceMap>();
  // Without the lines about what runs the program.
  const own = text.split('\n').filter((line) => !/^\s+at .*(eval at evaluate|<anonymous>:\d+)/.test(line)).join('\n');
  return own.replace(/app:\/\/([^\s():]+):(\d+):(\d+)/g, (_all, encoded: string, line: string, column: string) => {
    const id = decodeURIComponent(encoded);
    // Two lines from the browser and one from the program's page come before the code.
    let place = { line: Math.max(1, Number(line) - 3), column: Number(column) };
    const source = bundle.modules[id]?.map;
    if (source) {
      let map = maps.get(id);
      if (!map) { map = new SourceMap(JSON.parse(source)); maps.set(id, map); }
      const found = map.findEntry(place.line - 1, place.column - 1) as { originalLine?: number; originalColumn?: number };
      if (found.originalLine !== undefined) place = { line: found.originalLine + 1, column: (found.originalColumn ?? 0) + 1 };
    }
    return `${id}:${place.line}:${place.column}`;
  });
}
