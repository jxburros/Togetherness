import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import semver from 'semver';
import type { Db } from './db.js';
import type { EventHub } from './events.js';
import type { Machines } from './machines.js';
import { findAppFile } from './paths.js';
import { InputError } from './providers.js';
import { MIN_AGE_DAYS, type Fetch } from './registries.js';
import { safeName, zipFiles } from './zip.js';

/**
 * Go modules and Rust crates for commands on a machine, which has no internet.
 * This computer fetches them, with everything they need, compares each with the
 * checksum its registry publishes, and sends them over. Nothing of them is run
 * here. (Rust packages can run code of their own while they are built, which
 * happens on the machine, shut in like any other command.)
 *
 * On disk they are laid out the way the languages' own tools read them:
 *   machine/go/<module>/@v/      a module proxy, for GOPROXY=file://
 *   machine/cargo/               a local registry, for cargo's source replacement
 */

export type PackLanguage = 'go' | 'rust';
interface Crate { name: string; features: string[] }
interface MachineCatalog { machine: { go: string[]; rust: string[] } }
interface PackState { fetchedAt: number; /** What was on the list then, with the versions that were chosen. */ listed: Record<string, string>; files: number; bytes: number }

const GO_PROXY = 'https://proxy.golang.org/';
const GO_SUMS = 'https://sum.golang.org/';
const CRATES_INDEX = 'https://index.crates.io/';
const CRATES_FILES = 'https://static.crates.io/crates/';
const MAX_BYTES = 120 * 1024 * 1024;
const MAX_PACKAGES = 1200;
/** Downloads at once. */
const ABREAST = 12;
/** Collections of C programs that a compiler written in Go is tested with: 140 MB that no program needs. */
const NOT_NEEDED = /^modernc\.org\/ccorpus\d*$/;
/** How the languages call their packages. */
const GO_NAME = /^[a-z0-9][a-z0-9.-]*\.[a-z]{2,}(\/[A-Za-z0-9._~-]+)*$/;
const CRATE_NAME = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const oldEnough = (at: unknown) => typeof at !== 'string' || Date.now() - Date.parse(at) >= MIN_AGE_DAYS * 86_400_000;
const message = (error: unknown) => (error instanceof Error ? error.message : 'It could not be fetched.');

/** "serde +derive +rc" to its name and features. */
function crate(text: string): Crate {
  const [name, ...features] = text.trim().split(/\s+/);
  return { name: name!, features: features.map((feature) => feature.replace(/^\+/, '')) };
}

async function abreast<T>(items: T[], work: (item: T) => Promise<void>): Promise<void> {
  const left = [...items];
  // After one failure nothing new is begun, but what is under way is waited for, so that nothing goes on behind the back of whoever cleans up.
  const ended = await Promise.allSettled(Array.from({ length: Math.min(ABREAST, left.length) }, async () => {
    for (let item = left.shift(); item !== undefined; item = left.shift()) try { await work(item); } catch (error) { left.length = 0; throw error; }
  }));
  const failed = ended.find((one) => one.status === 'rejected');
  if (failed) throw failed.reason;
}

