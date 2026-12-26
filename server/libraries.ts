import fs from 'node:fs';
import path from 'node:path';
import semver from 'semver';
import type { Db } from './db.js';
import type { EventHub } from './events.js';
import { findAppFile } from './paths.js';
import { markerHolds, normalizeName, parseRequirement, parseVersion, satisfies, type Requirement } from './pep440.js';
import { InputError } from './providers.js';
import { isNpmName, isPyName, Registries, type Fetch, type NpmVersion } from './registries.js';
import { zipFiles } from './zip.js';

/**
 * The libraries agents' code can use. The user keeps a list, and the app
 * fetches what is on it when told to. Agents can only use what is here: their
 * code has no network, and no tool of theirs changes the list.
 *
 * On disk, in the app's data folder:
 *   libraries/index.json          what has been fetched
 *   libraries/js/<name>@<version> an npm package
 *   libraries/py/<version>        Pyodide (Python) and the wheels fetched for it
 */

export type Language = 'javascript' | 'python';
export interface Wanted { language: Language; name: string; /** Null for one the app chooses. */ version: string | null }

/** `deps` maps the names a package uses to the folders they are in. */
export interface JsPackage { name: string; version: string; bytes: number; deps: Record<string, string> }
export interface PyPackage { name: string; version: string; file: string; sha256: string; bytes: number; imports: string[]; depends: string[] }
export interface Index {
  javascript: {
    /** Name on the list to folder. */
    listed: Record<string, string>;
    /** The same, for the separately published types of those that have none. */
    types: Record<string, string>;
    packages: Record<string, JsPackage>;
  };
  python: { version: string; python: string; bytes: number; listed: string[]; packages: Record<string, PyPackage> } | null;
}

interface Pack { key: string; title: string; about: string; javascript: string[]; python: string[] }
interface Catalog { pyodide: { version: string; integrity: string }; packs: Pack[] }
/** What a new installation starts with. The rest is there to be taken. */
const FIRST_PACKS = ['core', 'documents'];
interface LockPackage { name: string; version: string; file_name: string; sha256: string; imports: string[]; depends: string[] }
interface Lock { info: { python: string } & Record<string, unknown>; packages: Record<string, LockPackage> }

const NOTHING: Index = { javascript: { listed: {}, types: {}, packages: {} }, python: null };
const MAX_PACKAGES = 1500;
const MAX_LISTED = 500;
/** Libraries whose downloads are under way at once. */
const AHEAD = 8;
const CORE = ['pyodide.mjs', 'pyodide.asm.mjs', 'pyodide.asm.wasm', 'python_stdlib.zip', 'pyodide-lock.json'];
const JS_FILES = /\.(js|mjs|cjs|json|ts|mts|cts)$|^licen[cs]e/i;

const keyOf = (item: { language: Language; name: string }) => `${item.language}:${item.name}`;
const message = (error: unknown) => (error instanceof Error ? error.message : 'It could not be fetched.');
const folderOf = (name: string, version: string) => `${name.replace('/', '+')}@${version}`;
const sum = (sizes: Array<{ bytes: number }>) => sizes.reduce((total, entry) => total + entry.bytes, 0);

export class Libraries {
  readonly dir: string;
  private readonly catalog: Catalog;
  private index: Index;
  private errors = new Map<string, string>();
  private progress: { done: number; total: number; what: string } | null = null;
  private stopped = new AbortController();
  private working: Promise<void> | null = null;

  constructor(private db: Db, private hub: EventHub, dataDir: string, private running: () => boolean, private get: Fetch = (...args) => fetch(...args)) {
    this.dir = path.join(dataDir, 'libraries');
    this.catalog = JSON.parse(fs.readFileSync(findAppFile('catalog/libraries.json'), 'utf8')) as Catalog;
    this.index = this.read();
    this.settlePacks();
  }

  /** What has been fetched. Replaced as a whole, never changed. */
  get available(): Index {
    return this.index;
  }

  get pythonDir(): string | null {
    return this.index.python && path.join(this.dir, 'py', this.index.python.version);
  }

  get jsDir(): string {
    return path.join(this.dir, 'js');
  }

  private read(): Index {
    try {
      const index = JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8')) as Index;
      return index.javascript?.packages ? index : NOTHING;
    } catch {
      return NOTHING;
    }
  }

