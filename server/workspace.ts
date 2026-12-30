import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import type { Db } from './db.js';
import { KEEPABLE_WORDS, keepableType, MAX_MEDIA_BYTES, mediaType, type MediaType } from './media.js';
import { samePath } from './paths.js';

export const DEFAULT_MAX_FILE_BYTES = 512 * 1024;
export const DEFAULT_MAX_LIST_ENTRIES = 500;

/** Adjustable per run; the run controller keeps this object current. */
export interface WorkspaceLimits {
  maxFileBytes: number;
  maxListEntries: number;
}

/** The path is outside what an agent may touch. */
export class BoundaryError extends Error {
  readonly code = 'boundary';
}

/** The file is not what the agent last read. */
export class ConflictError extends Error {
  readonly code = 'conflict';
  constructor(message: string, readonly currentRevision: string | null) {
    super(message);
  }
}

/** A well-formed request that cannot be carried out (missing file, binary file, too large). */
export class FileError extends Error {
  readonly code = 'file';
}

/** A file that is not text was there before the run, so replacing it could not be undone. */
export class NotOursError extends FileError {}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * Turn an agent-supplied path into clean segments, or throw. The same rules
 * apply on every platform so a run behaves the same on Windows and Linux:
 * no absolute paths, drive letters, UNC paths, `..`, alternate data streams,
 * device names, or names Windows would silently rewrite.
 */
export function normalizeRelative(input: unknown): string[] {
  if (typeof input !== 'string' || input.trim() === '') throw new BoundaryError('A relative file path is required.');
  if (input.length > 400) throw new BoundaryError('Path is too long.');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f]/.test(input)) throw new BoundaryError('Path contains control characters.');
  const unified = input.replace(/\\/g, '/');
  if (unified.startsWith('/') || /^[A-Za-z]:/.test(unified) || unified.startsWith('~')) {
    throw new BoundaryError('Use a path relative to the working folder, not an absolute path.');
  }
  const segments: string[] = [];
  for (const segment of unified.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') throw new BoundaryError('Paths may not contain "..".');
    if (/[:<>"|?*]/.test(segment)) throw new BoundaryError(`Path segment "${segment}" contains a character that is not allowed.`);
    if (/[. ]$/.test(segment)) throw new BoundaryError(`Path segment "${segment}" may not end with a dot or space.`);
    if (RESERVED.test(segment)) throw new BoundaryError(`"${segment}" is a reserved device name.`);
    segments.push(segment);
  }
  if (segments.length === 0) throw new BoundaryError('A relative file path is required.');
  return segments;
}

/** Files agents never see or touch even though they are inside the folder. */
export function isHidden(segments: string[]): boolean {
  if (segments.some((segment) => segment.toLowerCase() === '.git')) return true;
  const base = segments[segments.length - 1] ?? '';
  return /^\.env(\..*)?$/i.test(base);
}

export interface Resolved {
  /** Absolute path, with the on-disk spelling for the part that exists. */
  abs: string;
  /** Canonical forward-slash relative path. */
  rel: string;
  exists: boolean;
  isDirectory: boolean;
}

function lstatOrNull(target: string): fs.Stats | null {
  try {
    return fs.lstatSync(target);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new BoundaryError(`Cannot inspect ${path.basename(target)}: ${(error as NodeJS.ErrnoException).code ?? 'error'}.`);
  }
}

/**
 * Resolve a relative path inside `root` (which must already be a real path).
 * Every existing component is checked: a symbolic link, a Windows junction or
 * any other reparse point that sends the path somewhere else is rejected, as
 * is a file with more than one hard link (its content may also live outside
 * the folder).
 */
export function resolveInside(root: string, input: unknown): Resolved {
  const segments = normalizeRelative(input);
  if (isHidden(segments)) throw new BoundaryError('That path is not available to agents.');
  let current = root;
  const canonical: string[] = [];
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i]!;
    const next = path.join(current, segment);
    const stat = lstatOrNull(next);
    if (!stat) {
      const rest = segments.slice(i);
      return { abs: path.join(current, ...rest), rel: [...canonical, ...rest].join('/'), exists: false, isDirectory: false };
    }
    if (stat.isSymbolicLink()) throw new BoundaryError(`"${segment}" is a link; linked paths are outside the working folder boundary.`);
    const last = i === segments.length - 1;
    if (!last && !stat.isDirectory()) throw new BoundaryError(`"${segment}" is not a folder.`);
    if (last && !stat.isDirectory() && !stat.isFile()) throw new BoundaryError(`"${segment}" is not a regular file.`);
    if (last && stat.isFile() && stat.nlink > 1) throw new BoundaryError(`"${segment}" has more than one hard link; it may also exist outside the working folder.`);
    // realpath catches what lstat does not report as a link: other reparse
    // points, 8.3 short names, and case aliases. It must land on the very path
    // we walked to.
    let real: string;
    try {
      real = fs.realpathSync.native(next);
    } catch {
      throw new BoundaryError(`"${segment}" could not be resolved.`);
    }
    if (!samePath(real, next)) throw new BoundaryError(`"${segment}" resolves outside the path it appears at.`);
    current = real;
    canonical.push(path.basename(real));
    if (last) return { abs: real, rel: canonical.join('/'), exists: true, isDirectory: stat.isDirectory() };
  }
  throw new BoundaryError('A relative file path is required.');
}

