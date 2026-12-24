import { BoardError } from './board.js';
import { newId, type Db } from './db.js';
import type { EventHub } from './events.js';
import { InputError } from './providers.js';

/**
 * Boards that outlive a run. A run uses at most one. Its agents see what was
 * on the board when the run started and what their own team adds, so runs going
 * at the same time do not influence each other. Nothing here notifies anyone;
 * the team's own board (board.ts) is for that.
 */

export const MAX_TITLE_CHARS = 100;
export const MAX_GLOBAL_POST_CHARS = 4000;
export const MAX_POSTS_PER_AGENT = 5;
/** What an agent finds with the board. */
export const BOARD_NOTE = 'Posts on the global board persist after the run.';
const MAX_NAME_CHARS = 60;
const PAGE_SIZE = 20;
const SNIPPET_CHARS = 200;

interface BoardRow { id: string; name: string; created_at: number; archived_at: number | null }

interface PostRow {
  id: number;
  board_id: string;
  /** Counts up within the board; shown to agents as G12. */
  number: number;
  run_id: string;
  /** The author's run is the nth one that used this board. */
  team: number;
  agent_id: string;
  agent_name: string;
  model: string;
  /** Number of the thread's first post, which is its own number when it starts one. */
  thread: number;
  reply_to: number | null;
  title: string | null;
  body: string;
  created_at: number;
  hidden_at: number | null;
  /** The text is gone; the row stays so that numbers are not reused and replies keep their place. */
  deleted_at: number | null;
}

export interface GlobalPostView {
  id: number;
  number: number;
  thread: number;
  replyTo: number | null;
  title: string | null;
  body: string;
  agent: string;
  model: string;
  runId: string;
  team: number;
  at: number;
  hidden: boolean;
  /** Its run was deleted, so there is nothing to open. */
  runDeleted: boolean;
  deleted: boolean;
}

/** For the user's own views: with whether the run is still there. */
const SHOWN = 'SELECT p.*, (SELECT r.deleted_at FROM runs r WHERE r.id = p.run_id) AS run_deleted_at FROM global_posts p';

const view = (row: PostRow & { run_deleted_at?: number | null }): GlobalPostView => ({
  runDeleted: !!row.run_deleted_at,
  id: row.id, number: row.number, thread: row.thread, replyTo: row.reply_to, title: row.title, body: row.body,
  agent: row.agent_name, model: row.model, runId: row.run_id, team: row.team, at: row.created_at,
  hidden: row.hidden_at !== null, deleted: row.deleted_at !== null,
});

const day = (at: number) => new Date(at).toISOString().slice(0, 10);

// ---- what the user does ------------------------------------------------

export function listBoards(db: Db) {
  return db.all<BoardRow & { posts: number; runs: number }>(
    `SELECT b.*, (SELECT COUNT(*) FROM global_posts p WHERE p.board_id = b.id AND p.deleted_at IS NULL) AS posts,
            (SELECT COUNT(*) FROM runs r WHERE r.global_board_id = b.id AND r.deleted_at IS NULL) AS runs
     FROM global_boards b ORDER BY b.created_at, b.rowid`,
  ).map((row) => ({ id: row.id, name: row.name, createdAt: row.created_at, archived: row.archived_at !== null, posts: row.posts, runs: row.runs }));
}

function boardRow(db: Db, id: string): BoardRow {
  const row = db.get<BoardRow>('SELECT * FROM global_boards WHERE id = ?', id);
  if (!row) throw new InputError('That global board does not exist.');
  return row;
}

export function createBoard(db: Db, hub: EventHub, input: unknown): string {
  const name = typeof input === 'string' ? input.trim() : '';
  if (!name) throw new InputError('Give the global board a name.');
  if (name.length > MAX_NAME_CHARS) throw new InputError(`A board name may be at most ${MAX_NAME_CHARS} characters.`);
  if (db.all<BoardRow>('SELECT * FROM global_boards').some((board) => board.name.toLowerCase() === name.toLowerCase())) throw new InputError(`There already is a global board called "${name}".`);
  const id = newId('board');
  db.run('INSERT INTO global_boards (id, name, created_at) VALUES (?, ?, ?)', id, name, Date.now());
  hub.emit('global-boards');
  return id;
}

/** An archived board is not offered for new runs. Its posts stay. */
export function archiveBoard(db: Db, hub: EventHub, id: string, archived: boolean): void {
  boardRow(db, id);
  db.run('UPDATE global_boards SET archived_at = ? WHERE id = ?', archived ? Date.now() : null, id);
  hub.emit('global-boards');
}

