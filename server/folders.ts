import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { newId, type Db } from './db.js';
import type { EventHub } from './events.js';
import { isInside, samePath } from './paths.js';
import { InputError } from './providers.js';
import { normalizeRelative, revisionOf } from './workspace.js';

/**
 * Where runs work. The user picks one home folder; a run gets a new folder in
 * it, or works in a designated one: a folder with a name, meant for many runs.
 */

const MAX_NAME_CHARS = 60;
const MAX_NOTE_CHARS = 300;
/** Most files named one by one before a folder is cleared; the rest are counted. */
const MAX_NAMED = 100;

interface WorkspaceRow { id: string; name: string; path: string | null; machine_id: string | null; created_at: number }

interface FolderRow {
  id: string;
  name: string;
  note: string;
  path: string;
  created_at: number;
}

export interface Leftover {
  path: string;
  bytes: number;
  /** `made`: by a program of the run; not text, so there is no copy. `added`: the run never wrote it. `changed`: something else changed it after the run did. */
  why: 'added' | 'changed' | 'made';
}

/** What deleting a run's folder would lose, because the run's records do not have it. */
export interface ClearPlan {
  lost: Leftover[];
  lostCount: number;
  /** Everything in the folder, in bytes. */
  bytes: number;
  /** Files that are safe: the records have them as they are. */
  kept: number;
  /** Stands for exactly these leftovers, so that a file that turns up later is not deleted unseen. */
  token: string;
}

const code = (error: unknown) => (error as NodeJS.ErrnoException).code ?? 'error';

export class Folders {
  constructor(private db: Db, private hub: EventHub, private dataDir: string) {}

  /** Check the folder and return its real path. App state must never sit inside a working folder, or the other way round. */
  check(input: unknown, what = 'working folder'): string {
    const raw = typeof input === 'string' ? input.trim() : '';
    if (!raw) throw new InputError(`Choose a ${what}.`);
    if (!path.isAbsolute(raw)) throw new InputError(`The ${what} must be an absolute path.`);
    let real: string;
    try {
      real = fs.realpathSync.native(raw);
    } catch {
      throw new InputError('That folder does not exist.');
    }
    if (!fs.statSync(real).isDirectory()) throw new InputError('That path is not a folder.');
    if (path.parse(real).root === real) throw new InputError('Choose a folder, not a whole drive.');
    if (isInside(real, this.dataDir) || isInside(this.dataDir, real)) {
      throw new InputError(`The ${what} may not contain, or be inside, the app's own data folder.`);
    }
    return real;
  }

  home(): string | null {
    return this.db.getSetting<string | null>('homeFolder', null);
  }

  setHome(input: unknown): void {
    const home = this.check(input, 'home folder');
    const inTheWay = this.rows().find((folder) => isInside(folder.path, home));
    if (inTheWay) throw new InputError(`That folder is, or is inside, the designated folder "${inTheWay.name}". Choose one around it.`);
    this.db.setSetting('homeFolder', home);
    this.hub.emit('folders');
  }

  // ---- workspaces: where new folders are made, and which machine runs commands for them ----

  private spaces(): WorkspaceRow[] {
    return this.db.all<WorkspaceRow>('SELECT * FROM workspaces ORDER BY path IS NOT NULL, created_at, rowid').map((row) => ({ ...row, path: row.path ?? this.home() }));
  }

  private space(id: unknown): WorkspaceRow {
    const row = this.spaces().find((one) => one.id === String(id));
    if (!row) throw new InputError('That workspace is no longer on the list.');
    return row;
  }

  /** The workspace a folder is in: the innermost, if one is inside another. */
  spaceOf(folder: string): { id: string; name: string; machineId: string | null } | null {
    const around = this.spaces().filter((one) => one.path && isInside(one.path, folder)).sort((a, b) => b.path!.length - a.path!.length)[0];
    return around ? { id: around.id, name: around.name, machineId: around.machine_id } : null;
  }

  private spaceFields(input: { name?: unknown; path?: unknown; machineId?: unknown }, existing?: WorkspaceRow) {
    const name = String(input.name ?? existing?.name ?? '').replace(/\s+/g, ' ').trim();
    if (!name || name.length > MAX_NAME_CHARS) throw new InputError(`Give the workspace a name of up to ${MAX_NAME_CHARS} characters.`);
    const others = this.spaces().filter((one) => one.id !== existing?.id);
    if (others.some((one) => one.name.toLowerCase() === name.toLowerCase())) throw new InputError(`There is already a workspace called "${name}".`);
    const machineId = input.machineId === undefined ? existing?.machine_id ?? null : input.machineId ? String(input.machineId) : null;
    if (machineId && !this.db.get('SELECT 1 FROM machines WHERE id = ?', machineId)) throw new InputError('That machine is not on your list any more.');
    return { name, machineId, others };
  }