export function revisionOf(bytes: Buffer | string): string {
  return crypto.createHash('sha256').update(bytes).digest('hex').slice(0, 16);
}

function decodeText(bytes: Buffer, label: string): string {
  if (bytes.includes(0)) throw new FileError(`${label} is not a text file.`);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new FileError(`${label} is not UTF-8 text.`);
  }
}

export interface ListedFile {
  path: string;
  bytes: number;
  revision: string | null;
}

/** `revise` gives each file its revision. Left out, that is the hash of what is in it, unless it is too large. */
export function listFiles(root: string, limits: WorkspaceLimits = { maxFileBytes: DEFAULT_MAX_FILE_BYTES, maxListEntries: DEFAULT_MAX_LIST_ENTRIES }, revise?: (stat: fs.Stats) => string): { files: ListedFile[]; truncated: boolean; skipped: string[] } {
  const files: ListedFile[] = [];
  const skipped: string[] = [];
  let truncated = false;
  const walk = (dir: string, prefix: string[]): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      const segments = [...prefix, entry.name];
      const rel = segments.join('/');
      if (isHidden(segments)) continue;
      if (entry.isSymbolicLink()) {
        skipped.push(`${rel} (link)`);
        continue;
      }
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules') {
          skipped.push(`${rel}/ (not listed)`);
          continue;
        }
        // A junction can report as a directory through readdir on some
        // setups; lstat is the authority.
        const stat = lstatOrNull(full);
        if (!stat || stat.isSymbolicLink()) {
          skipped.push(`${rel} (link)`);
          continue;
        }
        walk(full, segments);
      } else if (entry.isFile()) {
        if (files.length >= limits.maxListEntries) {
          truncated = true;
          return;
        }
        const stat = lstatOrNull(full);
        if (!stat || stat.nlink > 1) {
          skipped.push(`${rel} (hard link)`);
          continue;
        }
        let revision: string | null = null;
        if (revise) revision = revise(stat);
        else if (stat.size <= limits.maxFileBytes) {
          try { revision = revisionOf(fs.readFileSync(full)); } catch { revision = null; }
        }
        files.push({ path: rel, bytes: stat.size, revision });
      }
    }
  };
  walk(root, []);
  return { files, truncated, skipped };
}

export function readText(root: string, input: unknown, maxBytes = DEFAULT_MAX_FILE_BYTES): { path: string; content: string; revision: string; bytes: number } {
  const resolved = resolveInside(root, input);
  if (!resolved.exists) throw new FileError(`No file at ${resolved.rel}.`);
  if (resolved.isDirectory) throw new FileError(`${resolved.rel} is a folder; use list_files.`);
  const size = fs.statSync(resolved.abs).size;
  const hint = () => (mediaType(head(resolved.abs)) ? ' Use read_media to open it.' : '');
  if (size > maxBytes) throw new FileError(`${resolved.rel} is ${size} bytes; files over ${maxBytes} bytes cannot be read.${hint()}`);
  const bytes = fs.readFileSync(resolved.abs);
  if (!isText(bytes)) throw new FileError(`${resolved.rel} is not a text file.${hint()}`);
  return { path: resolved.rel, content: decodeText(bytes, resolved.rel), revision: revisionOf(bytes), bytes: bytes.length };
}

/** The first bytes of a file, enough to tell its kind. */
function head(file: string): Buffer {
  const start = Buffer.alloc(64);
  const handle = fs.openSync(file, 'r');
  try { return start.subarray(0, fs.readSync(handle, start, 0, start.length, 0)); } finally { fs.closeSync(handle); }
}

function isText(bytes: Buffer): boolean {
  try {
    decodeText(bytes, '');
    return true;
  } catch {
    return false;
  }
}

/** A picture, PDF, sound or video from the folder, as it is. */
export function readMedia(root: string, input: unknown): { path: string; type: MediaType; data: Buffer } {
  const resolved = resolveInside(root, input);
  if (!resolved.exists) throw new FileError(`No file at ${resolved.rel}.`);
  if (resolved.isDirectory) throw new FileError(`${resolved.rel} is a folder; use list_files.`);
  const type = mediaType(head(resolved.abs));
  if (!type) throw new FileError(`${resolved.rel} is not a PDF, picture, sound or video of a kind that can be opened: PDF, PNG, JPEG, GIF, WebP, MP3, WAV, OGG, FLAC, M4A, MP4, MOV or WebM. Use read_file for text.`);
  const size = fs.statSync(resolved.abs).size;
  const most = MAX_MEDIA_BYTES[type.kind];
  if (size > most) throw new FileError(`${resolved.rel} is ${(size / 1024 / 1024).toFixed(1)} MB; the most that can be opened is ${most / 1024 / 1024} MB.`);
  return { path: resolved.rel, type, data: fs.readFileSync(resolved.abs) };
}

