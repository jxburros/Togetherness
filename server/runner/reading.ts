import { BoardError, USER_ID, type Board, type PostView } from '../board.js';
import { parseJson, type Db } from '../db.js';
import { formatPost } from './prompt.js';

export const VIEWS = ['needs_me', 'to_me', 'unread'] as const;
export type View = (typeof VIEWS)[number];
export const ORDERS = ['time', 'thread', 'author'] as const;

/** What an agent asked to be given in full from then on, without opening it. */
export interface Wants {
  views: View[];
  threads: number[];
  authors: string[];
}

/** Everyone starts with what is addressed to them, or every question would cost a call just to find out what it says. */
const START: Wants = { views: ['needs_me'], threads: [], authors: [] };

/** Most text read_board returns at once, and most that is handed over unasked. */
const MAX_READ_CHARS = 24_000;
export const MAX_BOARD_CHARS = 40_000;
const MAX_ALERTS = 30;

/** Why a post concerns somebody. */
type Reason = 'asks' | 'mentions' | 'replies';
const REASONS: Record<Reason, string> = { asks: 'asks you for an answer', mentions: 'mentions you', replies: 'replies to you' };

const list = (posts: PostView[]) => posts.map((post) => `#${post.id}`).join(', ');
export const threadNames = (post: PostView) => `${post.threads.length > 1 ? 'threads' : 'thread'} ${post.threads.map((id) => `#${id}`).join(' and ')}`;

/** What one agent has read of the board, what it was only told of, and what it wants to be given. */
export class Reader {
  /** Posts whose text it has been given at some point. */
  readonly opened = new Set<number>();
  /** Posts it was told of without the text. */
  readonly told = new Set<number>();
  private wants: Wants;
  /** What it was last told about each mark by somebody else. */
  private marksTold = new Map<number, 'live' | 'done'>();

  constructor(private db: Db, private board: Board, private me: { id: string; name: string }, private names: string[]) {
    this.wants = parseJson<Wants>(db.get<{ wants: string }>('SELECT wants FROM reading WHERE run_id = ? AND agent_id = ?', board.runId, me.id)?.wants, START);
  }

  /** Why a post concerns this agent, or null if it does not. */
  private why(post: PostView): Reason | null {
    if (post.authorId === this.me.id) return null;
    if (post.ask?.of.includes(this.me.name)) return 'asks';
    if (post.mentions.includes(this.me.name)) return 'mentions';
    // A reply that names a teammate is for them; see Board.
    const forOthers = post.mentions.some((name) => this.names.includes(name));
    return !forOthers && post.repliesTo.length && [...post.repliesTo, ...post.threads].some((id) => this.board.authorOf(id) === this.me.id) ? 'replies' : null;
  }

  private wanted(post: PostView): boolean {
    const { views, threads, authors } = this.wants;
    return views.includes('unread') || (views.length > 0 && this.why(post) !== null) || post.threads.some((id) => threads.includes(id)) || authors.includes(post.author);
  }

  /** Divide new posts into those to hand over and those to tell the agent of. The user's and the runner's always arrive. */
  sort(posts: PostView[], always: (id: number) => boolean): { full: PostView[]; alerts: PostView[] } {
    const full: PostView[] = [];
    const alerts: PostView[] = [];
    let room = MAX_BOARD_CHARS;
    for (const post of posts) {
      if (post.authorId === this.me.id || this.opened.has(post.id)) continue;
      const must = post.authorId === USER_ID || post.kind === 'system' || always(post.id);
      const size = formatPost(post).length;
      if (must || (this.wanted(post) && size <= room)) {
        room -= size;
        full.push(post);
      } else alerts.push(post);
    }
    return { full, alerts };
  }