  private save(index: Index): void {
    fs.mkdirSync(this.dir, { recursive: true });
    const file = path.join(this.dir, 'index.json');
    fs.writeFileSync(`${file}.new`, JSON.stringify(index));
    fs.renameSync(`${file}.new`, file);
    this.index = index;
  }

  // ---- the list ----

  /** The app's own list with the user's changes, so that an update of the app can add to it. */
  wanted(): Array<Wanted & { builtIn: boolean }> {
    const { added, removed } = this.changes();
    const packs = this.packs();
    const builtIn = (['javascript', 'python'] as const).flatMap((language) => this.catalog.packs.filter((pack) => packs.includes(pack.key)).flatMap((pack) => pack[language].map((name) => ({ language, name, version: null, builtIn: true }))));
    const own = new Set(added.map(keyOf));
    return [...builtIn.filter((item) => !removed.includes(keyOf(item)) && !own.has(keyOf(item))), ...added.map((item) => ({ ...item, builtIn: false }))]
      .sort((a, b) => a.language.localeCompare(b.language) || a.name.localeCompare(b.name));
  }

  private changes() {
    return this.db.getSetting<{ added: Wanted[]; removed: string[] }>('libraries', { added: [], removed: [] });
  }

  private packs(): string[] {
    return this.db.getSetting<string[]>('libraries.packs', FIRST_PACKS);
  }

  /** Once: whoever fetched or changed the list before there were packs had all of it, and keeps that. */
  private settlePacks(): void {
    if (this.db.getSetting<string[] | null>('libraries.packs', null)) return;
    const before = this.db.getSetting<unknown>('libraries', null) !== null || Object.keys(this.index.javascript.listed).length > 0 || this.index.python !== null;
    this.db.setSetting('libraries.packs', before ? this.catalog.packs.map((pack) => pack.key) : FIRST_PACKS);
  }

  /** Take a pack or leave it. What is left is deleted, unless another pack or the user's own list has it. */
  choosePack(input: { key?: unknown; on?: unknown }): void {
    this.assertIdle();
    if (!this.catalog.packs.some((pack) => pack.key === input.key)) throw new InputError('There is no such pack.');
    const others = this.packs().filter((key) => key !== input.key);
    this.db.setSetting('libraries.packs', input.on === true ? [...others, input.key] : others);
    if (input.on !== true) this.tidy(this.index);
    this.hub.emit('libraries');
  }

  private parse(input: Record<string, unknown>): Wanted {
    const language = input.language;
    if (language !== 'javascript' && language !== 'python') throw new InputError('Choose JavaScript or Python.');
    const typed = String(input.name ?? '').trim();
    if (!(language === 'python' ? isPyName : isNpmName)(typed)) throw new InputError(`Enter the name ${language === 'python' ? 'PyPI' : 'npm'} knows it by, without a version or a web address.`);
    const version = String(input.version ?? '').trim() || null;
    if (version && !(language === 'python' ? parseVersion(version) : semver.valid(version))) throw new InputError('Enter an exact version, such as 2.1.0, or leave it empty.');
    return { language, name: language === 'python' ? normalizeName(typed) : typed, version };
  }

  add(input: Record<string, unknown>): void {
    this.assertIdle();
    const item = this.parse(input);
    const listed = this.wanted();
    if (listed.some((other) => keyOf(other) === keyOf(item) && other.version === item.version)) throw new InputError(`${item.name} is already on the list.`);
    if (listed.length >= MAX_LISTED) throw new InputError(`At most ${MAX_LISTED} libraries.`);
    const { added, removed } = this.changes();
    this.db.setSetting('libraries', { added: [...added.filter((other) => keyOf(other) !== keyOf(item)), item], removed });
    this.errors.delete(keyOf(item));
    this.hub.emit('libraries');
  }

  remove(input: Record<string, unknown>): void {
    this.assertIdle();
    const key = keyOf(this.parse({ ...input, version: null }));
    const { added, removed } = this.changes();
    const builtIn = this.catalog.packs.some((pack) => pack[key.startsWith('python:') ? 'python' : 'javascript'].includes(key.slice(key.indexOf(':') + 1)));
    this.db.setSetting('libraries', { added: added.filter((item) => keyOf(item) !== key), removed: builtIn ? [...new Set([...removed, key])] : removed });
    this.errors.delete(key);
    // Under a run its files stay, until the next fetch or removal without one.
    if (key.startsWith('python:') ? this.index.python : this.index.javascript.listed[key.slice(11)]) this.tidy(this.index);
    this.hub.emit('libraries');
  }