  addSpace(input: { name?: unknown; path?: unknown; machineId?: unknown }): string {
    const { name, machineId, others } = this.spaceFields(input);
    const folder = this.check(input.path, 'folder of the workspace');
    const same = others.find((one) => one.path && samePath(one.path, folder));
    if (same) throw new InputError(`That is already the folder of the workspace "${same.name}".`);
    const inTheWay = this.rows().find((one) => isInside(one.path, folder));
    if (inTheWay) throw new InputError(`That folder is, or is inside, the designated folder "${inTheWay.name}". Choose one around it.`);
    const id = newId('space');
    this.db.run('INSERT INTO workspaces (id, name, path, machine_id, created_at) VALUES (?, ?, ?, ?, ?)', id, name, folder, machineId, Date.now());
    this.hub.emit('folders');
    return id;
  }

  /** Its name and its machine. The main one's folder is changed with setHome; another's stays, since runs are in it. */
  changeSpace(id: string, input: { name?: unknown; machineId?: unknown }): void {
    const { name, machineId } = this.spaceFields(input, this.space(id));
    this.db.run('UPDATE workspaces SET name = ?, machine_id = ? WHERE id = ?', name, machineId, id);
    this.hub.emit('folders');
  }

  /** Off the list. Its folder and everything in it stay. */
  removeSpace(id: string): void {
    if (this.space(id).id === 'main') throw new InputError('The first workspace stays. You can rename it, or choose another folder for it.');
    this.db.run('DELETE FROM workspaces WHERE id = ?', id);
    this.hub.emit('folders');
  }

  private realHome(spaceId?: unknown): string {
    if (spaceId !== undefined && spaceId !== 'main') {
      const space = this.space(spaceId);
      try { return this.check(space.path, 'folder of the workspace'); } catch (error) {
        if (error instanceof InputError) throw new InputError(`The workspace "${space.name}" cannot be used. ${error.message}`);
        throw error;
      }
    }
    const home = this.home();
    if (!home) throw new InputError('Choose a home folder first. New folders are made in it.');
    try {
      return this.check(home, 'home folder');
    } catch (error) {
      if (error instanceof InputError) throw new InputError(`The home folder ${home} cannot be used. ${error.message} You can choose another in Settings.`);
      throw error;
    }
  }

  private rows(): FolderRow[] {
    return this.db.all<FolderRow>('SELECT * FROM folders ORDER BY name COLLATE NOCASE');
  }

  private row(id: unknown): FolderRow {
    const row = this.db.get<FolderRow>('SELECT * FROM folders WHERE id = ?', String(id));
    if (!row) throw new InputError('That designated folder is no longer on the list.');
    return row;
  }

  state() {
    const home = this.home();
    const runs = this.db.all<{ folder: string; started_at: number }>('SELECT folder, started_at FROM runs WHERE deleted_at IS NULL');
    return {
      home: home ? { path: home, exists: isDirectory(home) } : null,
      workspaces: this.spaces().map((space) => ({
        id: space.id, name: space.name, path: space.path, exists: space.path !== null && isDirectory(space.path), main: space.id === 'main', machineId: space.machine_id,
        runs: space.path ? runs.filter((run) => this.spaceOf(run.folder)?.id === space.id).length : 0,
      })),
      folders: this.rows().map((folder) => {
        const used = runs.filter((run) => samePath(run.folder, folder.path));
        return { id: folder.id, name: folder.name, note: folder.note, path: folder.path, exists: isDirectory(folder.path), workspaceId: this.spaceOf(folder.path)?.id ?? null, runs: used.length, lastRunAt: used.length ? Math.max(...used.map((run) => run.started_at)) : null };
      }),
    };
  }

  pathOf(id: unknown): string {
    return this.row(id).path;
  }

  /** The designated folder at exactly this path. */
  at(folder: string): { id: string; name: string } | null {
    const row = this.rows().find((candidate) => samePath(candidate.path, folder));
    return row ? { id: row.id, name: row.name } : null;
  }

  /** Put a folder on the list: an existing one by its path, or a new one in the home folder. */
  add(input: { name?: unknown; note?: unknown; path?: unknown }): string {
    const { name, note } = this.words(input);
    const given = typeof input.path === 'string' && input.path.trim() !== '';
    if (given) return this.insert(name, note, this.check(input.path));
    const target = this.placeFor(name);
    try { fs.mkdirSync(target); } catch (error) { throw new InputError(`Could not create the folder: ${code(error)}.`); }
    return this.insert(name, note, target);
  }

