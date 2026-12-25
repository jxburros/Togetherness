import fs from 'node:fs';
import type { FileEvent } from './space.js';
import { listFiles, resolveInside, revisionOf, type Workspace } from './workspace.js';

/** More than agents are shown, so that files past that limit do not seem to come and go. */
const MAX_FILES = 5000;
/** Larger files count as changed when their time or size does. */
const MAX_COMPARED_BYTES = 2 * 1024 * 1024;

/** `mark` stands for a file's size and time. `revision` is null for one too large to compare. */
interface Known { mark: string; revision: string | null }

/**
 * Notices what happens to files in a run's folder, for watches in the shared
 * workspace. What agents do is taken from the run's own records. What is done
 * from outside is found by looking at sizes and times again and again, which
 * works the same on every system and on network drives; nothing is read unless
 * those differ. It sees what list_files does: no links, .git or .env.
 */
export class FolderEvents {
  private known = new Map<string, Known>();
  /** Files that looked different last time. One is only reported once it has stopped changing. */
  private unsettled = new Map<string, string>();
  private lastChange: number;
  private lastMade: number;

  constructor(private workspace: Workspace) {
    this.lastChange = workspace.lastChangeId();
    this.lastMade = workspace.lastMadeId();
    for (const [path, mark] of this.look().marks) this.known.set(path, { mark, revision: this.revision(path) });
  }

  /** What agents did since the last time, for each of them. A file that one changed several times counts once. */
  byAgents(): FileEvent[][] {
    const groups = new Map<string, Map<string, FileEvent>>();
    const add = (by: string, path: string, what: FileEvent['what']) => {
      const files = groups.get(by) ?? new Map<string, FileEvent>();
      files.set(path, { path, what: files.get(path)?.what === 'made' && what === 'changed' ? 'made' : what, by });
      groups.set(by, files);
      this.note(path);
    };
    for (const change of this.workspace.changesAfter(this.lastChange)) add(change.agent_name, change.path, change.op === 'create' ? 'made' : change.op === 'delete' ? 'removed' : 'changed');
    for (const file of this.workspace.madeAfter(this.lastMade)) add(file.agent_name, file.path, file.op === 'deleted' ? 'removed' : this.known.has(file.path) ? 'changed' : 'made');
    this.lastChange = this.workspace.lastChangeId();
    this.lastMade = this.workspace.lastMadeId();
    return [...groups.values()].map((files) => [...files.values()]);
  }

  /** What was done from outside the run. Call byAgents() first. `now` does not wait for files to stop changing. */
  fromOutside(now = false): FileEvent[] {
    const { marks, all } = this.look();
    // A folder that cannot be read for a moment has not lost its files.
    if (!marks.size && !fs.existsSync(this.workspace.root)) return [];
    const events: FileEvent[] = [];
    const settled = (path: string, mark: string) => {
      if (now || this.unsettled.get(path) === mark) {
        this.unsettled.delete(path);
        return true;
      }
      this.unsettled.set(path, mark);
      return false;
    };
    for (const [path, mark] of marks) {
      const before = this.known.get(path);
      if (before?.mark === mark) {
        this.unsettled.delete(path);
        continue;
      }
      if (!settled(path, mark)) continue;
      const revision = this.revision(path);
      this.known.set(path, { mark, revision });
      // Saved again as it was.
      if (before && revision !== null && revision === before.revision) continue;
      events.push({ path, what: before ? 'changed' : 'made', by: null });
    }
    if (all) {
      for (const path of [...this.known.keys()]) {
        if (marks.has(path) || !settled(path, 'gone')) continue;
        this.known.delete(path);
        events.push({ path, what: 'removed', by: null });
      }
    }
    return events;
  }

  private look(): { marks: Map<string, string>; all: boolean } {
    const { files, truncated } = listFiles(this.workspace.root, { maxFileBytes: 0, maxListEntries: MAX_FILES }, markOf);
    return { marks: new Map(files.map((file) => [file.path, file.revision!])), all: !truncated };
  }

  /** Take a file as it is now, since what happened to it is accounted for. */
  private note(path: string): void {
    this.unsettled.delete(path);
    try {
      const file = resolveInside(this.workspace.root, path);
      if (file.exists && !file.isDirectory) this.known.set(path, { mark: markOf(fs.statSync(file.abs)), revision: this.revision(path) });
      else this.known.delete(path);
    } catch { this.known.delete(path); }
  }

  private revision(path: string): string | null {
    try {
      const { abs } = resolveInside(this.workspace.root, path);
      return fs.statSync(abs).size > MAX_COMPARED_BYTES ? null : revisionOf(fs.readFileSync(abs));
    } catch { return null; }
  }
}

const markOf = (stat: fs.Stats) => `${stat.size}:${stat.mtimeMs}`;