/** The most text that is looked through for the name of one file. */
const MAX_MENTION_BYTES = 30 * 1024 * 1024;

const MAX_MATCHES = 100;
const MAX_MATCH_CHARS = 240;
/** For a whole search. A pattern can be written so that it takes forever on the wrong line. */
const SEARCH_MS = 1000;

export interface SearchRequest { query: string; regex: boolean; matchCase: boolean; path?: string }
export interface SearchResult { matches: Array<{ path: string; line: number; text: string }>; files: number; more: boolean; notSearched: string[] }

/** Runs where it can be stopped: the pattern comes from an agent, and this is the thread the whole app runs on. */
const MATCHER = new vm.Script(`(() => {
  const pattern = new RegExp(source, flags);
  const found = [];
  const lines = content.split(/\\r?\\n/);
  for (let i = 0; i < lines.length && found.length < most; i += 1) {
    const at = lines[i].search(pattern);
    if (at >= 0) found.push([i + 1, at]);
  }
  return JSON.stringify(found);
})()`);

/** Search the text files in the folder, or in one folder or file of it, line by line. */
export function searchFiles(root: string, request: SearchRequest, limits: WorkspaceLimits, hides?: (path: string) => boolean): SearchResult {
  const source = request.regex ? request.query : request.query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const flags = request.matchCase ? '' : 'i';
  try {
    new RegExp(source, flags);
  } catch (error) {
    throw new FileError(`That is not a valid regular expression: ${error instanceof Error ? error.message : 'unknown error'}`);
  }
  const listing = listFiles(root, limits);
  let within: string | null = null;
  if (request.path !== undefined && !/^\.?[\\/]?$/.test(request.path.trim())) {
    const target = resolveInside(root, request.path);
    if (!target.exists) throw new FileError(`Nothing at ${target.rel}.`);
    within = target.rel;
  }
  const result: SearchResult = { matches: [], files: 0, more: false, notSearched: [] };
  if (listing.truncated) result.notSearched.push('files past the most that list_files shows');
  const deadline = Date.now() + SEARCH_MS;
  for (const file of listing.files) {
    if (within !== null && file.path !== within && !file.path.startsWith(`${within}/`)) continue;
    if (hides?.(file.path)) {
      result.notSearched.push(`${file.path} (blocked for you)`);
      continue;
    }
    if (file.bytes > limits.maxFileBytes) {
      result.notSearched.push(`${file.path} (too large)`);
      continue;
    }
    let content: string;
    try { content = readText(root, file.path, limits.maxFileBytes).content; } catch { continue; }
    let found: Array<[number, number]>;
    try {
      const left = deadline - Date.now();
      if (left < 1) throw new Error('late');
      found = JSON.parse(MATCHER.runInNewContext({ source, flags, content, most: MAX_MATCHES + 1 - result.matches.length }, { timeout: left })) as Array<[number, number]>;
    } catch {
      throw new FileError(`The search took too long and was stopped at ${file.path}. Use a simpler expression, or name a path.`);
    }
    result.files += 1;
    const lines = content.split(/\r?\n/);
    for (const [line, at] of found) {
      const text = lines[line - 1]!;
      const from = text.length > MAX_MATCH_CHARS ? Math.max(0, at - 60) : 0;
      result.matches.push({ path: file.path, line, text: `${from ? '…' : ''}${text.slice(from, from + MAX_MATCH_CHARS)}${from + MAX_MATCH_CHARS < text.length ? '…' : ''}` });
    }
    if (result.matches.length > MAX_MATCHES) {
      result.matches.length = MAX_MATCHES;
      result.more = true;
      break;
    }
  }
  return result;
}

export interface Author {
  id: string;
  name: string;
}

export interface WriteResult {
  path: string;
  revision: string;
  created: boolean;
  unchanged: boolean;
  bytes: number;
}

export interface TextEdit {
  old_text: string;
  new_text: string;
  replace_all?: boolean;
}

export interface RestoreResult {
  path: string;
  status: 'restored' | 'removed' | 'conflict' | 'already' | 'error';
  detail?: string;
}

/** One recorded change, without the file's content. */
export interface FileChange {
  id: number;
  path: string;
  agent_id: string;
  agent_name: string;
  op: 'create' | 'write' | 'edit' | 'delete';
  rev_after: string;
  /** For a move, which is recorded as a deletion and a creation: the path at the other end. */
  moved: string | null;
}

/** A file that is not text, made by a program. */
export interface MadeFile { id: number; path: string; agent_id: string; agent_name: string; op: 'made' | 'deleted'; type: string; bytes: number; revision: string; ts: number }

export type Kept = { path: string; revision: string; bytes: number; text: boolean; unchanged: boolean };

/** One version of a file, for compare_versions. */
export interface FileVersion { revision: string | null; by: string | null; what: string; at: number | null }

interface OriginalRow {
  path: string;
  existed: number;
  content: string | null;
  hash: string | null;
  last_hash: string | null;
  restored_at: number | null;
}

/**
 * The working folder as one run sees it. Commits are fully synchronous, so
 * writes land one at a time and a revision check cannot be overtaken by
 * another agent's write.
 */