  change(id: string, input: { name?: unknown; note?: unknown }): void {
    const row = this.row(id);
    const { name, note } = this.words({ name: input.name ?? row.name, note: input.note ?? row.note }, id);
    this.db.run('UPDATE folders SET name = ?, note = ? WHERE id = ?', name, note, id);
    this.changed();
  }

  /** Take a folder off the list. Nothing on disk changes. */
  remove(id: string): void {
    this.row(id);
    this.db.run('DELETE FROM folders WHERE id = ?', id);
    this.changed();
  }

  /**
   * Designate the folder of a finished run. One the app made for the run is
   * renamed on disk as well, and the run follows it; any other stays put.
   */
  designate(run: { folder: string; own: boolean }, input: { name?: unknown; note?: unknown }): void {
    const { name, note } = this.words(input);
    const folder = this.check(run.folder);
    this.checkNew(folder);
    if (!run.own) {
      this.insert(name, note, folder);
      return;
    }
    if (path.basename(folder) === name) {
      this.insert(name, note, folder);
      return;
    }
    const target = this.placeFor(name, path.dirname(folder));
    try {
      fs.renameSync(folder, target);
    } catch (error) {
      throw new InputError(`The folder could not be renamed (${code(error)}). If a file in it is open, close it and try again.`);
    }
    try {
      this.db.tx(() => {
        for (const other of this.db.all<{ id: string; folder: string }>('SELECT id, folder FROM runs WHERE deleted_at IS NULL')) {
          if (isInside(folder, other.folder)) this.db.run('UPDATE runs SET folder = ? WHERE id = ?', path.join(target, path.relative(folder, other.folder)), other.id);
        }
        for (const other of this.rows()) {
          if (isInside(folder, other.path)) this.db.run('UPDATE folders SET path = ? WHERE id = ?', path.join(target, path.relative(folder, other.path)), other.id);
        }
        this.db.run('INSERT INTO folders (id, name, note, path, created_at) VALUES (?, ?, ?, ?, ?)', newId('folder'), name, note, target, Date.now());
      });
    } catch (error) {
      fs.renameSync(target, folder);
      throw error;
    }
    this.changed();
  }

  /** Make a new folder for a run in the home folder. */
  makeForRun(number: number, spaceId?: unknown): string {
    const home = this.realHome(spaceId);
    for (let copy = 1; copy < 1000; copy += 1) {
      const target = path.join(home, `run-${number}${copy > 1 ? `-${copy}` : ''}`);
      try {
        fs.mkdirSync(target);
        return target;
      } catch (error) {
        if (code(error) !== 'EEXIST') throw new InputError(`Could not create a folder in ${home}: ${code(error)}.`);
      }
    }
    throw new InputError(`Could not find a free name for a new folder in ${home}.`);
  }

  /** The home folder's real path, to check before a run gets a folder in it. */
  forNewRun(spaceId?: unknown): string {
    return this.realHome(spaceId);
  }

  /** The folder itself is there, and not a link in its place. */
  isThere(folder: string): boolean {
    return fs.lstatSync(folder, { throwIfNoEntry: false })?.isDirectory() ?? false;
  }