  private assertIdle(): void {
    if (this.progress) throw new InputError('Libraries are being fetched. Wait until that is done.');
  }

  status() {
    const { javascript, python } = this.index;
    const items = this.wanted().map((item) => {
      const have = this.have(item);
      return { ...item, have, error: this.errors.get(keyOf(item)) ?? null };
    });
    const taken = this.packs();
    return {
      items,
      packs: this.catalog.packs.map(({ key, title, about, javascript, python: py }) => ({ key, title, about, javascript, python: py, on: taken.includes(key) })),
      python: { have: python?.version ?? null, language: python?.python ?? null, newer: python !== null && python.version !== this.catalog.pyodide.version, error: this.errors.get('python') ?? null },
      missing: items.filter((item) => !item.have).length + (python?.version === this.catalog.pyodide.version ? 0 : 1),
      bytes: sum(Object.values(javascript.packages)) + (python ? python.bytes + sum(Object.values(python.packages)) : 0),
      fetching: this.progress,
      dir: this.dir,
    };
  }

  /** The version that is here and is the one asked for. */
  private have(item: Wanted): string | null {
    const { javascript, python } = this.index;
    const version = item.language === 'javascript' ? javascript.packages[javascript.listed[item.name] ?? '']?.version
      : python?.version === this.catalog.pyodide.version && python.listed.includes(item.name) ? python.packages[item.name]?.version : undefined;
    return version && (item.version === null || item.version === version) ? version : null;
  }

  /** What agents are told is there. Without versions: the list is long, and is sent with every call they make. */
  names(language: Language): string[] {
    const { javascript, python } = this.index;
    const on = new Set(this.wanted().map(keyOf));
    if (language === 'javascript') return Object.keys(javascript.listed).filter((name) => on.has(`javascript:${name}`)).sort();
    return python ? python.listed.filter((name) => on.has(`python:${name}`)).sort() : [];
  }

  // ---- fetching ----

  /** Get everything on the list that is not here yet, or with `newer` everything again in its newest version. Resolves once the work has begun. */
  fetch(newer = false): void {
    this.assertIdle();
    if (newer && this.running()) throw new InputError('Finish or stop every run first. Runs in progress may be using these libraries.');
    this.errors.clear();
    this.step(0, this.wanted().length + 1, 'Python');
    this.working = this.fetchAll(newer).catch((error: unknown) => {
      if (this.stopped.signal.aborted) return;
      console.error('[libraries]', error);
      this.errors.set('python', message(error));
    }).finally(() => {
      this.progress = null;
      this.hub.emit('libraries');
    });
  }

  async close(): Promise<void> {
    this.stopped.abort();
    await this.working;
  }

  private step(done: number, total: number, what: string): void {
    this.progress = { done, total, what };
    this.hub.emit('libraries');
  }

