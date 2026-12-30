import { createTwoFilesPatch } from 'diff';
import type { FileChange, MadeFile, Workspace } from '../workspace.js';

/** Longest diff shown for one file, and for all files together. Past that, reading the file again is cheaper. */
const MAX_FILE_DIFF_CHARS = 6000;
const MAX_TOTAL_DIFF_CHARS = 20_000;

/** The changed parts, without the file header. Empty when nothing changed. */
export function changedLines(path: string, before: string, after: string): string {
  const patch = createTwoFilesPatch(path, path, before, after, '', '', { context: 3 });
  const start = patch.indexOf('@@');
  return start < 0 ? '' : patch.slice(start).trimEnd();
}

/** The same, or null when it is longer than `max`. */
function changedParts(path: string, before: string, after: string, max: number): string | null {
  const hunks = changedLines(path, before, after);
  return hunks.length <= max ? hunks : null;
}

/** One changed file, as told to an agent. */
export interface FileNews {
  path: string;
  /** Who did what, in order: "edited by Annie, Neo". */
  what: string;
  /** Where the agent stands: has it read the file, and is that still the current version? */
  standing: 'unread' | 'older' | 'current' | 'deleted' | 'made';
  /** The current version's revision. Null for files that are gone or not text. */
  revision: string | null;
  /** From the version the agent last read or wrote to the current one. Only filled in for a review. */
  diff: string | null;
}

export const describeMade = (file: MadeFile): FileNews => ({
  path: file.path, what: file.op === 'deleted' ? `deleted by ${file.agent_name}` : `made with a program by ${file.agent_name} (${file.type}, ${Math.max(1, Math.round(file.bytes / 1024))} KB)`, standing: 'made', revision: null, diff: null,
});

/**
 * What one agent knows about the files: the version of each it last read or
 * wrote, and how far it has been told about teammates' changes.
 */
export class FileAwareness {
  private known = new Map<string, { revision: string; content: string }>();
  /** The run's latest change when the agent last saw, wrote or deleted a file. Nothing up to then is news about that file. */
  private seenAt = new Map<string, number>();
  private told = 0;
  /** The same for files that are not text, which nobody reads as such. */
  private toldMade = 0;

  /** Whether a leader lets the agent read this file. If not, it hears that the file changed and not how. */
  mayRead: (path: string) => boolean = () => true;
  /** Called with every version that gets into the agent's conversation. */
  onKnow: (path: string, revision: string) => void = () => undefined;

  constructor(private workspace: Workspace, private agentId: string) {}

  /** The agent has just read or written this file. */
  saw(path: string): void {
    const { path: rel, revision, content } = this.workspace.read(path);
    this.know(rel, revision, content);
  }

  /** The agent has just been shown everything that changed from this revision to the current one. */
  sawChangesFrom(path: string, revision: string): void {
    if (this.known.get(path)?.revision === revision) this.saw(path);
  }

  /** What the agent knows of a file, also under the name it had before a teammate moved it. */
  private knownOf(path: string, changes: FileChange[]): { revision: string; content: string } | undefined {
    const from = changes.findLast((change) => change.op === 'create')?.moved;
    return this.known.get(path) ?? (from ? this.known.get(from) : undefined);
  }

  private know(path: string, revision: string, content: string): void {
    this.known.set(path, { revision, content });
    this.onKnow(path, revision);
    this.seenAt.set(path, this.workspace.lastChangeId());
  }

  /** The agent has just deleted this file. */
  forget(path: string): void {
    this.known.delete(path);
    this.seenAt.set(path, this.workspace.lastChangeId());
  }

  /** The agent's conversation was cut, so it no longer has what it read. */
  forgetAll(): void {
    this.known.clear();
  }

  /** The latest change to each file a teammate changed that the agent has neither been told of nor seen for itself. */
  private unheard(): Map<string, FileChange[]> {
    const files = new Map<string, FileChange[]>();
    for (const change of this.workspace.changesAfter(this.told)) {
      if (change.agent_id === this.agentId || change.id <= (this.seenAt.get(change.path) ?? 0)) continue;
      files.set(change.path, [...(files.get(change.path) ?? []), change]);
    }
    return files;
  }