export class Workspace {
  constructor(
    private db: Db,
    readonly runId: string,
    readonly root: string,
    readonly limits: WorkspaceLimits = { maxFileBytes: DEFAULT_MAX_FILE_BYTES, maxListEntries: DEFAULT_MAX_LIST_ENTRIES },
  ) {}

  list() {
    const listing = listFiles(this.root, this.limits);
    // Larger files are not read for a list, but those that programs made have their revision on record.
    const made = new Map(this.made().map((file) => [file.path, file]));
    for (const file of listing.files) if (file.revision === null && made.get(file.path)?.bytes === file.bytes) file.revision = made.get(file.path)!.revision;
    return listing;
  }

  // ---- files that are not text ----

  /** The files that programs made in this run and that are not text, as they were last made. */
  made(): MadeFile[] {
    return this.db.all<MadeFile>("SELECT * FROM made_files WHERE id IN (SELECT MAX(id) FROM made_files WHERE run_id = ? GROUP BY path) AND op = 'made' ORDER BY path", this.runId);
  }

  madeAfter(id: number): MadeFile[] {
    return this.db.all<MadeFile>('SELECT * FROM made_files WHERE run_id = ? AND id > ? ORDER BY id', this.runId, id);
  }

  lastMadeId(): number {
    return this.db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM made_files WHERE run_id = ?', this.runId)?.id ?? 0;
  }

  /** Differs whenever the run has changed any file. */
  changeStamp(): string {
    return `${this.lastChangeId()}/${this.lastMadeId()}`;
  }

  /** A made file's content, if it is still what the program left. */
  madeContent(file: MadeFile): Buffer | null {
    const state = this.currentState(file.path);
    return state.ok && state.exists && state.hash === file.revision ? fs.readFileSync(state.abs) : null;
  }

  /** The clean path and the revision of whatever is there, for `keep` to compare with later. */
  /** A file as it is, whatever it holds. */
  bytes(input: unknown): Buffer {
    const resolved = resolveInside(this.root, input);
    if (!resolved.exists || resolved.isDirectory) throw new FileError(`There is no file ${resolved.rel}.`);
    if (fs.statSync(resolved.abs).size > 25 * 1024 * 1024) throw new FileError(`${resolved.rel} is larger than 25 MB.`);
    return fs.readFileSync(resolved.abs);
  }

  before(input: unknown): { path: string; revision: string | null } {
    const resolved = resolveInside(this.root, input);
    if (resolved.isDirectory) throw new FileError(`${resolved.rel} is a folder.`);
    return { path: resolved.rel, revision: resolved.exists ? revisionOf(fs.readFileSync(resolved.abs)) : null };
  }

  /**
   * Put a file that a program made into the working folder. `seen` is what was
   * there when the program started, so that nothing newer is replaced. Text goes
   * through the run's records like any other change. The rest is not recorded,
   * so it may only replace what a program of this run made: anything else could
   * not be brought back. `endings` are further kinds the user allows, by name alone.
   */
  keep(author: Author, input: string, data: Buffer, seen: string | null, endings: string[] = []): Kept {
    if (isText(data)) {
      const result = this.commit(author, input, 'write', seen, () => data.toString('utf8'));
      return { path: result.path, revision: result.revision, bytes: result.bytes, text: true, unchanged: result.unchanged };
    }
    const resolved = resolveInside(this.root, input);
    if (resolved.isDirectory) throw new FileError(`${resolved.rel} is a folder.`);
    const type = keepableType(resolved.rel, data) ?? (endings.some((ending) => resolved.rel.toLowerCase().endsWith(ending)) ? 'application/octet-stream' : null);
    if (!type) throw new FileError(`${resolved.rel} is not of a kind that can be kept, or its name has another ending than its content. These can: ${KEEPABLE_WORDS}.`);
    const now = resolved.exists ? revisionOf(fs.readFileSync(resolved.abs)) : null;
    const revision = revisionOf(data);
    if (now !== seen) throw new ConflictError(`${resolved.rel} was changed by someone else while the program ran.`, now);
    if (this.db.get('SELECT 1 FROM file_originals WHERE run_id = ? AND path = ?', this.runId, resolved.rel)) throw new FileError(`${resolved.rel} has been a text file in this run. Use another name.`);
    if (now !== null && !this.made().some((file) => file.path === resolved.rel && file.revision === now)) throw new NotOursError(`${resolved.rel} already exists and was not made by a program in this run, so it could not be brought back. Use another name.`);
    if (now === revision) return { path: resolved.rel, revision, bytes: data.length, text: false, unchanged: true };
    fs.mkdirSync(path.dirname(resolved.abs), { recursive: true });
    fs.writeFileSync(resolved.abs, data);
    this.recordMade(author, resolved.rel, 'made', type, data.length, revision);
    return { path: resolved.rel, revision, bytes: data.length, text: false, unchanged: false };
  }

  private recordMade(author: Author, rel: string, op: MadeFile['op'], type: string, bytes: number, revision: string): void {
    this.db.run('INSERT INTO made_files (run_id, path, agent_id, agent_name, op, type, bytes, revision, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', this.runId, rel, author.id, author.name, op, type, bytes, revision, Date.now());
  }

