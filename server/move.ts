import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import zlib from 'node:zlib';
import type { Request } from 'express';
import type { Db } from './db.js';
import { isInside } from './paths.js';
import { InputError, MOVED_LOCAL, onThisComputer } from './providers.js';
import { archiveEnd, fileEnd, fileHeader, tarFiles } from './tar.js';
import { compareVersions } from './updates.js';
import { safeName } from './zip.js';

/**
 * Moving everything to another computer, such as a server: one file that holds
 * the database, the folders runs worked in and the libraries, and that another
 * copy of the app takes in.
 *
 * What belongs to a computer and not to the work stays behind: its password and
 * signed-in devices, and the user's own tools, which are programs at a path on
 * that computer. (Taking them in would also let another device say which
 * programs run here; see `atHere` in app.ts.)
 *
 * A file that is taken in is unpacked and checked beside the data in use, which
 * is only replaced at the next start, before the database is opened. What was
 * there before is kept.
 */

const sqlite = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
type Raw = InstanceType<typeof sqlite.DatabaseSync>;

const FORMAT = 'togetherness-move';
const VERSION = 1;
const DATABASE = 'togetherness.sqlite';
/** In the data folder: what was taken in and waits for the next start. */
const ARRIVED = 'arrived';
const READY = 'ready.json';
const MOVE_TYPE = 'application/gzip';
/** The one request that may carry something else than JSON. Like JSON, no page of another site can send this type without asking first. */
export const isMove = (req: Request) => req.method === 'POST' && req.originalUrl.split('?')[0] === '/api/move' && !!req.is(MOVE_TYPE);

const code = (error: unknown) => (error as NodeJS.ErrnoException).code ?? 'error';

interface Manifest {
  format: string;
  version: number;
  app: string;
  /** Tells how to read the paths in the database. */
  platform: string;
  madeAt: number;
  keys: boolean;
  home: string | null;
  /** The folders that are in the file, under folders/<index>/. */
  folders: string[];
}

export interface MovePlan {
  database: number;
  /** Zero when none were fetched. */
  libraries: number;
  folders: Array<{ id: string; path: string; name: string | null; runs: number[]; files: number; bytes: number; skipped: number }>;
  /** Folders that are on the list or were used by a run and are not there now. */
  missing: string[];
  keys: number;
  /** Keys that name an environment variable, which has to be set on the other computer as well. */
  variables: string[];
  tools: string[];
}

interface Found { rel: string; full: string; stat: fs.Stats }

/** Everything in a folder but links and what npm can fetch again. Those that were left out are counted. */
function walk(root: string): { files: Found[]; skipped: number } {
  const files: Found[] = [];
  let skipped = 0;
  const into = (dir: string, prefix: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      const stat = fs.lstatSync(full);
      if (stat.isDirectory()) {
        if (entry.name === 'node_modules') skipped += 1;
        else into(full, rel);
      } else if (stat.isFile() && safeName(rel)) files.push({ rel, full, stat });
      else skipped += 1;
    }
  };
  into(root, '');
  return { files, skipped };
}

/** The environment variable that a stored key stands for, if it does; see `resolve` in providers.ts. */
const variable = (key: string) => /^\$\{?([A-Za-z_]\w*)\}?$/.exec(key)?.[1] ?? null;
const isFolder = (folder: string) => { try { return fs.statSync(folder).isDirectory(); } catch { return false; } };
const idOf = (folder: string) => crypto.createHash('sha256').update(folder).digest('hex').slice(0, 12);

/** The folders that runs worked in or that are designated, without those inside another. */
function places(db: Db): { there: string[]; missing: string[]; runs: Array<{ number: number; folder: string }>; named: Array<{ name: string; path: string }> } {
  const named = db.all<{ name: string; path: string }>('SELECT name, path FROM folders');
  const runs = db.all<{ number: number; folder: string }>('SELECT number, folder FROM runs WHERE deleted_at IS NULL AND cleared_at IS NULL ORDER BY number');
  const all = [...new Set([...named.map((folder) => folder.path), ...runs.map((run) => run.folder)])];
  const there = all.filter(isFolder);
  return { there: there.filter((folder) => !there.some((other) => other !== folder && isInside(other, folder))).sort(), missing: all.filter((folder) => !there.includes(folder)), runs, named };
}