  /** Count every change so far as told, for an agent that is given the list another way. */
  startHere(): void {
    this.told = this.workspace.lastChangeId();
    this.toldMade = this.workspace.lastMadeId();
  }

  private unheardMade(): MadeFile[] {
    const latest = new Map(this.workspace.madeAfter(this.toldMade).map((file) => [file.path, file]));
    return [...latest.values()].filter((file) => file.agent_id !== this.agentId);
  }

  hasNews(): boolean {
    return this.unheard().size > 0 || this.unheardMade().length > 0;
  }

  /** The files hasNews is about. */
  newsPaths(): string[] {
    return [...this.unheard().keys(), ...this.unheardMade().map((file) => file.path)];
  }

  /** Teammates' changes since the agent was last told. Each is reported once. */
  takeNews(): FileNews[] {
    const news = [...[...this.unheard()].map(([path, changes]) => this.describe(path, changes)), ...this.unheardMade().map(describeMade)];
    this.startHere();
    return news;
  }

  /**
   * Every file the run has changed, set against what the agent has seen, for a
   * review; or only those with news, for a reviewer who has had the full list.
   * A set of paths adds those files to the ones with news.
   * A complete diff brings the agent up to date with that file.
   */
  takeReviewView(only: boolean | Set<string> = false): FileNews[] {
    const onlyNews = only !== false;
    const news = onlyNews ? new Set([...this.unheard().keys(), ...(only instanceof Set ? only : [])]) : null;
    const files = new Map<string, FileChange[]>();
    for (const change of this.workspace.changesAfter(0)) files.set(change.path, [...(files.get(change.path) ?? []), change]);
    let room = MAX_TOTAL_DIFF_CHARS;
    const view: FileNews[] = [];
    for (const [path, changes] of files) {
      if (news && !news.has(path)) continue;
      const entry = this.describe(path, changes);
      const before = this.knownOf(path, changes);
      if (entry.standing === 'older' && before && this.mayRead(path)) {
        const after = this.workspace.contentAfter(changes.at(-1)!.id);
        const hunks = changedParts(path, before.content, after, Math.min(MAX_FILE_DIFF_CHARS, room));
        if (hunks !== null) {
          room -= hunks.length;
          entry.diff = hunks;
          this.know(path, changes.at(-1)!.rev_after, after);
        }
      }
      view.push(entry);
    }
    const made = onlyNews ? this.unheardMade() : this.workspace.made();
    if (only instanceof Set) made.push(...this.workspace.made().filter((file) => only.has(file.path) && !made.some((one) => one.path === file.path)));
    view.push(...made.map(describeMade));
    this.startHere();
    return view;
  }

  /**
   * After an edit against an outdated revision: what changed since that
   * revision, so the agent can redo the edit without reading the file again.
   * Null when the old version is not on record or the difference is too long.
   */
  catchUp(input: unknown, base: string): { revision: string; diff: string } | null {
    const current = this.workspace.read(input);
    if (!this.mayRead(current.path)) return null;
    const seen = this.known.get(current.path);
    const before = seen?.revision === base ? seen.content : this.workspace.contentAt(current.path, base);
    if (before === null) return null;
    const diff = changedParts(current.path, before, current.content, MAX_FILE_DIFF_CHARS);
    if (diff === null) return null;
    this.know(current.path, current.revision, current.content);
    return { revision: current.revision, diff };
  }

  private describe(path: string, changes: FileChange[]): FileNews {
    const last = changes.at(-1)!;
    const names = (list: FileChange[]) => [...new Set(list.map((change) => change.agent_name))].join(', ');
    const known = this.knownOf(path, changes);
    if (last.op === 'delete') return { path, what: last.moved ? `moved to ${last.moved} by ${last.agent_name}` : `deleted by ${last.agent_name}`, standing: 'deleted', revision: null, diff: null };
    const created = changes.findLastIndex((change) => change.op === 'create');
    const edits = changes.slice(created + 1);
    const what = [created >= 0 ? `${changes[created]!.moved ? `moved from ${changes[created]!.moved}` : 'created'} by ${changes[created]!.agent_name}` : '', edits.length ? `edited by ${names(edits)}` : ''].filter(Boolean).join(', ');
    return { path, what, standing: !known ? 'unread' : known.revision === last.rev_after ? 'current' : 'older', revision: last.rev_after, diff: null };
  }
}