  read(input: unknown) {
    return readText(this.root, input, this.limits.maxFileBytes);
  }

  /**
   * Delete a file. Like an update, it needs the revision the agent last read,
   * so a teammate's newer version is never deleted by accident. The content is
   * kept in the run's records and can be restored.
   */
  delete(author: Author, input: unknown, baseRevision: unknown): { path: string; deleted: true } {
    const base = typeof baseRevision === 'string' && baseRevision.trim() ? baseRevision.trim() : null;
    if (!base) throw new FileError('base_revision is required: read the file before deleting it.');
    const resolved = resolveInside(this.root, input);
    if (!resolved.exists) throw new ConflictError(`${resolved.rel} no longer exists.`, null);
    if (resolved.isDirectory) throw new FileError(`${resolved.rel} is a folder; only files can be deleted.`);
    const bytes = fs.readFileSync(resolved.abs);
    const made = this.made().find((file) => file.path === resolved.rel && file.revision === revisionOf(bytes));
    if (made) {
      if (base !== made.revision) throw new ConflictError(`${resolved.rel} changed since revision ${base}.`, made.revision);
      fs.unlinkSync(resolved.abs);
      this.recordMade(author, resolved.rel, 'deleted', made.type, 0, '');
      return { path: resolved.rel, deleted: true };
    }
    if (bytes.length > this.limits.maxFileBytes) throw new FileError(`${resolved.rel} is too large to delete from here.`);
    const before = decodeText(bytes, resolved.rel);
    const beforeRevision = revisionOf(bytes);
    if (base !== beforeRevision) throw new ConflictError(`${resolved.rel} changed since revision ${base}. Read it again and decide how to proceed.`, beforeRevision);
    const known = this.db.get<OriginalRow>('SELECT * FROM file_originals WHERE run_id = ? AND path = ?', this.runId, resolved.rel);
    fs.unlinkSync(resolved.abs);
    this.db.tx(() => {
      // A NULL last_hash records that the run's last action on this path was to delete it.
      if (!known) {
        this.db.run('INSERT INTO file_originals (run_id, path, existed, content, hash, last_hash) VALUES (?, ?, 1, ?, ?, NULL)', this.runId, resolved.rel, before, beforeRevision);
      } else {
        this.db.run('UPDATE file_originals SET last_hash = NULL, restored_at = NULL WHERE run_id = ? AND path = ?', this.runId, resolved.rel);
      }
      this.db.run(
        "INSERT INTO file_changes (run_id, path, agent_id, agent_name, op, rev_before, rev_after, before, after, ts) VALUES (?, ?, ?, ?, 'delete', ?, '', ?, '', ?)",
        this.runId, resolved.rel, author.id, author.name, beforeRevision, before, Date.now(),
      );
    });
    return { path: resolved.rel, deleted: true };
  }

  search(request: SearchRequest, hides?: (path: string) => boolean): SearchResult {
    return searchFiles(this.root, request, this.limits, hides);
  }

  media(input: unknown) {
    return readMedia(this.root, input);
  }

  /**
   * Move or rename a file. Recorded as a deletion and a creation that name each
   * other, so that history, restoring and exports need nothing new. Only text
   * files, because those records hold text.
   */
  move(author: Author, input: unknown, destination: unknown, baseRevision: unknown): { from: string; to: string; revision: string } {
    const base = typeof baseRevision === 'string' && baseRevision.trim() ? baseRevision.trim() : null;
    if (!base) throw new FileError('base_revision is required: pass the revision from read_file or list_files.');
    const source = resolveInside(this.root, input);
    if (!source.exists) throw new ConflictError(`${source.rel} no longer exists.`, null);
    if (source.isDirectory) throw new FileError(`${source.rel} is a folder; only files can be moved.`);
    const target = resolveInside(this.root, destination);
    if (target.exists) throw new FileError(`${target.rel} already exists. Nothing was moved.`);
    const bytes = fs.readFileSync(source.abs);
    if (bytes.length > this.limits.maxFileBytes) throw new FileError(`${source.rel} is too large to move from here.`);
    const content = decodeText(bytes, source.rel);
    const revision = revisionOf(bytes);
    if (base !== revision) throw new ConflictError(`${source.rel} changed since revision ${base}. Read it again and decide how to proceed.`, revision);
    fs.mkdirSync(path.dirname(target.abs), { recursive: true });
    fs.renameSync(source.abs, target.abs);
    const known = (rel: string) => !!this.db.get('SELECT 1 FROM file_originals WHERE run_id = ? AND path = ?', this.runId, rel);
    this.db.tx(() => {
      if (known(source.rel)) this.db.run('UPDATE file_originals SET last_hash = NULL, restored_at = NULL WHERE run_id = ? AND path = ?', this.runId, source.rel);
      else this.db.run('INSERT INTO file_originals (run_id, path, existed, content, hash, last_hash) VALUES (?, ?, 1, ?, ?, NULL)', this.runId, source.rel, content, revision);
      if (known(target.rel)) this.db.run('UPDATE file_originals SET last_hash = ?, restored_at = NULL WHERE run_id = ? AND path = ?', revision, this.runId, target.rel);
      else this.db.run('INSERT INTO file_originals (run_id, path, existed, content, hash, last_hash) VALUES (?, ?, 0, NULL, NULL, ?)', this.runId, target.rel, revision);
      const now = Date.now();
      this.db.run("INSERT INTO file_changes (run_id, path, agent_id, agent_name, op, rev_before, rev_after, before, after, ts, moved) VALUES (?, ?, ?, ?, 'delete', ?, '', ?, '', ?, ?)",
        this.runId, source.rel, author.id, author.name, revision, content, now, target.rel);
      this.db.run("INSERT INTO file_changes (run_id, path, agent_id, agent_name, op, rev_before, rev_after, before, after, ts, moved) VALUES (?, ?, ?, ?, 'create', NULL, ?, NULL, ?, ?, ?)",
        this.runId, target.rel, author.id, author.name, revision, content, now, source.rel);
    });
    return { from: source.rel, to: target.rel, revision };
  }