  /** What would be lost if this run's folder were deleted now. */
  plan(runId: string, folder: string): ClearPlan {
    const written = new Map(this.db.all<{ path: string; last_hash: string | null }>('SELECT path, last_hash FROM file_originals WHERE run_id = ?', runId).map((row) => [row.path, row.last_hash]));
    const made = new Set(this.db.all<{ path: string }>('SELECT DISTINCT path FROM made_files WHERE run_id = ?', runId).map((row) => row.path));
    const lost: Leftover[] = [];
    const seal = crypto.createHash('sha256');
    let kept = 0;
    let bytes = 0;
    const walk = (dir: string, prefix: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch (error) {
        throw new InputError(`${prefix || folder} could not be read (${code(error)}), so nothing was deleted.`);
      }
      for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        const full = path.join(dir, entry.name);
        // Links are deleted as links; what they point to is never looked at or touched.
        const stat = fs.lstatSync(full);
        if (stat.isDirectory()) {
          walk(full, rel);
          continue;
        }
        bytes += stat.size;
        const last = written.get(rel);
        if (last && stat.isFile() && revisionOf(fs.readFileSync(full)) === last) {
          kept += 1;
          continue;
        }
        lost.push({ path: rel, bytes: stat.size, why: written.has(rel) ? 'changed' : made.has(rel) ? 'made' : 'added' });
        seal.update(`${rel}\0${stat.size}\0${stat.mtimeMs}\0`);
      }
    };
    if (this.isThere(folder)) walk(folder, '');
    return { lost: lost.slice(0, MAX_NAMED), lostCount: lost.length, bytes, kept, token: seal.digest('hex') };
  }

  /** Why this run's folder may not be deleted, if it may not. */
  whyNotClear(run: { id: string; folder: string; own: boolean }): string | null {
    if (!run.own) return 'Only a folder the app made for a run can be cleared.';
    const designated = this.rows().find((folder) => isInside(run.folder, folder.path) || isInside(folder.path, run.folder));
    if (designated) return `The designated folder "${designated.name}" is there.`;
    const other = this.db.all<{ id: string; number: number; folder: string; cleared_at: number | null }>('SELECT id, number, folder, cleared_at FROM runs WHERE id != ? AND deleted_at IS NULL', run.id)
      .find((candidate) => !candidate.cleared_at && isInside(run.folder, candidate.folder));
    if (other) return `Run ${other.number} worked in it too.`;
    const home = this.spaces().find((space) => space.path && isInside(run.folder, space.path));
    if (home) return `It is, or contains, the folder of the workspace "${home.name}".`;
    return null;
  }

  /** Delete a run's folder with everything in it. */
  delete(folder: string): void {
    let stat: fs.Stats;
    try {
      stat = fs.lstatSync(folder);
    } catch (error) {
      // Deleted by hand already. Without the folder around it, its drive may just not be connected.
      if (code(error) === 'ENOENT' && isDirectory(path.dirname(folder))) return;
      if (code(error) === 'ENOENT') throw new InputError(`${path.dirname(folder)} cannot be found, so the folder in it was left alone.`);
      throw new InputError(`The folder could not be checked: ${code(error)}.`);
    }
    if (!stat.isDirectory() || !samePath(this.check(folder), folder)) throw new InputError('Something else is at the folder\'s path now, so nothing was deleted.');
    // Renaming first finds out whether anything in it is open, before a single file is gone.
    const aside = `${folder}.clearing-${crypto.randomBytes(4).toString('hex')}`;
    try {
      fs.renameSync(folder, aside);
    } catch (error) {
      throw new InputError(`The folder is in use (${code(error)}), so nothing was deleted. Close what is open in it and try again.`);
    }
    try {
      fs.rmSync(aside, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
    } catch (error) {
      try { fs.renameSync(aside, folder); } catch { throw new InputError(`Some files could not be deleted (${code(error)}). What is left is in ${aside}.`); }
      throw new InputError(`Some files could not be deleted (${code(error)}). Close what is open in the folder and try again.`);
    }
  }

  private words(input: { name?: unknown; note?: unknown }, self?: string): { name: string; note: string } {
    const name = typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : '';
    const note = typeof input.note === 'string' ? input.note.trim() : '';
    if (!name) throw new InputError('Give the folder a name.');
    if (name.length > MAX_NAME_CHARS) throw new InputError(`A name may be at most ${MAX_NAME_CHARS} characters.`);
    if (note.length > MAX_NOTE_CHARS) throw new InputError(`A note may be at most ${MAX_NOTE_CHARS} characters.`);
    if (this.rows().some((row) => row.id !== self && row.name.toLowerCase() === name.toLowerCase())) throw new InputError(`There is already a designated folder called "${name}".`);
    return { name, note };
  }

  /** A free path for a folder with this name. */
  private placeFor(name: string, parent = this.realHome()): string {
    let segments: string[] = [];
    try { segments = normalizeRelative(name); } catch { /* refused below */ }
    if (segments.length !== 1 || segments[0] !== name || name.startsWith('.')) throw new InputError('The folder gets this name on disk, so it cannot contain any of \\ / : * ? " < > | or start or end with a dot.');
    const target = path.join(parent, name);
    if (fs.existsSync(target)) throw new InputError(`There is already a folder called "${name}" in ${parent}.`);
    return target;
  }

  private checkNew(folder: string): void {
    const already = this.at(folder);
    if (already) throw new InputError(`That folder is already designated, as "${already.name}".`);
    if (this.spaces().some((space) => space.path && isInside(folder, space.path))) throw new InputError('That is, or contains, your home folder. Designate a folder inside it.');
  }

  private insert(name: string, note: string, folder: string): string {
    this.checkNew(folder);
    const id = newId('folder');
    this.db.run('INSERT INTO folders (id, name, note, path, created_at) VALUES (?, ?, ?, ?, ?)', id, name, note, folder, Date.now());
    this.changed();
    return id;
  }

  private changed(): void {
    this.hub.emit('folders');
    // A run's page says what its folder is.
    this.hub.emit('runs');
  }
}

function isDirectory(folder: string): boolean {
  try { return fs.statSync(folder).isDirectory(); } catch { return false; }
}
