import { createTwoFilesPatch } from 'diff';
import type { FileChange, Workspace } from '../workspace.js';

/** Longest diff shown for one file, and for all files together. Past that, reading the file again is cheaper. */
const MAX_FILE_DIFF_CHARS = 6000;
const MAX_TOTAL_DIFF_CHARS = 20_000;

/** The changed parts, without the file header; null when they are longer than `max`. */
function changedParts(path: string, before: string, after: string, max: number): string | null {
  const patch = createTwoFilesPatch(path, path, before, after, '', '', { context: 3 });
  const hunks = patch.slice(Math.max(0, patch.indexOf('@@'))).trimEnd();
  return hunks.length <= max ? hunks : null;
}

/** One changed file, as told to an agent. */
export interface FileNews {
  path: string;
  /** Who did what, in order: "edited by Annie, Neo". */
  what: string;
  /** Where the agent stands: has it read the file, and is that still the current version? */
  standing: 'unread' | 'older' | 'current' | 'deleted';
  /** From the version the agent last read or wrote to the current one. Only filled in for a review. */
  diff: string | null;
}

/**
 * What one agent knows about the files: the version of each it last read or
 * wrote, and how far it has been told about teammates' changes.
 */
export class FileAwareness {
  private known = new Map<string, { revision: string; content: string }>();
  /** The run's latest change when the agent last saw, wrote or deleted a file. Nothing up to then is news about that file. */
  private seenAt = new Map<string, number>();
  private told = 0;

  constructor(private workspace: Workspace, private agentId: string) {}

  /** The agent has just read or written this file. */
  saw(path: string): void {
    const { path: rel, revision, content } = this.workspace.read(path);
    this.know(rel, revision, content);
  }

  private know(path: string, revision: string, content: string): void {
    this.known.set(path, { revision, content });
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
  }

  hasNews(): boolean {
    return this.unheard().size > 0;
  }

  /** Teammates' changes since the agent was last told. Each is reported once. */
  takeNews(): FileNews[] {
    const news = [...this.unheard()].map(([path, changes]) => this.describe(path, changes));
    this.told = this.workspace.lastChangeId();
    return news;
  }

  /**
   * Every file the run has changed, set against what the agent has seen, for a
   * review; or only those with news, for a reviewer who has had the full list.
   * A complete diff brings the agent up to date with that file.
   */
  takeReviewView(onlyNews = false): FileNews[] {
    const news = onlyNews ? this.unheard() : null;
    const files = new Map<string, FileChange[]>();
    for (const change of this.workspace.changesAfter(0)) files.set(change.path, [...(files.get(change.path) ?? []), change]);
    let room = MAX_TOTAL_DIFF_CHARS;
    const view: FileNews[] = [];
    for (const [path, changes] of files) {
      if (news && !news.has(path)) continue;
      const entry = this.describe(path, changes);
      const before = this.known.get(path);
      if (entry.standing === 'older' && before) {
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
    this.told = this.workspace.lastChangeId();
    return view;
  }

  /**
   * After an edit against an outdated revision: what changed since that
   * revision, so the agent can redo the edit without reading the file again.
   * Null when the old version is not on record or the difference is too long.
   */
  catchUp(input: unknown, base: string): { revision: string; diff: string } | null {
    const current = this.workspace.read(input);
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
    const known = this.known.get(path);
    if (last.op === 'delete') return { path, what: `deleted by ${last.agent_name}`, standing: 'deleted', diff: null };
    const created = changes.findLastIndex((change) => change.op === 'create');
    const edits = changes.slice(created + 1);
    const what = [created >= 0 ? `created by ${changes[created]!.agent_name}` : '', edits.length ? `edited by ${names(edits)}` : ''].filter(Boolean).join(', ');
    return { path, what, standing: !known ? 'unread' : known.revision === last.rev_after ? 'current' : 'older', diff: null };
  }
}