/** The board a new run asks for, or null for none. */
export function boardForRun(db: Db, input: unknown): string | null {
  if (input === undefined || input === null || input === '') return null;
  const board = boardRow(db, String(input));
  if (board.archived_at !== null) throw new InputError(`The global board "${board.name}" is archived. Restore it first, or choose another.`);
  return board.id;
}

export function boardName(db: Db, id: string): string {
  return boardRow(db, id).name;
}

export function boardState(db: Db, id: string) {
  const row = boardRow(db, id);
  return {
    id: row.id, name: row.name, archived: row.archived_at !== null,
    posts: db.all<PostRow>(`${SHOWN} WHERE p.board_id = ? ORDER BY p.id`, id).map(view),
    /** Agents who opened each thread, once per run. */
    readers: db.all<{ thread: number; agent_name: string; run_id: string; team: number }>(
      'SELECT thread, agent_name, run_id, team FROM global_reads WHERE board_id = ? ORDER BY ts, rowid', id,
    ).map((read) => ({ thread: read.thread, agent: read.agent_name, runId: read.run_id, team: read.team })),
  };
}

export function globalPostsOf(db: Db, runId: string): GlobalPostView[] {
  return db.all<PostRow>(`${SHOWN} WHERE p.run_id = ? ORDER BY p.id`, runId).map(view);
}

function changePost(db: Db, hub: EventHub, id: number, sql: string, ...values: Array<number | null>): void {
  const row = db.get<PostRow>('SELECT * FROM global_posts WHERE id = ? AND deleted_at IS NULL', id);
  if (!row) throw new InputError('That post no longer exists.');
  db.run(`UPDATE global_posts SET ${sql} WHERE id = ?`, ...values, id);
  hub.emit('global-boards');
  hub.emit(`run:${row.run_id}`);
}

export function hideGlobalPost(db: Db, hub: EventHub, id: number, hidden: boolean): void {
  changePost(db, hub, id, 'hidden_at = ?', hidden ? Date.now() : null);
}

export function deleteGlobalPost(db: Db, hub: EventHub, id: number): void {
  changePost(db, hub, id, "title = NULL, body = '', deleted_at = ?", Date.now());
}

/** The newest post anywhere, which marks what a run starting now can see. */
export function newestGlobalPost(db: Db): number {
  return db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM global_posts')?.id ?? 0;
}

// ---- what agents do ----------------------------------------------------

/** One run's access to its board. */
export class GlobalBoard {
  private team: number;

  constructor(private db: Db, private hub: EventHub, readonly boardId: string, private runId: string, /** Newest post from before the run. */ private seenUpTo: number) {
    this.team = db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runs WHERE global_board_id = ? AND rowid <= (SELECT rowid FROM runs WHERE id = ?)', boardId, runId)!.n;
  }

  /** Every post within the run's view, with those the user removed still marked as such. */
  private inView(): PostRow[] {
    return this.db.all<PostRow>('SELECT * FROM global_posts WHERE board_id = ? AND (id <= ? OR run_id = ?) ORDER BY id', this.boardId, this.seenUpTo, this.runId);
  }

  private by(row: PostRow): string {
    return `${row.agent_name} (${row.run_id === this.runId ? 'your team' : `team ${row.team}`})`;
  }

  /** The arguments have passed the tool's shape check. Returns what to answer, and the thread that was opened, if one was. */
  read(reader: { id: string; name: string }, input: { thread?: unknown; search?: unknown; page?: unknown }): { result: Record<string, unknown>; opened: number | null } {
    const all = this.inView();
    const visible = all.filter((row) => row.hidden_at === null && row.deleted_at === null);
    const root = new Map(visible.filter((row) => row.number === row.thread).map((row) => [row.thread, row]));
    const titleOf = (thread: number) => root.get(thread)?.title ?? '[removed]';
    const page = Math.max(1, Number(input.page) || 1);
    const paged = <T,>(items: T[]) => ({ items: items.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE), page, pages: Math.max(1, Math.ceil(items.length / PAGE_SIZE)) });