  /** One line per post: who, where and why it concerns the agent, and nothing of what it says. */
  alertLines(posts: PostView[]): string[] {
    const mine = posts.filter((post) => this.why(post));
    const ordered = [...mine, ...posts.filter((post) => !mine.includes(post))];
    const shown = ordered.slice(0, MAX_ALERTS);
    const rest = ordered.slice(MAX_ALERTS);
    return [
      ...shown.map((post) => {
        const reason = this.why(post);
        return `- #${post.id} ${post.author}, ${post.repliesTo.length ? threadNames(post) : 'a new thread'}${reason ? `: ${REASONS[reason]}` : ''}`;
      }),
      ...(rest.length ? [`- and ${rest.length} more: ${list(rest)}`] : []),
    ];
  }

  /** What teammates and the user are doing about posts this agent knows of, as far as it has not been told. */
  markNews(): string[] {
    const lines: string[] = [];
    const marks = this.board.marks();
    const standing = new Map(marks.map((mark) => [mark.id, mark]));
    for (const mark of marks) {
      const state = mark.done ? 'done' : 'live';
      if (mark.authorId === this.me.id || this.marksTold.get(mark.id) === state) continue;
      if (!this.opened.has(mark.postId) && !this.told.has(mark.postId) && this.board.authorOf(mark.postId) !== this.me.id) continue;
      // Finished before the agent heard that it was begun: the post itself says so.
      this.marksTold.set(mark.id, state);
      lines.push(mark.done ? `- ${mark.author} is done with #${mark.postId}.` : `- ${mark.author} is ${mark.kind === 'on_it' ? 'on it' : 'responding'}: #${mark.postId}.`);
    }
    for (const [id, state] of this.marksTold) {
      if (state !== 'live' || standing.has(id)) continue;
      this.marksTold.delete(id);
      const over = this.db.get<{ author_name: string; post_id: number; kind: string }>('SELECT author_name, post_id, kind FROM marks WHERE id = ?', id);
      // The reply says for itself that the responding is over.
      if (over?.kind === 'on_it') lines.push(`- ${over.author_name} is no longer on #${this.board.numberOf(over.post_id)}.`);
    }
    return lines;
  }

  /** The agent has just been shown this post, marks included. */
  markOpened(post: PostView): void {
    this.opened.add(post.id);
    for (const mark of post.marks) this.marksTold.set(mark.id, mark.done ? 'done' : 'live');
  }

  private view(view: View, all: PostView[]): PostView[] {
    if (view === 'unread') return all.filter((post) => post.authorId !== this.me.id && !this.opened.has(post.id));
    if (view === 'to_me') return all.filter((post) => this.why(post) !== null);
    const answered = new Set(all.filter((post) => post.authorId === this.me.id).flatMap((post) => post.repliesTo));
    return all.filter((post) => {
      if (post.marks.some((mark) => mark.authorId === this.me.id && mark.kind === 'on_it' && !mark.done)) return true;
      const why = this.why(post);
      if (why === 'asks') return post.ask!.waitingOn.includes(this.me.name);
      if (why === 'mentions') return !answered.has(post.id) && !post.responses.some((response) => response.authorId === this.me.id);
      return why === 'replies' && !this.opened.has(post.id);
    });
  }

  counts(all: PostView[]): Record<View, number> {
    return { needs_me: this.view('needs_me', all).length, to_me: this.view('to_me', all).length, unread: this.view('unread', all).length };
  }