export function movePlan(db: Db, dataDir: string): MovePlan {
  const { there, missing, runs, named } = places(db);
  const total = (files: Found[]) => files.reduce((sum, file) => sum + file.stat.size, 0);
  const libraries = path.join(dataDir, 'libraries');
  const keys = db.all<{ api_key: string }>('SELECT s.api_key FROM secrets s JOIN connections c ON c.id = s.connection_id WHERE c.deleted_at IS NULL').map((row) => row.api_key);
  return {
    database: db.get<{ bytes: number }>('SELECT page_count * page_size AS bytes FROM pragma_page_count(), pragma_page_size()')!.bytes,
    libraries: isFolder(libraries) ? total(walk(libraries).files) : 0,
    folders: there.map((folder) => {
      let found: ReturnType<typeof walk>;
      try { found = walk(folder); } catch (error) { throw new InputError(`${folder} could not be read (${code(error)}).`); }
      return { id: idOf(folder), path: folder, name: named.find((one) => one.path === folder)?.name ?? null, runs: runs.filter((run) => isInside(folder, run.folder)).map((run) => run.number), files: found.files.length, bytes: total(found.files), skipped: found.skipped };
    }),
    missing,
    keys: keys.length,
    variables: keys.flatMap((key) => variable(key) ?? []),
    tools: db.all<{ name: string }>('SELECT name FROM outside_tools ORDER BY name').map((tool) => tool.name),
  };
}

const tables = (raw: Raw) => new Set((raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as Array<{ name: string }>).map((row) => row.name));

/** A copy of the database without what belongs to this computer alone. */
function copyDatabase(db: Db, target: string, keys: boolean): void {
  db.raw.prepare('VACUUM INTO ?').run(target);
  fs.chmodSync(target, 0o600);
  const copy = new sqlite.DatabaseSync(target);
  try {
    copy.exec("DELETE FROM devices; DELETE FROM settings WHERE key LIKE 'access.%'; DELETE FROM outside_tools; DELETE FROM secrets WHERE connection_id LIKE 'catalog:%'; DELETE FROM search_vectors;");
    if (!keys) copy.exec("DELETE FROM secrets; UPDATE machines SET code = ''");
    // Deleted rows stay in the file until it is rebuilt.
    copy.exec('PRAGMA journal_mode = DELETE; VACUUM');
  } finally { copy.close(); }
}

export interface MoveChoice { keys: boolean; libraries: boolean; /** Ids of folders to leave out. */ without: string[] }