  /** Every version of a file this run has on record, oldest first. The file need not exist any more. */
  versions(input: unknown): { path: string; versions: FileVersion[] } {
    const { rel } = resolveInside(this.root, input);
    const original = this.db.get<OriginalRow>('SELECT * FROM file_originals WHERE run_id = ? AND path = ?', this.runId, rel);
    const changes = this.db.all<FileChange & { ts: number }>('SELECT id, path, agent_id, agent_name, op, rev_after, moved, ts FROM file_changes WHERE run_id = ? AND path = ? ORDER BY id', this.runId, rel);
    const verbs = { create: 'created', write: 'rewrote', edit: 'edited', delete: 'deleted' };
    const versions: FileVersion[] = original?.existed ? [{ revision: original.hash, by: null, what: 'before the run', at: null }] : [];
    for (const change of changes) {
      versions.push({ revision: change.rev_after || null, by: change.agent_name, what: change.moved ? (change.op === 'delete' ? `moved to ${change.moved}` : `moved from ${change.moved}`) : verbs[change.op], at: change.ts });
    }
    const state = this.currentState(rel);
    if (state.ok && state.exists && state.hash !== (versions.at(-1)?.revision ?? null)) versions.push({ revision: state.hash, by: null, what: changes.length ? 'changed outside the run' : 'as it is; not changed in this run', at: null });
    return { path: rel, versions };
  }

  /** A file at a revision, from the disk or the run's records. */
  textAt(rel: string, revision: string): string {
    try {
      const current = this.read(rel);
      if (current.revision === revision) return current.content;
    } catch (error) {
      if (!(error instanceof FileError)) throw error;
    }
    const recorded = this.contentAt(rel, revision);
    if (recorded === null) throw new FileError(`There is no revision ${revision} of ${rel} on record. Leave out from and to for a list.`);
    return recorded;
  }

  write(author: Author, input: unknown, content: unknown, baseRevision: unknown): WriteResult {
    if (typeof content !== 'string') throw new FileError('content must be a string.');
    return this.commit(author, input, 'write', baseRevision, () => content);
  }

  edit(author: Author, input: unknown, baseRevision: unknown, edits: unknown): WriteResult {
    if (!Array.isArray(edits) || edits.length === 0) throw new FileError('edits must be a non-empty list.');
    if (typeof baseRevision !== 'string' || !baseRevision) throw new FileError('base_revision is required: read the file first.');
    return this.commit(author, input, 'edit', baseRevision, (current) => {
      if (current === null) throw new FileError('edit_file needs an existing file; use write_file to create one.');
      let text = current;
      for (const [index, raw] of (edits as TextEdit[]).entries()) {
        if (!raw || typeof raw.old_text !== 'string' || typeof raw.new_text !== 'string' || raw.old_text === '') {
          throw new FileError(`Edit ${index + 1} needs a non-empty old_text and a new_text.`);
        }
        const count = text.split(raw.old_text).length - 1;
        if (count === 0) throw new FileError(`Edit ${index + 1}: old_text was not found in the file. Nothing was changed.`);
        if (count > 1 && !raw.replace_all) {
          throw new FileError(`Edit ${index + 1}: old_text appears ${count} times. Add surrounding text to make it unique, or set replace_all. Nothing was changed.`);
        }
        text = raw.replace_all ? text.split(raw.old_text).join(raw.new_text) : text.replace(raw.old_text, () => raw.new_text);
      }
      return text;
    });
  }