// A recently written cache can briefly be held open on Windows.
async function moveCache(from: string, to: string) {
  for (let attempt = 0; ; attempt++) {
    try { fs.renameSync(from, to); return; }
    catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (attempt >= 5 || !['EPERM','EBUSY','EACCES'].includes(code ?? '')) throw err;
      await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}

export class MachinePacks {
  readonly dir: string;
  private readonly starting: MachineCatalog['machine'];
  private busy: { language: PackLanguage; what: string; done: number; total: number } | null = null;
  private errors: Partial<Record<PackLanguage, string>> = {};
  private stopped = new AbortController();
  private working: Promise<void> | null = null;

  constructor(private db: Db, private hub: EventHub, dataDir: string, private machines: Machines, private fetcher: Fetch = (...args) => fetch(...args)) {
    this.dir = path.join(dataDir, 'libraries', 'machine');
    this.starting = (JSON.parse(fs.readFileSync(findAppFile('catalog/libraries.json'), 'utf8')) as MachineCatalog).machine;
  }

  list(language: PackLanguage): string[] {
    return this.db.getSetting<string[] | null>(`packs.${language}`, null) ?? this.starting[language];
  }

  setList(language: unknown, input: unknown): void {
    if (language !== 'go' && language !== 'rust') throw new InputError('Choose Go or Rust.');
    if (this.busy) throw new InputError('Wait until fetching is done.');
    const items = [...new Set((Array.isArray(input) ? input : []).map((one) => String(one).trim()).filter(Boolean))];
    if (items.length > 100) throw new InputError('At most 100 packages for a language.');
    for (const item of items) {
      if (language === 'go' ? !GO_NAME.test(item) || item.includes('..') : !CRATE_NAME.test(crate(item).name) || crate(item).features.some((feature) => !/^[A-Za-z0-9_-]{1,60}$/.test(feature))) throw new InputError(language === 'go' ? `"${item}" is not the path of a Go module, such as github.com/spf13/cobra.` : `"${item}" is not a crate, such as serde or, with a feature, serde +derive.`);
    }
    this.db.setSetting(`packs.${language}`, items);
    this.hub.emit('libraries');
  }

  private kept(language: PackLanguage): PackState | null {
    try { return JSON.parse(fs.readFileSync(path.join(this.dir, `${language}.json`), 'utf8')) as PackState; } catch { return null; }
  }

  state() {
    return {
      languages: (['go', 'rust'] as const).map((language) => {
        const kept = this.kept(language);
        const list = this.list(language);
        return { language, list, starting: list.join('\n') === this.starting[language].join('\n'), kept, stale: !!kept && Object.keys(kept.listed).sort().join('\n') !== [...list].sort().join('\n'), error: this.errors[language] ?? null };
      }),
      busy: this.busy,
    };
  }

  private step(language: PackLanguage, what: string, done: number, total: number): void {
    this.busy = { language, what, done, total };
    this.hub.emit('libraries');
  }

  private begin(language: PackLanguage, what: string, work: () => Promise<void>): void {
    if (this.busy) throw new InputError('Something is being fetched or sent already.');
    delete this.errors[language];
    this.step(language, what, 0, 0);
    this.working = work().catch((error: unknown) => {
      if (this.stopped.signal.aborted) return;
      if (!(error instanceof InputError)) console.error('[packs]', error);
      this.errors[language] = message(error);
    }).finally(() => { this.busy = null; this.hub.emit('libraries'); });
  }

  /** Get the whole list again, in its newest versions, and put it in place of what was here once all of it is. */
  fetch(language: unknown): void {
    if (language !== 'go' && language !== 'rust') throw new InputError('Choose Go or Rust.');
    this.begin(language, 'Looking up versions', async () => {
      const work = path.join(this.dir, `${language}.new`);
      const place = path.join(this.dir, language === 'go' ? 'go' : 'cargo');
      fs.rmSync(work, { recursive: true, force: true });
      fs.mkdirSync(work, { recursive: true });
      try {
        const listed = language === 'go' ? await this.fetchGo(work) : await this.fetchRust(work);
        const files = this.files(work);
        const previous = place + '.previous';
        const hadCache = fs.existsSync(place);
        if (hadCache) {
          fs.rmSync(previous, {recursive:true,force:true,maxRetries:3});
          await moveCache(place,previous);
        }
        try { await moveCache(work,place); }
        catch (error) {
          if (hadCache) await moveCache(previous,place);
          throw error;
        }
        fs.writeFileSync(path.join(this.dir, `${language}.json`), JSON.stringify({ fetchedAt: Date.now(), listed, files: files.length, bytes: files.reduce((sum, file) => sum + file.bytes, 0) } satisfies PackState));
        if (hadCache) fs.rmSync(previous,{recursive:true,force:true,maxRetries:3});
      } finally { fs.rmSync(work, { recursive: true, force: true, maxRetries:3 }); }
    });
  }

  bundle(language: unknown) {
    if (language !== 'go' && language !== 'rust') throw new InputError('Choose Go or Rust.');
    if (!this.kept(language)) throw new InputError('Fetch it first.');
    const folder = language === 'go' ? 'go' : 'cargo';
    return this.files(path.join(this.dir, folder)).map((file) => ({ path: `${folder}/${file.path}`, bytes: file.bytes, read: () => fs.readFileSync(path.join(this.dir, folder, ...file.path.split('/'))) }));
  }

  /** Send what was fetched to a machine. Files that are there already are not sent again. */
  send(language: unknown, machineId: string): void {
    if (language !== 'go' && language !== 'rust') throw new InputError('Choose Go or Rust.');
    if (!this.kept(language)) throw new InputError('Fetch it first.');
    const machine = this.machines.get(machineId);
    if (!machine) throw new InputError('That machine is not on your list any more.');
    this.begin(language, `Sending to ${machine.name}`, async () => {
      const files = this.bundle(language);
      await this.machines.sendPack(machineId, files, (done, total) => { if (done === total || done % 20 === 0) this.step(language, `Sending to ${machine.name}`, done, total); });
      this.db.setSetting(`packs.sent.${machineId}`, { ...this.db.getSetting<Record<string, number>>(`packs.sent.${machineId}`, {}), [language]: Date.now() });
    });
  }

  /** What a machine was sent, for agents that run commands there. */
  words(machineId: string): string {
    const sent = this.sent(machineId);
    return (['go', 'rust'] as const).flatMap((language) => { const kept = this.kept(language); return kept && sent[language] ? [`${language === 'go' ? 'Go modules' : 'Rust crates'} it has without the internet: ${Object.entries(kept.listed).map(([name, version]) => (language === 'go' ? `${name} ${version}` : `${name.replace(/ \+/, ' with ').replaceAll(' +', ', ')} ${version}`)).join('; ')}.`] : []; }).join(' ');
  }

  /** When each language was last sent to a machine. */
  sent(machineId: string): Record<string, number> { return this.db.getSetting(`packs.sent.${machineId}`, {}); }

  async close(): Promise<void> {
    this.stopped.abort();
    await this.working;
  }

  private files(root: string): Array<{ path: string; bytes: number }> {
    return (fs.readdirSync(root, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile()).map((entry) => {
      const full = path.join(entry.parentPath, entry.name);
      return { path: path.relative(root, full).split(path.sep).join('/'), bytes: fs.statSync(full).size };
    }).sort((a, b) => (a.path < b.path ? -1 : 1));
  }

  private async get(url: string, sentOn = false): Promise<Buffer | null> {
    let response: Response;
    try {
      response = await this.fetcher(url, { redirect: 'manual', headers: { 'User-Agent': 'library-fetch' }, signal: AbortSignal.any([this.stopped.signal, AbortSignal.timeout(5 * 60_000)]) });
    } catch (error) {
      if (this.stopped.signal.aborted) throw error;
      throw new InputError(`${new URL(url).host} could not be reached.`);
    }
    if (response.status >= 300 && response.status < 400) {
      // Go's proxy keeps large modules in Google's storage. Nobody has a reason to send us anywhere else.
      const to = response.headers.get('location') ?? '';
      if (sentOn || !url.startsWith(GO_PROXY) || !to.startsWith('https://storage.googleapis.com/proxy-golang-org')) throw new InputError(`${new URL(url).host} sent the app somewhere else, which was not followed.`);
      return this.get(to, true);
    }
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok) throw new InputError(`${new URL(url).host} answered ${response.status}.`);
    const data = Buffer.from(await response.arrayBuffer());
    if (data.length > MAX_BYTES) throw new InputError(`${url} is larger than expected.`);
    return data;
  }

  // ---- Go ----

  private async fetchGo(root: string): Promise<Record<string, string>> {
    const escaped = (text: string) => text.replace(/[A-Z]/g, (letter) => `!${letter.toLowerCase()}`);
    const mods = new Map<string, { data: Buffer; requires: Array<[string, string]> }>();
    const listed: Record<string, string> = {};
    const later = (a: string, b: string) => semver.compare(a, b, { loose: true }) > 0;
    const load = async (module: string, version: string): Promise<void> => {
      const key = `${module}@${version}`;
      if (mods.has(key)) return;
      if (mods.size >= MAX_PACKAGES * 4) throw new InputError('More modules would be needed than the app fetches. Take some off the list.');
      mods.set(key, { data: Buffer.alloc(0), requires: [] });
      const data = await this.get(`${GO_PROXY}${escaped(module)}/@v/${escaped(version)}.mod`);
      if (!data) throw new InputError(`${module} ${version} is not on proxy.golang.org.`);
      mods.set(key, { data, requires: goRequires(data.toString('utf8')) });
    };
    await abreast(this.list('go'), async (module) => {
      const versions = (await this.get(`${GO_PROXY}${escaped(module)}/@v/list`))?.toString('utf8').split('\n').map((one) => one.trim()).filter((one) => semver.valid(one)) ?? [];
      const steady = versions.filter((one) => !semver.prerelease(one)).sort((a, b) => semver.rcompare(a, b));
      let found: string | null = null;
      for (const version of steady.slice(0, 8)) {
        const about = JSON.parse((await this.get(`${GO_PROXY}${escaped(module)}/@v/${escaped(version)}.info`))?.toString('utf8') ?? '{}') as { Time?: string };
        if (oldEnough(about.Time)) { found = version; break; }
      }
      if (!found) throw new InputError(`No version of ${module} was found that is at least ${MIN_AGE_DAYS} days old. Check how it is spelled.`);
      listed[module] = found;
    });
    // All that is asked for, by anything, is looked at.
    let front: Array<[string, string]> = Object.entries(listed);
    while (front.length) {
      const next = new Map<string, [string, string]>();
      await abreast(front, ([module, version]) => load(module, version));
      for (const [module, version] of front) for (const [name, wanted] of mods.get(`${module}@${version}`)!.requires) if (!mods.has(`${name}@${wanted}`)) next.set(`${name}@${wanted}`, [name, wanted]);
      front = [...next.values()];
      this.step('go', 'Working out what they need', mods.size, 0);
    }
    // Of each module Go takes the highest version that anything in the program asks for. A program uses some of the
    // list and not all of it, so that is worked out for each on the list alone: for several together it is one of those.
    const chosen = new Map<string, Set<string>>();
    for (const start of Object.entries(listed)) {
      const highest = new Map<string, string>();
      const seen = new Set<string>();
      const look: Array<[string, string]> = [start];
      for (let one = look.pop(); one; one = look.pop()) {
        const [module, version] = one;
        if (seen.has(`${module}@${version}`)) continue;
        seen.add(`${module}@${version}`);
        const now = highest.get(module);
        if (!now || later(version, now)) highest.set(module, version);
        look.push(...mods.get(`${module}@${version}`)!.requires);
      }
      for (const [module, version] of highest) if (!NOT_NEEDED.test(module)) chosen.set(module, new Set([...(chosen.get(module) ?? []), version]));
    }
    const picked = [...chosen].flatMap(([module, versions]) => [...versions].map((version): [string, string] => [module, version]));
    if (picked.length > MAX_PACKAGES) throw new InputError(`${picked.length} modules would be needed. Take some off the list.`);
    const at = (module: string, name: string) => {
      const file = path.join(root, ...escaped(module).split('/'), '@v', name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      return file;
    };
    for (const [key, { data }] of mods) { const split = key.lastIndexOf('@'); fs.writeFileSync(at(key.slice(0, split), `${escaped(key.slice(split + 1))}.mod`), data); }
    let done = 0;
    for (const [module, versions] of chosen) fs.writeFileSync(at(module, 'list'), `${[...versions].join('\n')}\n`);
    await abreast(picked, async ([module, version]) => {
      const base = `${GO_PROXY}${escaped(module)}/@v/${escaped(version)}`;
      const [zip, info, sums] = await Promise.all([this.get(`${base}.zip`), this.get(`${base}.info`), this.get(`${GO_SUMS}lookup/${escaped(module)}@${escaped(version)}`)]);
      if (!zip || !info || !sums) throw new InputError(`${module} ${version} could not be fetched whole.`);
      const said = new Map(sums.toString('utf8').split('\n').map((line) => line.split(' ')).filter((parts) => parts.length === 3 && parts[0] === module).map((parts) => [parts[1]!, parts[2]!]));
      if (said.get(version) !== goHash([...zipFiles(zip)]) || said.get(`${version}/go.mod`) !== goHash([{ name: 'go.mod', data: mods.get(`${module}@${version}`)!.data }])) throw new InputError(`${module} ${version} is not what sum.golang.org says it should be, so nothing was kept.`);
      fs.writeFileSync(at(module, `${escaped(version)}.zip`), zip);
      fs.writeFileSync(at(module, `${escaped(version)}.info`), info);
      this.step('go', 'Fetching Go modules', done += 1, picked.length);
    });
    return listed;
  }

  // ---- Rust ----

  private async fetchRust(root: string): Promise<Record<string, string>> {
    interface Dep { name: string; package?: string | null; req: string; features: string[]; optional: boolean; default_features: boolean; target: string | null; kind: string | null; registry?: string | null }
    interface Line { name: string; vers: string; deps: Dep[]; cksum: string; features: Record<string, string[]>; features2?: Record<string, string[]> | null; yanked: boolean; pubtime?: string; raw: string }
    const inIndex = (name: string) => { const low = name.toLowerCase(); return low.length <= 2 ? `${low.length}/${low}` : low.length === 3 ? `3/${low[0]}/${low}` : `${low.slice(0, 2)}/${low.slice(2, 4)}/${low}`; };
    const lines = new Map<string, Promise<Line[]>>();
    const versionsOf = (name: string) => {
      let found = lines.get(name);
      if (!found) lines.set(name, found = this.get(`${CRATES_INDEX}${inIndex(name)}`).then((data) => {
        if (!data) throw new InputError(`crates.io has no crate called ${name}.`);
        return data.toString('utf8').split('\n').filter(Boolean).map((raw) => ({ ...JSON.parse(raw) as Omit<Line, 'raw'>, raw })).filter((line) => !line.yanked && semver.valid(line.vers)).sort((a, b) => semver.rcompare(a.vers, b.vers));
      }));
      return found;
    };
    /** Cargo reads a bare "1.2" as ^1.2, and has commas between conditions. */
    const range = (req: string) => req.split(',').map((part) => part.trim()).map((part) => (/^[\d]/.test(part) && !part.includes('*') ? `^${part}` : part.replace(/^=\s*/, '='))).join(' ');
    interface Taken { line: Line; features: Set<string>; done: Set<string> }
    const taken = new Map<string, Taken>();
    const queue: Taken[] = [];
    const want = async (name: string, req: string, features: string[], asIs: boolean): Promise<Taken> => {
      const fits = (await versionsOf(name)).filter((line) => semver.satisfies(line.vers, range(req)) && (semver.prerelease(line.vers) === null || /-/.test(req)));
      const line = fits.find((one) => oldEnough(one.pubtime)) ?? (asIs ? undefined : fits[0]);
      if (!line) throw new InputError(fits.length ? `Every version of ${name} that fits is less than ${MIN_AGE_DAYS} days old.` : `No version of ${name} fits ${req}.`);
      const key = `${line.name} ${line.vers}`;
      let entry = taken.get(key);
      if (!entry) {
        if (taken.size >= MAX_PACKAGES) throw new InputError(`More than ${MAX_PACKAGES} crates would be needed. Take some off the list.`);
        taken.set(key, entry = { line, features: new Set(), done: new Set() });
      }
      const fresh = features.filter((feature) => !entry.features.has(feature));
      for (const feature of fresh) entry.features.add(feature);
      if (fresh.length || !entry.done.size) queue.push(entry);
      return entry;
    };
    const listed: Record<string, string> = {};
    for (const text of this.list('rust')) { const { name, features } = crate(text); listed[text] = (await want(name, '*', ['default', ...features], true)).line.vers; }
    for (let entry = queue.shift(); entry; entry = queue.shift()) {
      const { line, features, done } = entry;
      const all = { ...line.features, ...line.features2 };
      // What the features that are on switch on: others, optional crates, and features of crates.
      const on = new Set<string>();
      const optional = new Set<string>();
      const passed = new Map<string, Set<string>>();
      const visit = (feature: string): void => {
        if (on.has(feature)) return;
        on.add(feature);
        if (!(feature in all) && line.deps.some((dep) => dep.name === feature && dep.optional)) optional.add(feature);
        for (const one of all[feature] ?? []) {
          if (one.startsWith('dep:')) { optional.add(one.slice(4)); continue; }
          const slash = one.indexOf('/');
          if (slash < 0) { visit(one); continue; }
          const weak = one[slash - 1] === '?';
          const dep = one.slice(0, weak ? slash - 1 : slash);
          // A weak one ("dep?/feature") does not switch the crate on, but cargo still wants to find it when it writes a lock file.
          optional.add(dep);
          passed.set(dep, new Set([...(passed.get(dep) ?? []), one.slice(slash + 1)]));
        }
      };
      for (const feature of features) visit(feature);
      for (const dep of line.deps) {
        if (dep.kind === 'dev' || (dep.optional && !optional.has(dep.name))) continue;
        if (dep.registry) throw new InputError(`${line.name} needs ${dep.name} from another registry than crates.io.`);
        const wanted = [...(dep.default_features ? ['default'] : []), ...dep.features, ...(passed.get(dep.name) ?? [])].sort();
        const key = `${dep.package ?? dep.name} ${dep.req} ${wanted.join(',')}`;
        if (done.has(key)) continue;
        done.add(key);
        await want(dep.package ?? dep.name, dep.req, wanted, false);
      }
      done.add('looked at');
      this.step('rust', 'Working out what they need', taken.size, 0);
    }
    const index = new Map<string, string[]>();
    let count = 0;
    await abreast([...taken.values()], async ({ line }) => {
      const data = await this.get(`${CRATES_FILES}${line.name}/${line.name}-${line.vers}.crate`);
      if (!data || crypto.createHash('sha256').update(data).digest('hex') !== line.cksum) throw new InputError(`${line.name} ${line.vers} is not what crates.io says it should be, so nothing was kept.`);
      const file = `${line.name}-${line.vers}.crate`;
      if (!safeName(file)) throw new InputError(`${line.name} has a name that cannot be used.`);
      fs.writeFileSync(path.join(root, file), data);
      index.set(line.name, [...(index.get(line.name) ?? []), line.raw]);
      this.step('rust', 'Fetching crates', count += 1, taken.size);
    });
    for (const [name, raws] of index) {
      const file = path.join(root, 'index', ...inIndex(name).split('/'));
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `${raws.join('\n')}\n`);
    }
    return listed;
  }
}

/** What a go.mod says the module needs. */
export function goRequires(text: string): Array<[string, string]> {
  const found: Array<[string, string]> = [];
  let inside = false;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\/\/.*$/, '').trim();
    if (inside && line === ')') { inside = false; continue; }
    if (/^require\s*\($/.test(line)) { inside = true; continue; }
    const match = /^(?:require\s+)?"?([^\s"]+)"?\s+(v\S+)$/.exec(line);
    if (match && (inside || line.startsWith('require')) && GO_NAME.test(match[1]!)) found.push([match[1]!, match[2]!]);
  }
  return found;
}

/** Go's own checksum of a set of files, as in go.sum. */
export function goHash(files: Array<{ name: string; data: Buffer }>): string {
  const sorted = [...files].sort((a, b) => Buffer.compare(Buffer.from(a.name), Buffer.from(b.name)));
  const total = crypto.createHash('sha256');
  for (const { name, data } of sorted) total.update(`${crypto.createHash('sha256').update(data).digest('hex')}  ${name}\n`);
  return `h1:${total.digest('base64')}`;
}