/** Write everything to `out`. Whatever can be refused is refused before the first byte; `begin` is called then. */
export async function sendMove(db: Db, dataDir: string, app: string, choice: MoveChoice, out: Writable, begin: () => void): Promise<void> {
  const work = fs.mkdtempSync(path.join(dataDir, 'moving-'));
  try {
    const folders = places(db).there.filter((folder) => !choice.without.includes(idOf(folder)));
    const parts = folders.map((folder, index) => ({ prefix: `folders/${index}/`, files: walk(folder).files }));
    const libraries = path.join(dataDir, 'libraries');
    if (choice.libraries && isFolder(libraries)) parts.push({ prefix: 'libraries/', files: walk(libraries).files });
    const database = path.join(work, DATABASE);
    copyDatabase(db, database, choice.keys);
    const manifest: Manifest = { format: FORMAT, version: VERSION, app, platform: process.platform, madeAt: Date.now(), keys: choice.keys, home: db.getSetting<string | null>('homeFolder', null), folders };
    async function* archive(): AsyncGenerator<Buffer> {
      const about = Buffer.from(JSON.stringify(manifest), 'utf8');
      yield fileHeader('move.json', about.length, manifest.madeAt);
      yield about;
      yield fileEnd(about.length);
      yield* fileParts(DATABASE, database);
      for (const { prefix, files } of parts) for (const file of files) yield* fileParts(`${prefix}${file.rel}`, file.full);
      yield archiveEnd();
    }
    begin();
    await pipeline(Readable.from(archive(), { objectMode: false }), zlib.createGzip({ level: 6 }), out);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function* fileParts(name: string, full: string): AsyncGenerator<Buffer> {
  const handle = await fs.promises.open(full, 'r');
  try {
    const stat = await handle.stat();
    yield fileHeader(name, stat.size, stat.mtimeMs, process.platform !== 'win32' && (stat.mode & 0o100) !== 0);
    let left = stat.size;
    while (left > 0) {
      const buffer = Buffer.allocUnsafe(Math.min(left, 1024 * 1024));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length);
      // Its length is written already, so there is no way to go on.
      if (!bytesRead) throw new Error(`${full} was changed while it was being read.`);
      left -= bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
    yield fileEnd(stat.size);
  } finally { await handle.close(); }
}

// ---- taking one in ----

export interface Arrival {
  runs: number; agents: number; folders: number; keys: boolean;
  /** Of the connections that came along without a key that works here. */
  needKeys: string[];
  notMoved: string[];
  /** Connections to a program on the old computer, such as Ollama. The connection came along; what it served did not. */
  local: Array<{ connection: string; models: string[]; /** Those of them that are decision models. */ decision: string[] }>;
  from: string;
}


/** The folder that is offered for the files. */
export const suggestedFolder = () => path.join(os.homedir(), 'Togetherness');

/** Check where the folders are to go. It is made if it is not there. */
function targetFolder(input: unknown, dataDir: string): string {
  const wanted = typeof input === 'string' ? input.trim() : '';
  if (!wanted || !path.isAbsolute(wanted)) throw new InputError('Enter the whole path of the folder that the files should go in.');
  if (path.parse(path.resolve(wanted)).root === path.resolve(wanted)) throw new InputError('Choose a folder, not a whole drive.');
  let real: string;
  try {
    fs.mkdirSync(wanted, { recursive: true });
    real = fs.realpathSync.native(wanted);
  } catch (error) { throw new InputError(`That folder could not be made: ${code(error)}.`); }
  if (isInside(real, dataDir) || isInside(dataDir, real)) throw new InputError("The files cannot go in the app's own data folder, or in a folder around it.");
  return real;
}

/**
 * Unpack a move into `into` and the waiting room in the data folder. Nothing in
 * use is touched. If anything is wrong, what was unpacked is removed again.
 */
export async function receiveMove(db: Db, dataDir: string, app: string, source: Readable, input: { into?: unknown }): Promise<Arrival> {
  const into = targetFolder(input.into, dataDir);
  const staging = path.join(dataDir, `arriving-${crypto.randomBytes(4).toString('hex')}`);
  const made: string[] = [];
  const unzip = zlib.createGunzip();
  const cutOff = () => { if (!source.readableEnded) unzip.destroy(new Error('The transfer was cut off.')); };
  source.once('close', cutOff);
  // Not a pipeline: that would hang up on the sender before it can be told what is wrong.
  source.pipe(unzip);
  try {
    fs.mkdirSync(staging, { mode: 0o700 });
    let manifest: Manifest | null = null;
    /** Where each folder in the file goes. */
    let targets: string[] = [];
    let database = false;
    try {
      for await (const file of tarFiles(unzip)) {
        if (!manifest) {
          manifest = file.name === 'move.json' && file.size < 10_000_000 ? await readManifest(file.content, app) : null;
          if (!manifest) throw new InputError('That is not a file made with "Move to another computer".');
          targets = newFolders(manifest, into);
          for (const target of targets) {
            fs.mkdirSync(target);
            made.push(target);
          }
          continue;
        }
        const target = placeFor(file.name, staging, targets);
        if (!target) throw new Error('The file holds something that does not belong in it.');
        database ||= file.name === DATABASE;
        fs.mkdirSync(path.dirname(target), { recursive: true });
        // 'wx': on a computer that ignores capitals, two files may come down to one.
        await pipeline(file.content, fs.createWriteStream(target, { flags: 'wx', mode: file.name === DATABASE ? 0o600 : file.runnable ? 0o777 : 0o666 }));
        fs.utimesSync(target, file.mtimeMs / 1000, file.mtimeMs / 1000);
      }
    } catch (error) {
      if (error instanceof InputError) throw error;
      if (code(error) === 'ENOSPC') throw new InputError('There is not enough room on the disk. Nothing was changed.');
      const why = code(error) === 'Z_DATA_ERROR' || code(error) === 'Z_BUF_ERROR' ? 'The file is damaged or not complete.' : error instanceof Error ? error.message : 'It could not be read.';
      throw new InputError(`Nothing was changed. ${why}`);
    }
    if (!manifest || !database) throw new InputError('Nothing was changed. The file is not complete.');
    const arrival = settle(path.join(staging, DATABASE), manifest, targets, into, db);
    fs.writeFileSync(path.join(staging, READY), JSON.stringify({ at: Date.now() }));
    const waiting = path.join(dataDir, ARRIVED);
    fs.rmSync(waiting, { recursive: true, force: true });
    fs.renameSync(staging, waiting);
    return arrival;
  } catch (error) {
    source.off('close', cutOff);
    source.unpipe(unzip);
    unzip.destroy();
    fs.rmSync(staging, { recursive: true, force: true });
    for (const folder of made) fs.rmSync(folder, { recursive: true, force: true });
    throw error;
  }
}

async function readManifest(content: AsyncGenerator<Buffer>, app: string): Promise<Manifest | null> {
  const parts: Buffer[] = [];
  for await (const part of content) parts.push(part);
  let manifest: Manifest;
  try { manifest = JSON.parse(Buffer.concat(parts).toString('utf8')) as Manifest; } catch { return null; }
  if (manifest?.format !== FORMAT || !Array.isArray(manifest.folders) || !manifest.folders.every((folder) => typeof folder === 'string')) return null;
  if (manifest.version > VERSION || compareVersions(String(manifest.app), app) > 0) throw new InputError(`This was made by version ${manifest.app}, and this copy is ${app}. Update this copy first, then try again.`);
  return manifest;
}

const pathsOf = (manifest: Manifest) => (manifest.platform === 'win32' ? path.win32 : path.posix);

/** `child` seen from `parent`, as the computer it comes from would say it, or null when it is not in there. */
function within(manifest: Manifest, parent: string, child: string): string[] | null {
  const from = pathsOf(manifest);
  const rel = from.relative(parent, child);
  if (rel === '') return [];
  return rel.startsWith('..') || from.isAbsolute(rel) ? null : rel.split(from.sep);
}

/** A free place for each folder: as it was in the home folder, or directly in the new one. */
function newFolders(manifest: Manifest, into: string): string[] {
  const taken = new Set<string>();
  return manifest.folders.map((folder) => {
    const inHome = manifest.home === null ? null : within(manifest, manifest.home, folder);
    // A run may have worked in the home folder itself.
    const own = inHome?.length === 1 ? inHome[0]! : pathsOf(manifest).basename(folder);
    // What one system allows in a name, another may not.
    const name = own.replace(/[\\/:*?"<>|\0]/g, '-').replace(/^\.+|[. ]+$/g, '') || 'folder';
    for (let copy = 1; ; copy += 1) {
      const target = path.join(into, copy === 1 ? name : `${name}-${copy}`);
      if (taken.has(target.toLowerCase()) || fs.existsSync(target)) continue;
      taken.add(target.toLowerCase());
      return target;
    }
  });
}

function placeFor(name: string, staging: string, targets: string[]): string | null {
  if (!safeName(name)) return null;
  if (name === DATABASE) return path.join(staging, DATABASE);
  const [top, ...rest] = name.split('/');
  if (top === 'libraries' && rest.length) return path.join(staging, 'libraries', ...rest);
  const target = top === 'folders' && /^\d+$/.test(rest[0] ?? '') ? targets[Number(rest[0])] : undefined;
  return target && rest.length > 1 ? path.join(target, ...rest.slice(1)) : null;
}

/** Make the database that came along fit this computer: its paths, and who may sign in. */
function settle(file: string, manifest: Manifest, targets: string[], into: string, current: Db): Arrival {
  let raw: Raw | null = null;
  try {
    raw = new sqlite.DatabaseSync(file);
    const known = tables(raw);
    if (!['settings', 'runs', 'agents', 'connections', 'secrets', 'folders'].every((name) => known.has(name)) || (raw.prepare('PRAGMA quick_check').get() as { quick_check: string }).quick_check !== 'ok') throw new Error('incomplete');
  } catch {
    raw?.close();
    throw new InputError('Nothing was changed. The database in the file is damaged.');
  }
  const there = (folder: string): string | null => {
    for (const [index, root] of manifest.folders.entries()) {
      const rel = within(manifest, root, folder);
      if (rel) return path.join(targets[index]!, ...rel);
    }
    return null;
  };
  try {
    raw.exec('BEGIN');
    const all = <T>(sql: string) => raw.prepare(sql).all() as T[];
    const run = (sql: string, ...values: Array<string | number | null>) => raw.prepare(sql).run(...values);
    const notMoved: string[] = [];
    const now = Date.now();
    for (const { id, folder } of all<{ id: string; folder: string }>('SELECT id, folder FROM runs WHERE deleted_at IS NULL AND cleared_at IS NULL')) {
      const target = there(folder);
      if (target) run('UPDATE runs SET folder = ? WHERE id = ?', target, id);
      else {
        // As if it had been cleared: the run's records have the files the team wrote, and make the folder again when it is brought back.
        run('UPDATE runs SET cleared_at = ? WHERE id = ?', now, id);
        notMoved.push(folder);
      }
    }
    for (const { id, path: folder } of all<{ id: string; path: string }>('SELECT id, path FROM folders')) {
      const target = there(folder);
      if (target) run('UPDATE folders SET path = ? WHERE id = ?', target, id);
      else {
        run('DELETE FROM folders WHERE id = ?', id);
        notMoved.push(folder);
      }
    }
    if (known(raw, 'setups')) {
      for (const { id, form } of all<{ id: string; form: string }>('SELECT id, form FROM setups')) {
        const value = JSON.parse(form) as { folder?: string };
        if (value.folder) run('UPDATE setups SET form = ? WHERE id = ?', JSON.stringify({ ...value, folder: there(value.folder) ?? '' }), id);
      }
    }
    const set = (key: string, value: unknown) => run('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, JSON.stringify(value));
    set('homeFolder', into);
    // The first workspace is the folder chosen here. The others get a folder of their own in it, where they were not one that came along.
    if (known(raw, 'workspaces')) {
      for (const space of all<{ id: string; name: string; path: string }>('SELECT id, name, path FROM workspaces WHERE path IS NOT NULL')) {
        const target = there(space.path) ?? path.join(into, space.name.replace(/[\\/:*?"<>|]+/g, '-').replace(/^\.+|\.+$/g, '') || space.id);
        fs.mkdirSync(target, { recursive: true });
        run('UPDATE workspaces SET path = ? WHERE id = ?', target, space.id);
      }
      run('UPDATE machines SET checked_at = NULL, problem = NULL');
    }
    // Whoever could sign in here still can, and nobody else.
    run("DELETE FROM settings WHERE key LIKE 'access.%'");
    for (const { key, value } of current.all<{ key: string; value: string }>("SELECT key, value FROM settings WHERE key LIKE 'access.%'")) run('INSERT INTO settings (key, value) VALUES (?, ?)', key, value);
    if (known(raw, 'devices')) {
      run('DELETE FROM devices');
      for (const device of current.all<{ id: string; token_hash: string; place: string; name: string; created_at: number; last_seen: number }>('SELECT * FROM devices')) run('INSERT INTO devices (id, token_hash, place, name, created_at, last_seen) VALUES (?, ?, ?, ?, ?, ?)', device.id, device.token_hash, device.place, device.name, device.created_at, device.last_seen);
    }
    if (known(raw, 'outside_tools')) run('DELETE FROM outside_tools');
    // What a program on the old computer served is not here. Its connection says so until it has been tested here.
    const own = all<{ id: string; name: string; kind: string; base_url: string | null }>('SELECT id, name, kind, base_url FROM connections WHERE deleted_at IS NULL ORDER BY created_at').filter(onThisComputer);
    const hasDecision = tables(raw).has('models') && all<{ name: string }>("SELECT name FROM pragma_table_info('models')").some((column) => column.name === 'decision');
    const local = own.map((conn) => {
      const models = (raw.prepare(`SELECT model, ${hasDecision ? 'decision' : '0 AS decision'} FROM models WHERE connection_id = ? ORDER BY model`).all(conn.id)) as Array<{ model: string; decision: number }>;
      run('UPDATE connections SET last_test_ok = NULL, last_test_message = NULL, last_test_at = NULL WHERE id = ?', conn.id);
      return { connection: conn.name, models: models.map((row) => row.model), decision: models.filter((row) => row.decision === 1).map((row) => row.model) };
    });
    set(MOVED_LOCAL, own.map((conn) => conn.id));
    raw.exec('COMMIT');
    const count = (sql: string) => all<{ n: number }>(sql)[0]!.n;
    const secrets = new Map(all<{ connection_id: string; api_key: string }>('SELECT connection_id, api_key FROM secrets').map((row) => [row.connection_id, row.api_key]));
    return {
      runs: count('SELECT COUNT(*) AS n FROM runs WHERE deleted_at IS NULL'), agents: count('SELECT COUNT(*) AS n FROM agents WHERE deleted_at IS NULL'), folders: targets.length, keys: manifest.keys,
      needKeys: all<{ id: string; name: string; kind: string }>("SELECT id, name, kind FROM connections WHERE deleted_at IS NULL AND kind = 'managed'").filter((conn) => {
        const key = secrets.get(conn.id);
        const name = key && variable(key);
        return !key || (!!name && !process.env[name]?.trim());
      }).map((conn) => conn.name),
      notMoved: [...new Set(notMoved)], local, from: manifest.platform,
    };
  } finally { raw.close(); }
}

const known = (raw: Raw, table: string) => tables(raw).has(table);

/**
 * Called at the start, before the database is opened: put what was taken in in
 * place of what was here, which is kept beside it. It can be cut off at any
 * point and is finished at the next start.
 */
export function applyArrival(dataDir: string): boolean {
  const arrived = path.join(dataDir, ARRIVED);
  // Left behind by a transfer that was cut off with the app.
  for (const name of fs.readdirSync(dataDir)) if (/^(arriving|moving)-/.test(name)) fs.rmSync(path.join(dataDir, name), { recursive: true, force: true });
  if (!fs.existsSync(path.join(arrived, READY))) return false;
  const { at } = JSON.parse(fs.readFileSync(path.join(arrived, READY), 'utf8')) as { at: number };
  const incoming = path.join(arrived, DATABASE);
  const own = path.join(dataDir, DATABASE);
  if (fs.existsSync(incoming)) {
    const stamp = new Date(at).toISOString().slice(0, 19).replace(/[:T]/g, '-');
    // The log belongs to its database: with another one it would destroy it.
    for (const ending of ['-wal', '-shm', '']) if (fs.existsSync(own + ending)) fs.renameSync(own + ending, `${path.join(dataDir, `before-move-${stamp}.sqlite`)}${ending}`);
    fs.renameSync(incoming, own);
  }
  const libraries = path.join(arrived, 'libraries');
  if (fs.existsSync(libraries)) {
    fs.rmSync(path.join(dataDir, 'libraries'), { recursive: true, force: true });
    fs.renameSync(libraries, path.join(dataDir, 'libraries'));
  }
  fs.rmSync(arrived, { recursive: true, force: true });
  return true;
}

/** Take in the rest of a request that was turned down, so that the sender is still there for the answer. */
export async function drain(source: Readable): Promise<void> {
  if (source.readableEnded || source.destroyed) return;
  await new Promise<void>((resolve) => { source.once('end', resolve).once('close', resolve).resume(); });
}