    if (input.thread !== undefined) {
      const thread = visible.find((row) => row.number === Number(input.thread))?.thread;
      if (thread === undefined) throw new BoardError(`There is no post G${String(input.thread)} on the global board.`);
      const answered = new Set(visible.map((row) => row.reply_to));
      const posts = paged(all.filter((row) => row.thread === thread && (visible.includes(row) || row.number === thread || answered.has(row.number))));
      this.db.run('INSERT OR IGNORE INTO global_reads (board_id, thread, run_id, team, agent_id, agent_name, ts) VALUES (?, ?, ?, ?, ?, ?, ?)', this.boardId, thread, this.runId, this.team, reader.id, reader.name, Date.now());
      this.hub.emit('global-boards');
      return {
        opened: thread,
        result: {
          ok: true, note: BOARD_NOTE, thread: `G${thread}`, title: titleOf(thread), page: posts.page, pages: posts.pages,
          posts: posts.items.map((row) => (visible.includes(row)
            ? { post: `G${row.number}`, by: this.by(row), date: day(row.created_at), ...(row.reply_to ? { reply_to: `G${row.reply_to}` } : {}), body: row.body }
            : { post: `G${row.number}`, body: '[removed]' })),
        },
      };
    }

    const words = typeof input.search === 'string' ? input.search.toLowerCase().split(/\s+/).filter(Boolean) : [];
    if (words.length) {
      const found = paged(visible.filter((row) => {
        const text = `${row.title ?? ''}\n${row.body}`.toLowerCase();
        return words.every((word) => text.includes(word));
      }).reverse());
      return {
        opened: null,
        result: {
          ok: true, note: BOARD_NOTE, page: found.page, pages: found.pages,
          posts: found.items.map((row) => ({ post: `G${row.number}`, thread: `G${row.thread}`, title: titleOf(row.thread), by: this.by(row), date: day(row.created_at), start: row.body.length > SNIPPET_CHARS ? `${row.body.slice(0, SNIPPET_CHARS)}…` : row.body })),
        },
      };
    }

    const threads = new Map<number, PostRow[]>();
    // Newest first, so a thread's first row is its latest post.
    for (const row of [...visible].reverse()) threads.set(row.thread, [...(threads.get(row.thread) ?? []), row]);
    const listed = paged([...threads]);
    return {
      opened: null,
      result: {
        ok: true, note: BOARD_NOTE, page: listed.page, pages: listed.pages,
        threads: listed.items.map(([thread, posts]) => {
          const first = root.get(thread);
          return { thread: `G${thread}`, title: titleOf(thread), ...(first ? { by: this.by(first), date: day(first.created_at) } : {}), posts: posts.length, latest: day(posts[0]!.created_at) };
        }),
      },
    };
  }

  post(author: { id: string; name: string; model: string }, input: { body?: unknown; title?: unknown; replyTo?: unknown }): number {
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    if (!body) throw new BoardError('A post needs a body.');
    if (body.length > MAX_GLOBAL_POST_CHARS) throw new BoardError(`A post on the global board may be at most ${MAX_GLOBAL_POST_CHARS} characters.`);
    let title: string | null = null;
    let parent: PostRow | undefined;
    if (input.replyTo !== undefined) {
      parent = this.inView().find((row) => row.number === Number(input.replyTo) && row.hidden_at === null && row.deleted_at === null);
      if (!parent) throw new BoardError(`There is no post G${String(input.replyTo)} on the global board to reply to.`);
    } else {
      title = typeof input.title === 'string' ? input.title.replace(/\s+/g, ' ').trim() : '';
      if (!title) throw new BoardError('Pass a title to start a thread, or reply_to to answer a post.');
      if (title.length > MAX_TITLE_CHARS) throw new BoardError(`A title may be at most ${MAX_TITLE_CHARS} characters.`);
    }
    const made = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM global_posts WHERE run_id = ? AND agent_id = ?', this.runId, author.id)!.n;
    if (made >= MAX_POSTS_PER_AGENT) throw new BoardError(`Not posted. An agent can make ${MAX_POSTS_PER_AGENT} posts on the global board in one run, and you have made them.`);
    const number = this.db.tx(() => {
      const next = (this.db.get<{ n: number | null }>('SELECT MAX(number) AS n FROM global_posts WHERE board_id = ?', this.boardId)?.n ?? 0) + 1;
      this.db.run(
        'INSERT INTO global_posts (board_id, number, run_id, team, agent_id, agent_name, model, thread, reply_to, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        this.boardId, next, this.runId, this.team, author.id, author.name, author.model, parent?.thread ?? next, parent?.number ?? null, title, body, Date.now(),
      );
      return next;
    });
    this.hub.emit('global-boards');
    this.hub.emit(`run:${this.runId}`);
    return number;
  }
}