  private commit(author: Author, input: unknown, op: 'write' | 'edit', baseRevision: unknown, produce: (current: string | null) => string): WriteResult {
    const base = typeof baseRevision === 'string' && baseRevision.trim() ? baseRevision.trim() : null;
    const resolved = resolveInside(this.root, input);
    if (resolved.isDirectory) throw new FileError(`${resolved.rel} is a folder.`);

    let before: string | null = null;
    let beforeRevision: string | null = null;
    if (resolved.exists) {
      const bytes = fs.readFileSync(resolved.abs);
      if (bytes.length > this.limits.maxFileBytes) throw new FileError(`${resolved.rel} is too large to edit.`);
      before = decodeText(bytes, resolved.rel);
      beforeRevision = revisionOf(bytes);
      if (!base) throw new ConflictError(`${resolved.rel} already exists. Read it and pass its revision as base_revision.`, beforeRevision);
      if (base !== beforeRevision) throw new ConflictError(`${resolved.rel} changed since revision ${base}. Read it again and decide how to proceed.`, beforeRevision);
    } else if (base) {
      throw new ConflictError(`${resolved.rel} no longer exists. Omit base_revision to create it.`, null);
    }

    const after = produce(before);
    // It could not be read, changed or deleted afterwards, so it is refused before anything is written.
    if (after.includes('\0')) throw new FileError(`${resolved.rel} was not written: the content has a null character in it, and a text file cannot.`);
    const afterBytes = Buffer.from(after, 'utf8');
    if (afterBytes.length > this.limits.maxFileBytes) throw new FileError(`Content is ${afterBytes.length} bytes; the limit is ${this.limits.maxFileBytes}.`);
    const afterRevision = revisionOf(afterBytes);
    if (before !== null && afterRevision === beforeRevision) {
      return { path: resolved.rel, revision: afterRevision, created: false, unchanged: true, bytes: afterBytes.length };
    }

    if (!resolved.exists) fs.mkdirSync(path.dirname(resolved.abs), { recursive: true });
    const known = this.db.get<OriginalRow>('SELECT * FROM file_originals WHERE run_id = ? AND path = ?', this.runId, resolved.rel);
    fs.writeFileSync(resolved.abs, afterBytes);
    this.db.tx(() => {
      if (!known) {
        this.db.run(
          'INSERT INTO file_originals (run_id, path, existed, content, hash, last_hash) VALUES (?, ?, ?, ?, ?, ?)',
          this.runId, resolved.rel, before === null ? 0 : 1, before, beforeRevision, afterRevision,
        );
      } else {
        this.db.run('UPDATE file_originals SET last_hash = ?, restored_at = NULL WHERE run_id = ? AND path = ?', afterRevision, this.runId, resolved.rel);
      }
      this.db.run(
        'INSERT INTO file_changes (run_id, path, agent_id, agent_name, op, rev_before, rev_after, before, after, ts) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        this.runId, resolved.rel, author.id, author.name, before === null ? 'create' : op, beforeRevision, afterRevision, before, after, Date.now(),
      );
    });
    return { path: resolved.rel, revision: afterRevision, created: before === null, unchanged: false, bytes: afterBytes.length };
  }

  /** Current on-disk state of a tracked path, without trusting it to still be inside the boundary. */
  private currentState(rel: string): { ok: true; exists: boolean; hash: string | null; abs: string } | { ok: false; detail: string } {
    try {
      const resolved = resolveInside(this.root, rel);
      if (!resolved.exists) return { ok: true, exists: false, hash: null, abs: resolved.abs };
      if (resolved.isDirectory) return { ok: false, detail: 'A folder now exists at this path.' };
      return { ok: true, exists: true, hash: revisionOf(fs.readFileSync(resolved.abs)), abs: resolved.abs };
    } catch (error) {
      return { ok: false, detail: error instanceof Error ? error.message : 'Path could not be checked.' };
    }
  }

  /** Changes made in this run after the given one, oldest first. */
  /** Whether this file first came into the folder after that moment, through this run. */
  madeSince(path: string, at: number): boolean {
    if (this.db.get<{ existed: number }>('SELECT existed FROM file_originals WHERE run_id = ? AND path = ?', this.runId, path)?.existed) return false;
    const first = this.db.get<{ ts: number | null }>('SELECT MIN(ts) AS ts FROM (SELECT ts FROM file_changes WHERE run_id = ? AND path = ? UNION ALL SELECT ts FROM made_files WHERE run_id = ? AND path = ?)', this.runId, path, this.runId, path)?.ts;
    return first !== undefined && first !== null && first > at;
  }

  /** Whether any text file but `except` has these words in it, in any case. Null when there is too much to look through. */
  mentions(words: string, except: string): boolean | null {
    const listing = listFiles(this.root, this.limits, () => '');
    if (listing.truncated || listing.files.reduce((sum, file) => sum + file.bytes, 0) > MAX_MENTION_BYTES) return null;
    for (const file of listing.files) {
      if (file.path === except) continue;
      try { if (readText(this.root, file.path, MAX_MENTION_BYTES).content.toLowerCase().includes(words.toLowerCase())) return true; } catch (error) { if (!(error instanceof FileError || error instanceof BoundaryError)) throw error; }
    }
    return false;
  }

  changesAfter(id: number): FileChange[] {
    return this.db.all<FileChange>('SELECT id, path, agent_id, agent_name, op, rev_after, moved FROM file_changes WHERE run_id = ? AND id > ? ORDER BY id', this.runId, id);
  }

  lastChangeId(): number {
    return this.db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM file_changes WHERE run_id = ?', this.runId)?.id ?? 0;
  }

