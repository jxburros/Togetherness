import fs from 'node:fs';
import path from 'node:path';
import { BoundaryError, ConflictError, FileError, listFiles, NotOursError, resolveInside, revisionOf, type Author, type Kept, type ListedFile, type Workspace } from './workspace.js';

/**
 * The working folder as an outside tool sees it: a copy that belongs to one
 * agent. It is brought up to date before each call. What the tool changed goes
 * back through the run's own records, with the same checks as an agent's edits.
 */

const MAX_COPY_BYTES = 200 * 1024 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
const MAX_FILES_BACK = 50;
const MAX_LISTED = 3000;

interface Known {
  /** Tell whether the file in the working folder, and the one in the copy, were touched since. */
  /** Null when it is not in the working folder. */
  there: string | null;
  here: string;
  /** What the working folder held when it was last the same as the copy; null if the file was not there. */
  revision: string | null;
  /** What the copy held then. */
  copied: string;
}

/** In place of a mark: the copy is not what the working folder has, so it is made again before the next call, or removed if the agent may not see the file by then. */
const STALE = 'stale';

export interface BroughtBack { kept: Array<Kept & { insteadOf?: string }>; notKept: Array<{ path: string; why: string }> }

/** File times are coarse on some systems, so a file this new may change again without looking different. */
const SETTLED_MS = 2000;
let unsettled = 0;

/** The same as before only if the file was not touched. A file written just now never is, so its content gets compared. */
const mark = (file: string): string => {
  const stat = fs.statSync(file, { bigint: true });
  if (Math.abs(Date.now() - Number(stat.mtimeMs)) < SETTLED_MS) return `new:${unsettled += 1}`;
  return `${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
};

/** What programs leave for themselves. */
const isScratch = (rel: string) => rel.split('/').some((part) => part.startsWith('.')) || /(\.(lock|tmp|temp|part)|~)$/i.test(rel);

export class ToolCopy {
  private known = new Map<string, Known>();

  /** `root` must be a real path to a folder that is empty. */
  constructor(private workspace: Workspace, readonly root: string) {}

  /** What of the working folder is in the copy now. */
  files(): string[] {
    return [...this.known].filter(([, known]) => known.there !== null && known.there !== STALE).map(([rel]) => rel).sort();
  }

  /** Make the copy hold what the agent may see now. Returns what it should know about that. */
  bringIn(listed: ListedFile[]): string[] {
    const present = new Set(listed.map((file) => file.path));
    for (const [rel, known] of this.known) {
      if (present.has(rel) || known.there === null) continue;
      try { fs.rmSync(resolveInside(this.root, rel).abs, { force: true }); } catch { /* the tool put something else there */ }
      this.known.delete(rel);
    }
    let bytes = 0;
    const left: string[] = [];
    for (const { path: rel, bytes: size } of listed) {
      bytes += size;
      if (bytes > MAX_COPY_BYTES) { left.push(rel); continue; }
      try {
        const from = resolveInside(this.workspace.root, rel);
        const there = mark(from.abs);
        const known = this.known.get(rel);
        if (known?.there === there) continue;
        const data = fs.readFileSync(from.abs);
        const revision = revisionOf(data);
        if (known && known.there !== null && known.there !== STALE && known.revision === revision) { known.there = there; continue; }
        const to = resolveInside(this.root, rel);
        fs.mkdirSync(path.dirname(to.abs), { recursive: true });
        fs.writeFileSync(to.abs, data);
        this.known.set(rel, { there, here: mark(to.abs), revision, copied: revision });
      } catch {
        const known = this.known.get(rel);
        if (known) known.there = STALE;
        left.push(rel);
      }
    }
    return left.length ? [`Not available to the tool: ${left.slice(0, 20).join(', ')}${left.length > 20 ? ` and ${left.length - 20} more` : ''}.`] : [];
  }

  /** Put what the tool made or changed into the working folder. `refuse` gives the reason why this agent may not change a file. */
  bringBack(author: Author, endings: string[], refuse: (path: string) => string | null): BroughtBack {
    const result: BroughtBack = { kept: [], notKept: [] };
    const listing = listFiles(this.root, { maxFileBytes: -1, maxListEntries: MAX_LISTED });
    if (listing.truncated) result.notKept.push({ path: '(more files)', why: `Only the first ${MAX_LISTED} files are looked at.` });
    const present = new Set(listing.files.map((file) => file.path));
    // Not deleted in the working folder; it is back in the copy at the next call.
    if (!listing.truncated) {
      for (const rel of [...this.known.keys()]) {
        if (present.has(rel)) continue;
        if (this.known.get(rel)!.there !== null) result.notKept.push({ path: rel, why: 'The tool removed it from its copy. Tools cannot delete files in the working folder.' });
        this.known.delete(rel);
      }
    }
    for (const { path: rel, bytes } of listing.files) {
      if (isScratch(rel) || bytes === 0) continue;
      try {
        const file = resolveInside(this.root, rel).abs;
        const here = mark(file);
        const known = this.known.get(rel);
        if (known?.here === here) continue;
        if (result.kept.length >= MAX_FILES_BACK) {
          result.notKept.push({ path: rel, why: `At most ${MAX_FILES_BACK} files are saved after one call. The rest follow after the next.` });
          break;
        }
        const data = bytes > MAX_FILE_BYTES ? null : fs.readFileSync(file);
        const copied = data ? revisionOf(data) : '';
        if (data && known?.copied === copied) { known.here = here; continue; }
        const failed = (why: string) => {
          result.notKept.push({ path: rel, why });
          // A file that is in the working folder goes back to how it is there. Any other stays for the tool to use.
          this.known.set(rel, { there: known && known.there !== null ? STALE : null, here, revision: null, copied });
        };
        if (!data) { failed(`It is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.`); continue; }
        const refused = refuse(rel);
        if (refused) { failed(refused); continue; }
        try {
          const kept = this.workspace.keep(author, rel, data, known?.revision ?? null, endings);
          this.known.set(rel, { there: mark(resolveInside(this.workspace.root, kept.path).abs), here, revision: kept.revision, copied });
          result.kept.push(kept);
        } catch (error) {
          if (error instanceof NotOursError) {
            // It was there before the run and could not be brought back, so it stays and this goes beside it.
            const name = this.freeName(rel);
            const other = refuse(name);
            if (other) { failed(other); continue; }
            const kept = this.workspace.keep(author, name, data, null, endings);
            this.known.set(rel, { there: STALE, here, revision: null, copied });
            result.kept.push({ ...kept, insteadOf: rel });
          } else if (error instanceof ConflictError) {
            failed('A teammate changed it in the meantime, so this version was dropped. The tool has the current one at the next call.');
          } else if (error instanceof FileError || error instanceof BoundaryError) failed(error.message);
          else throw error;
        }
      } catch (error) {
        if (!(error instanceof FileError || error instanceof BoundaryError || (error as NodeJS.ErrnoException).code)) throw error;
        result.notKept.push({ path: rel, why: error instanceof FileError || error instanceof BoundaryError ? error.message : 'It could not be read.' });
      }
    }
    return result;
  }

  private freeName(rel: string): string {
    const { dir, name, ext } = path.posix.parse(rel);
    for (let n = 2; ; n += 1) {
      const candidate = path.posix.join(dir, `${name}-${n}${ext}`);
      if (!resolveInside(this.workspace.root, candidate).exists && !resolveInside(this.root, candidate).exists) return candidate;
    }
  }
}