  /** One library failing leaves the others alone: each is added to the index with all it needs, or not at all. */
  private async fetchAll(newer: boolean): Promise<void> {
    const registries = new Registries(this.get, this.stopped.signal);
    const wanted = this.wanted();
    let next: Index = structuredClone(newer ? { ...this.index, javascript: NOTHING.javascript } : this.index);
    const attempt = async (key: string, work: (draft: Index) => Promise<void>) => {
      const draft = structuredClone(next);
      try {
        await work(draft);
        next = draft;
      } catch (error) {
        if (this.stopped.signal.aborted) throw error;
        if (!(error instanceof InputError)) console.error('[libraries]', key, error);
        this.errors.set(key, message(error));
      }
    };

    const { pyodide } = this.catalog;
    await attempt('python', async (draft) => {
      if (draft.python?.version === pyodide.version && !newer) return;
      draft.python = await this.fetchPython(registries, pyodide);
    });
    const lock = next.python?.version === pyodide.version ? JSON.parse(fs.readFileSync(path.join(this.dir, 'py', pyodide.version, 'pyodide-lock.json'), 'utf8')) as Lock : null;

    /** Get the download of a library going while the ones before it are dealt with. What goes wrong here is met again, and told, when its turn comes. */
    const prepare = async (item: Wanted) => {
      if (!newer && this.have(item)) return;
      if (item.language === 'javascript') {
        const found = await registries.npm(item.name, item.version);
        if (!found || fs.existsSync(path.join(this.jsDir, folderOf(item.name, found.version)))) return;
        registries.begin(found.tarball);
        registries.expect(Object.keys(found.dependencies));
        return;
      }
      const built = lock?.packages[item.name];
      if (built && (item.version === null || item.version === built.version)) {
        if (!fs.existsSync(path.join(this.dir, 'py', pyodide.version, path.basename(built.file_name)))) registries.begin(registries.pyodideUrl(pyodide.version, built.file_name));
      } else if (lock) {
        const wheel = await registries.pypi(item.name, item.version ? `==${item.version}` : '', lock.info.python, item.version !== null);
        if (wheel && !fs.existsSync(path.join(this.dir, 'py', pyodide.version, wheel.filename))) registries.begin(wheel.url);
      }
    };

    for (const [index, item] of wanted.entries()) {
      for (const soon of wanted.slice(index === 0 ? 0 : index + AHEAD - 1, index + AHEAD)) void prepare(soon).catch(() => undefined);
      this.step(index + 1, wanted.length + 1, item.name);
      await attempt(keyOf(item), async (draft) => {
        if (item.language === 'python') {
          if (!lock) throw new InputError('Python itself has to be fetched first.');
          const python = draft.python!;
          const here = python.packages[item.name];
          if (!here || (item.version !== null && here.version !== item.version)) {
            // One that others brought along may be here in another version.
            if (here) delete python.packages[item.name];
            await this.addPython(registries, lock, python, { name: item.name, extras: [], range: item.version ? `==${item.version}` : '', marker: '' });
          }
          python.listed = [...new Set([...python.listed, item.name])];
          return;
        }
        const { javascript } = draft;
        const here = javascript.packages[javascript.listed[item.name] ?? ''];
        if (here && (item.version === null || here.version === item.version)) return;
        const folder = await this.addJs(registries, javascript, item.name, item.version, `${item.name}: `);
        javascript.listed[item.name] = folder;
        delete javascript.types[item.name];
        if (!this.hasTypes(folder)) {
          const types = `@types/${item.name.replace(/^@(.+)\/(.+)$/, '$1__$2')}`;
          // They only make checks better, so doing without is no failure.
          const major = semver.major(javascript.packages[folder]!.version);
          const typed = await this.addJs(registries, javascript, types, `<=${major}`, '').catch((error: unknown) => {
            if (error instanceof InputError) return null;
            throw error;
          });
          if (typed) javascript.types[item.name] = typed;
        }
      });
      // Quitting halfway keeps what is here. With newer versions it is all or nothing; see below.
      if (!newer && index % 10 === 9) this.save(next);
    }

    // Getting newer versions must not cost any library that worked before.
    if (newer && wanted.some((item) => this.have(item) && this.errors.has(keyOf(item)))) return;
    // What was taken off the list, and what only that needed.
    this.tidy(next);
  }

  /** Take up a new index, without what is no longer on the list if no run can be using it. */
  private tidy(next: Index): void {
    const idle = !this.running();
    this.save(idle ? prune(next, this.wanted()) : next);
    if (idle) this.sweep();
  }

  private hasTypes(folder: string): boolean {
    const about = JSON.parse(fs.readFileSync(path.join(this.jsDir, folder, 'package.json'), 'utf8')) as { types?: unknown; typings?: unknown; exports?: unknown };
    return Boolean(about.types ?? about.typings) || /"types"/.test(JSON.stringify(about.exports ?? '')) || fs.existsSync(path.join(this.jsDir, folder, 'index.d.ts'));
  }