  /** A file as it was at a revision this run has on record. */
  contentAt(path: string, revision: string): string | null {
    return this.db.get<{ content: string }>('SELECT after AS content FROM file_changes WHERE run_id = ? AND path = ? AND rev_after = ? LIMIT 1', this.runId, path, revision)?.content
      // What was changed outside the run is on record only as what the next change replaced.
      ?? this.db.get<{ content: string }>('SELECT before AS content FROM file_changes WHERE run_id = ? AND path = ? AND rev_before = ? AND before IS NOT NULL LIMIT 1', this.runId, path, revision)?.content
      ?? this.db.get<{ content: string }>('SELECT content FROM file_originals WHERE run_id = ? AND path = ? AND hash = ? AND content IS NOT NULL', this.runId, path, revision)?.content
      ?? null;
  }

  /** A file's content as a recorded change left it. */
  contentAfter(changeId: number): string {
    return this.db.get<{ after: string }>('SELECT after FROM file_changes WHERE run_id = ? AND id = ?', this.runId, changeId)?.after ?? '';
  }

  changedFiles() {
    const originals = this.db.all<OriginalRow>('SELECT * FROM file_originals WHERE run_id = ? ORDER BY path', this.runId);
    return originals.map((original) => {
      const changes = this.db.all<{ id: number; agent_name: string; op: string; rev_before: string | null; rev_after: string; ts: number; after: string }>(
        'SELECT id, agent_name, op, rev_before, rev_after, ts, after FROM file_changes WHERE run_id = ? AND path = ? ORDER BY id', this.runId, original.path,
      );
      const final = changes[changes.length - 1];
      const deleted = original.last_hash === null;
      const state = this.currentState(original.path);
      let disk: 'as_written' | 'changed_outside' | 'missing' | 'restored' | 'unknown';
      if (!state.ok) disk = 'unknown';
      else if (original.restored_at && ((original.existed && state.hash === original.hash) || (!original.existed && !state.exists))) disk = 'restored';
      else if (deleted) disk = state.exists ? 'changed_outside' : 'as_written';
      else if (!state.exists) disk = 'missing';
      else disk = state.hash === original.last_hash ? 'as_written' : 'changed_outside';
      return {
        path: original.path,
        created: !original.existed,
        deleted,
        original: original.content ?? '',
        final: final?.after ?? '',
        disk,
        changes: changes.map(({ after: _after, ...rest }) => rest),
      };
    });
  }

  /**
   * Write the run's files into a new, empty folder, as the run left them or, where
   * it was undone, as they were before. For a team that returns to a cleared folder.
   */
  rebuild(): void {
    const originals = this.db.all<OriginalRow>('SELECT * FROM file_originals WHERE run_id = ? ORDER BY path', this.runId);
    for (const original of originals) {
      const content = original.restored_at ? (original.existed ? original.content : null)
        : original.last_hash === null ? null : this.contentAt(original.path, original.last_hash);
      if (content === null) continue;
      const { abs } = resolveInside(this.root, original.path);
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      fs.writeFileSync(abs, content, 'utf8');
    }
  }

  /**
   * Put files back to how they were before the run. A file that no longer
   * matches the run's last write was changed by something else afterwards;
   * that is reported as a conflict unless `force` is set.
   */
  restore(paths: string[] | null, force: boolean): RestoreResult[] {
    const originals = this.db.all<OriginalRow>('SELECT * FROM file_originals WHERE run_id = ? ORDER BY path', this.runId)
      .filter((row) => !paths || paths.includes(row.path));
    const results: RestoreResult[] = [];
    for (const original of originals) {
      const state = this.currentState(original.path);
      if (!state.ok) {
        results.push({ path: original.path, status: 'error', detail: state.detail });
        continue;
      }
      const alreadyOriginal = original.existed ? state.exists && state.hash === original.hash : !state.exists;
      if (alreadyOriginal) {
        this.db.run('UPDATE file_originals SET restored_at = ? WHERE run_id = ? AND path = ?', Date.now(), this.runId, original.path);
        results.push({ path: original.path, status: 'already' });
        continue;
      }
      const matchesLastWrite = original.last_hash === null ? !state.exists : state.exists && state.hash === original.last_hash;
      if (!matchesLastWrite && !force) {
        results.push({
          path: original.path,
          status: 'conflict',
          detail: state.exists ? 'This file was changed outside the run after the run last touched it.' : 'This file was deleted outside the run after its last recorded write.',
        });
        continue;
      }
      try {
        if (original.existed) {
          fs.mkdirSync(path.dirname(state.abs), { recursive: true });
          fs.writeFileSync(state.abs, original.content ?? '', 'utf8');
          results.push({ path: original.path, status: 'restored' });
        } else {
          if (state.exists) fs.unlinkSync(state.abs);
          results.push({ path: original.path, status: 'removed' });
        }
        this.db.run('UPDATE file_originals SET restored_at = ? WHERE run_id = ? AND path = ?', Date.now(), this.runId, original.path);
      } catch (error) {
        results.push({ path: original.path, status: 'error', detail: error instanceof Error ? error.message : 'Restore failed.' });
      }
    }
    return results;
  }
}