  /** Carry out read_board. `opened` are the posts whose text is in the result. */
  read(args: Record<string, unknown>): { result: Record<string, unknown>; opened: PostView[] } {
    const all = this.board.all();
    const numbers = (value: unknown) => (Array.isArray(value) ? value.map(Number) : []);
    const known = (id: number) => {
      const post = all.find((candidate) => candidate.id === id);
      if (!post) throw new BoardError(`There is no post #${id}.`);
      return post;
    };
    const person = (value: unknown) => {
      const wanted = String(value).trim().replace(/^@/, '').toLowerCase();
      const name = [...this.names, 'Jeffrey', 'Runner'].find((candidate) => candidate.toLowerCase() === wanted);
      if (!name) throw new BoardError(`Nobody on this run is called "${String(value)}".`);
      return name;
    };

    if (args.next_time !== undefined) {
      const next = args.next_time as { views?: unknown; threads?: unknown; authors?: unknown };
      const threads = numbers(next.threads);
      for (const id of threads) known(id);
      this.wants = { views: (Array.isArray(next.views) ? next.views : []) as View[], threads, authors: (Array.isArray(next.authors) ? next.authors : []).map(person) };
      this.db.run('INSERT INTO reading (run_id, agent_id, wants) VALUES (?, ?, ?) ON CONFLICT(run_id, agent_id) DO UPDATE SET wants = excluded.wants', this.board.runId, this.me.id, JSON.stringify(this.wants));
    }

    const picked = ['view', 'posts', 'thread', 'author', 'file', 'search', 'since'].filter((key) => args[key] !== undefined);
    let found: PostView[] = [];
    if (picked.length || args.next_time === undefined) {
      found = args.posts !== undefined ? numbers(args.posts).map(known) : picked.length === 0 ? this.view('needs_me', all) : args.view !== undefined ? this.view(args.view as View, all) : all;
      if (args.thread !== undefined) {
        const thread = Number(args.thread);
        // A number from the middle of a conversation is as good as its first.
        const wanted = known(thread).threads;
        found = found.filter((post) => post.threads.some((id) => wanted.includes(id)));
      }
      if (args.author !== undefined) {
        const name = person(args.author);
        found = found.filter((post) => post.author === name);
      }
      if (args.file !== undefined) found = found.filter((post) => post.files.some((ref) => ref.path === String(args.file)));
      if (args.since !== undefined) found = found.filter((post) => post.id > Number(args.since));
      if (args.search !== undefined) {
        const words = String(args.search).toLowerCase().split(/\s+/).filter(Boolean);
        found = found.filter((post) => words.every((word) => `${post.author} ${post.body}`.toLowerCase().includes(word)));
      }
    }

    // The oldest first, so that reading on with "since" misses nothing.
    found = [...new Map(found.map((post) => [post.id, post])).values()].sort((a, b) => a.id - b.id);
    const shown: PostView[] = [];
    let room = MAX_READ_CHARS;
    for (const post of found) {
      const size = formatPost(post).length;
      if (shown.length && size > room) break;
      room -= size;
      shown.push(post);
    }
    const rest = found.slice(shown.length);
    for (const post of shown) this.markOpened(post);
    return {
      opened: shown,
      result: {
        ok: true,
        ...(picked.length || args.next_time === undefined ? { posts: shown.length ? arrange(shown, String(args.order ?? 'time'), this.board) : 'No posts match.' } : {}),
        ...(rest.length ? { more: `${rest.length} more, from #${rest[0]!.id}. They count as unread until you open them. Pass since: ${shown.at(-1)!.id} to read on.` } : {}),
        ...(args.next_time !== undefined ? { next_time: this.wants } : {}),
        board: this.counts(this.board.all()),
      },
    };
  }
}

/** Posts as text, in the order asked for. Each is written out once. */
function arrange(posts: PostView[], order: string, board: Board): string {
  if (order === 'time') return posts.map(formatPost).join('\n\n');
  const groups = new Map<string, PostView[]>();
  for (const post of posts) {
    for (const key of order === 'author' ? [post.author] : post.threads.map((id) => `Thread #${id}, started by ${board.authorName(id)}`)) groups.set(key, [...(groups.get(key) ?? []), post]);
  }
  const written = new Set<number>();
  return [...groups].map(([title, members]) => [title, ...members.map((post) => {
    if (written.has(post.id)) return `#${post.id} ${post.author}: written out above.`;
    written.add(post.id);
    return formatPost(post);
  })].join('\n\n')).join('\n\n');
}

/** The newest posts that fit, oldest first, and the ones left out. */
export function newest(posts: PostView[], max: number): { posts: PostView[]; omitted: PostView[] } {
  let room = max;
  let from = posts.length;
  while (from > 0 && formatPost(posts[from - 1]!).length <= room) room -= formatPost(posts[from -= 1]!).length;
  return { posts: posts.slice(from), omitted: posts.slice(0, from) };
}