  /** Puts a package and everything it needs into `into`, and returns its folder. */
  private async addJs(registries: Registries, into: Index['javascript'], name: string, range: string | null, forWhom: string): Promise<string> {
    // Another package under the name asked for: "npm:other@^1".
    const alias = range === null ? null : /^npm:((?:@[^/@]+\/)?[^@]+)(?:@(.+))?$/.exec(range);
    if (alias) return this.addJs(registries, into, alias[1]!, alias[2] ?? '*', forWhom);
    // One copy for everyone who can use it. React, for one, does not work twice over.
    if (range !== null) {
      const same = Object.entries(into.packages).filter(([, entry]) => entry.name === name && semver.satisfies(entry.version, range)).sort(([, a], [, b]) => semver.rcompare(a.version, b.version))[0];
      if (same) return same[0];
    }
    const found: NpmVersion | null = await registries.npm(name, range);
    if (!found) throw new InputError(`${forWhom}npm has no package called ${name}.`);
    const folder = folderOf(name, found.version);
    if (into.packages[folder]) return folder;
    if (Object.keys(into.packages).length >= MAX_PACKAGES) throw new InputError(`More than ${MAX_PACKAGES} packages would be needed.`);
    const target = path.join(this.jsDir, folder);
    if (!fs.existsSync(target)) {
      const files = await registries.npmFiles(found.tarball, found.integrity, (file) => JS_FILES.test(file));
      if (!files.some((file) => file.name === 'package.json')) throw new InputError(`${name} is not a JavaScript package.`);
      this.place(target, files);
    }
    const entry: JsPackage = { name, version: found.version, bytes: sizeOf(target), deps: {} };
    // Before its dependencies, which may need it in turn.
    into.packages[folder] = entry;
    registries.expect(Object.values(found.dependencies).some((wanted) => wanted.startsWith('npm:')) ? [] : Object.keys(found.dependencies));
    for (const [dependency, wanted] of Object.entries(found.dependencies)) entry.deps[dependency] = await this.addJs(registries, into, dependency, wanted, `${forWhom}`);
    return folder;
  }

  private async fetchPython(registries: Registries, { version, integrity }: Catalog['pyodide']): Promise<NonNullable<Index['python']>> {
    const target = path.join(this.dir, 'py', version);
    if (!CORE.every((name) => fs.existsSync(path.join(target, name)))) {
      const files = await registries.pyodideCore(version, integrity, (name) => CORE.includes(name));
      if (files.length !== CORE.length) throw new InputError('The download of Python is not complete.');
      fs.rmSync(target, { recursive: true, force: true });
      this.place(target, files);
    }
    const lock = JSON.parse(fs.readFileSync(path.join(target, 'pyodide-lock.json'), 'utf8')) as Lock;
    return { version, python: lock.info.python, bytes: CORE.reduce((total, name) => total + fs.statSync(path.join(target, name)).size, 0), listed: [], packages: {} };
  }

  private async addPython(registries: Registries, lock: Lock, into: NonNullable<Index['python']>, wanted: Requirement): Promise<void> {
    const { name, range, extras } = wanted;
    const here = into.packages[name];
    if (here) {
      if (!satisfies(parseVersion(here.version)!, range)) throw new InputError(`${name} is needed in a version that fits ${range}, but ${here.version} is here for another library.`);
      return;
    }
    if (Object.keys(into.packages).length >= MAX_PACKAGES) throw new InputError(`More than ${MAX_PACKAGES} packages would be needed.`);
    const dir = path.join(this.dir, 'py', into.version);
    const keep = (file: string, data: Buffer) => { if (!fs.existsSync(path.join(dir, file))) fs.writeFileSync(path.join(dir, file), data); };
    const built = lock.packages[name];
    if (built && satisfies(parseVersion(built.version)!, range)) {
      const file = path.basename(built.file_name);
      if (!fs.existsSync(path.join(dir, file))) keep(file, await registries.pyodideWheel(into.version, built.file_name, built.sha256));
      into.packages[name] = { name, version: built.version, file, sha256: built.sha256, bytes: fs.statSync(path.join(dir, file)).size, imports: built.imports, depends: built.depends.map(normalizeName) };
      for (const dependency of built.depends) await this.addPython(registries, lock, into, { name: normalizeName(dependency), extras: [], range: '', marker: '' });
      return;
    }
    const wheel = await registries.pypi(name, range, into.python, range.startsWith('=='));
    if (!wheel) throw new InputError(`PyPI has no package called ${name}.`);
    const data = await registries.wheel(wheel);
    const { imports, requires } = readWheel(data);
    keep(wheel.filename, data);
    const entry: PyPackage = { name, version: wheel.version, file: wheel.filename, sha256: wheel.sha256, bytes: data.length, imports, depends: [] };
    into.packages[name] = entry;
    for (const line of requires) {
      const requirement = parseRequirement(line);
      if (!requirement) throw new InputError(`${name} needs something that is not a version from PyPI: ${line.slice(0, 200)}`);
      let applies: boolean;
      try { applies = markerHolds(requirement.marker, into.python, extras); } catch (error) { throw new InputError(`${name}: ${message(error)}`); }
      if (!applies) continue;
      entry.depends.push(requirement.name);
      await this.addPython(registries, lock, into, requirement);
    }
  }

  /** Written elsewhere first, so that a folder under its own name is always complete. */
  private place(target: string, files: Array<{ name: string; data: Buffer }>): void {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    const work = fs.mkdtempSync(path.join(this.dir, '.new-'));
    for (const { name, data } of files) {
      const file = path.join(work, ...name.split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, data);
    }
    try { fs.renameSync(work, target); } finally { fs.rmSync(work, { recursive: true, force: true }); }
  }

  /** Delete what the index no longer mentions. */
  private sweep(): void {
    const { javascript, python } = this.index;
    const drop = (dir: string, keep: (name: string) => boolean) => {
      let names: string[] = [];
      try { names = fs.readdirSync(dir); } catch { return; }
      for (const name of names) if (!keep(name)) try { fs.rmSync(path.join(dir, name), { recursive: true, force: true }); } catch { /* next time */ }
    };
    drop(this.dir, (name) => !name.startsWith('.new-'));
    drop(this.jsDir, (name) => name in javascript.packages);
    drop(path.join(this.dir, 'py'), (name) => name === python?.version);
    if (python) {
      const files = new Set([...CORE, ...Object.values(python.packages).map((entry) => entry.file)]);
      drop(this.pythonDir!, (name) => files.has(name));
    }
  }
}

function sizeOf(dir: string): number {
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true }).reduce((total, entry) => total + (entry.isFile() ? fs.statSync(path.join(entry.parentPath, entry.name)).size : 0), 0);
}

/** Only what is on the list, and what that needs. */
function prune(index: Index, wanted: Wanted[]): Index {
  const on = new Set(wanted.map(keyOf));
  const reach = (start: string[], next: (key: string) => string[]) => {
    const seen = new Set<string>();
    const queue = [...start];
    for (let key = queue.pop(); key !== undefined; key = queue.pop()) if (!seen.has(key)) { seen.add(key); queue.push(...next(key)); }
    return seen;
  };
  const only = <T>(record: Record<string, T>, keep: (key: string) => boolean) => Object.fromEntries(Object.entries(record).filter(([key]) => keep(key)));
  const listed = only(index.javascript.listed, (name) => on.has(`javascript:${name}`));
  const types = only(index.javascript.types, (name) => name in listed);
  const js = reach([...Object.values(listed), ...Object.values(types)], (key) => Object.values(index.javascript.packages[key]?.deps ?? {}));
  const { python } = index;
  const names = python ? python.listed.filter((name) => on.has(`python:${name}`)) : [];
  const py = reach(names, (key) => python?.packages[key]?.depends ?? []);
  return {
    javascript: { listed, types, packages: only(index.javascript.packages, (key) => js.has(key)) },
    python: python && { ...python, listed: names, packages: only(python.packages, (key) => py.has(key)) },
  };
}

/** What a wheel lets code import, and what it says it needs. */
function readWheel(data: Buffer): { imports: string[]; requires: string[] } {
  const imports = new Set<string>();
  let requires: string[] | null = null;
  for (const { name, data: content } of zipFiles(data)) {
    const [top, ...rest] = name.split('/') as [string, ...string[]];
    if (/\.dist-info$/.test(top)) {
      if (rest.join('/') === 'METADATA') requires = [...content.toString('utf8').split(/\r?\n\r?\n/)[0]!.matchAll(/^Requires-Dist:\s*(.+)$/gim)].map((match) => match[1]!.trim());
    } else if (!/\.data$/.test(top) && (rest.length ? /\.py$/.test(name) : /\.py$/.test(top))) imports.add(top.replace(/\.py$/, ''));
  }
  if (!requires) throw new InputError('The download is not a Python package.');
  return { imports: [...imports], requires };
}
