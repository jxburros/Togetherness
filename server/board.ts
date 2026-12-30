import type { Db } from './db.js';
import { parseJson } from './db.js';
import type { EventHub } from './events.js';
import { findName } from './names.js';
import { normalizeRelative } from './workspace.js';

export const USER_ID = 'user';
export const SYSTEM_ID = 'system';
export const DEFAULT_MAX_POST_CHARS = 8000;

export class BoardError extends Error {}

export interface Participant {
  id: string;
  name: string;
}

export interface PostRow {
  /** For good, and unique across runs. Other tables and the lists below refer to posts by it. */
  id: number;
  /** What the post is called in its run: 1 for the first. */
  number: number;
  run_id: string;
  author_id: string;
  author_name: string;
  kind: string;
  thread_id: number | null;
  reply_to: number | null;
  body: string;
  mentions: string;
  file_refs: string;
  created_at: number;
  ask: string | null;
  handoff_id: number | null;
  /** JSON lists, null when there is at most one of each. */
  threads: string | null;
  replies_to: string | null;
  written_unseen: string | null;
  call_id: number | null;
}

export type MarkKind = 'responding' | 'on_it';

/** What somebody said they are doing about a post. Not an answer to it. */
export interface MarkView {
  id: number;
  postId: number;
  authorId: string;
  author: string;
  kind: MarkKind;
  at: number;
  /** Work that was taken and finished stays on the post. */
  done: boolean;
}

interface MarkRow { id: number; post_id: number; author_id: string; author_name: string; kind: MarkKind; at: number; ended_at: number | null; ended_why: string | null }

/** A file, or a place in it, that a post points at. */
export interface FileRef {
  path: string;
  start: number | null;
  end: number | null;
  /** The file's revision when the post was made, so line numbers can be shown against the text they were about. */
  revision: string | null;
}

/** What a post asks of the people it mentions. An empty choice list asks only for an acknowledgement. */
export interface Ask {
  choices: string[];
  /** Ids of the people asked. */
  of: string[];
}

export interface ResponseView {
  authorId: string;
  author: string;
  /** Null for a plain acknowledgement. */
  choice: string | null;
  note: string | null;
  at: number;
}

interface ResponseRow {
  id: number;
  post_id: number;
  author_id: string;
  author_name: string;
  choice: string | null;
  note: string | null;
  created_at: number;
}

export interface PostView {
  /** Its number in the run. Every other post number in a view is one too. */
  id: number;
  /** Its id for good, unique across runs. */
  uid: number;
  authorId: string;
  author: string;
  kind: string;
  threadId: number;
  /** Every thread the post is in; `threadId` is the first. */
  threads: number[];
  replyTo: number | null;
  /** Every post it answers; `replyTo` is the first. */
  repliesTo: number[];
  /** Posts in its threads that went up while it was being written, so its author cannot have seen them. */
  unseen: number[];
  /** When the prompt of the call that wrote it was gathered. Null for the user's and the runner's posts, and on older runs. */
  startedAt: number | null;
  marks: MarkView[];
  body: string;
  mentions: string[];
  files: FileRef[];
  at: number;
  ask: { choices: string[]; of: string[]; waitingOn: string[] } | null;
  responses: ResponseView[];
  /** Set on the runner's announcement of a handoff: the handoff's number in the run. */
  handoffId: number | null;
}

export interface Notification {
  id: number;
  /** 'broadcast' and 'ack' wake nobody; the rest are addressed. */
  reason: 'mention' | 'reply' | 'broadcast' | 'user' | 'handoff' | 'runner' | 'answer' | 'ack';
  post: PostView;
  /** For 'answer' and 'ack': the response itself. `post` is then the post it responds to. */
  response?: ResponseView;
  /** The post this one answers and the post that opened the thread, when they are different posts. */
  context: PostView[];
}

export interface NewPost {
  body: unknown;
  /** A post number, or a list of them. */
  replyTo?: unknown;
  /** With a parent that is in several threads: the one to stay in. */
  thread?: unknown;
  mentions?: unknown;
  files?: unknown;
  /** 'acknowledge', 'yes_no' or 'choice' (with `choices`). */
  ask?: unknown;
  choices?: unknown;
}

const MAX_REPLIES = 10;
const MAX_CHOICES = 8;
const MAX_CHOICE_CHARS = 80;
const MAX_NOTE_CHARS = 300;

/** Read "src/app.js", "src/app.js:40", "src/app.js:40-60" or "src/app.js#L40-L60". */
export function parseFileRef(raw: unknown): { path: string; start: number | null; end: number | null } {
  const text = typeof raw === 'string' ? raw.trim() : '';
  const match = /^(.+?)(?::|#)L?(\d{1,7})(?:-L?(\d{1,7}))?$/.exec(text);
  const path = normalizeRelative(match ? match[1] : text).join('/');
  if (!match) return { path, start: null, end: null };
  const a = Math.max(1, Number(match[2]));
  const b = match[3] ? Math.max(1, Number(match[3])) : a;
  return { path, start: Math.min(a, b), end: Math.max(a, b) };
}

/** The same notation back, for text shown to agents. */
export function formatFileRef(ref: FileRef): string {
  if (ref.start === null) return ref.path;
  return `${ref.path}:${ref.start}${ref.end !== null && ref.end !== ref.start ? `-${ref.end}` : ''}`;
}

function responseView(row: ResponseRow): ResponseView {
  return { authorId: row.author_id, author: row.author_name, choice: row.choice, note: row.note, at: row.created_at };
}

const threadsOf = (row: PostRow): number[] => parseJson<number[] | null>(row.threads, null) ?? [row.thread_id ?? row.id];
const parentsOf = (row: PostRow): number[] => parseJson<number[] | null>(row.replies_to, null) ?? (row.reply_to === null ? [] : [row.reply_to]);

function toView(row: PostRow, names: Map<string, string>, responses: ResponseRow[], marks: MarkRow[], startedAt: number | null, numberOf: (id: number) => number, handoff: number | null): PostView {
  const ask = parseJson<Ask | null>(row.ask, null);
  const nameOf = (id: string) => names.get(id) ?? id;
  const responded = new Set(responses.map((response) => response.author_id));
  return {
    id: row.number,
    uid: row.id,
    authorId: row.author_id,
    author: row.author_name,
    kind: row.kind,
    threadId: numberOf(row.thread_id ?? row.id),
    threads: threadsOf(row).map(numberOf),
    replyTo: row.reply_to === null ? null : numberOf(row.reply_to),
    repliesTo: parentsOf(row).map(numberOf),
    unseen: parseJson<number[]>(row.written_unseen, []).map(numberOf),
    startedAt,
    marks: marks.map((mark) => ({ id: mark.id, postId: row.number, authorId: mark.author_id, author: mark.author_name, kind: mark.kind, at: mark.at, done: mark.ended_why === 'done' })),
    body: row.body,
    mentions: parseJson<string[]>(row.mentions, []).map(nameOf),
    // Runs from before line references stored plain paths.
    files: parseJson<Array<string | FileRef>>(row.file_refs, []).map((ref) => (typeof ref === 'string' ? { path: ref, start: null, end: null, revision: null } : ref)),
    at: row.created_at,
    ask: ask ? { choices: ask.choices, of: ask.of.map(nameOf), waitingOn: ask.of.filter((id) => !responded.has(id)).map(nameOf) } : null,
    responses: responses.map(responseView),
    handoffId: handoff,
  };
}

/**
 * The message board: the one place agents talk to each other. Posts, replies
 * and addressed mentions are stored durably, and each post produces
 * notifications that are held in the recipient's inbox until the runner hands
 * them over: with the results of the agent's next tool calls if it is in the
 * middle of a turn, otherwise at the start of its next one.
 *
 * Who is notified:
 *  - anyone the post mentions;
 *  - for a reply, the author of the post it answers and the author of the thread;
 *  - posts by the user reach whoever they mention, or everyone if nobody.
 * Those are "addressed" and wake a waiting agent at once.
 *
 * A new thread from an agent with no mentions is "unaddressed". It still goes
 * into every teammate's inbox, but it interrupts nobody: the runner hands it
 * over the next time that agent takes a turn anyway, in a periodic digest, or
 * when the run would otherwise go idle. That keeps a chatty board from costing
 * a model call per post per agent.
 *
 * A post can ask the people it mentions to acknowledge it or to pick one of a
 * few answers. An answer to a question wakes whoever asked. An acknowledgement
 * wakes nobody until the last one asked for is in.
 */
export class Board {
  private onNotify: (agentId: string, reason: Notification['reason']) => void = () => undefined;
  /** Whose answers go to whom, for an agent whose work was taken over: by id. */
  private heirs = new Map<string, string>();

  /** Longest post an agent or the user may publish; the run controller keeps it current. */
  maxPostChars = DEFAULT_MAX_POST_CHARS;
  /** When true, unaddressed posts wake agents like addressed ones (a digest interval of zero). */
  unaddressedWakes = false;
  /** Current revision of a file, or null; the run controller points this at the workspace. */
  revisionOf: (path: string) => string | null = () => null;

  constructor(private db: Db, private hub: EventHub, readonly runId: string, private agents: Participant[]) {}

  setNotifier(fn: (agentId: string, reason: Notification['reason']) => void): void {
    this.onNotify = fn;
  }

  /** Somebody joined the team after the run began: a standby agent that was activated. From now on it can be mentioned and gets posts. */
  join(agent: Participant): void {
    if (!this.agents.some((other) => other.id === agent.id)) this.agents.push(agent);
  }

  private names(): Map<string, string> {
    const map = new Map(this.agents.map((agent) => [agent.id, agent.name]));
    map.set(USER_ID, 'Jeffrey');
    return map;
  }

  private resolveMentions(input: unknown, authorId: string): string[] {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input)) throw new BoardError('mentions must be a list of agent names.');
    const ids = new Set<string>();
    for (const raw of input) {
      const wanted = String(raw).trim().replace(/^@/, '').toLowerCase();
      if (!wanted) continue;
      if (wanted === 'all' || wanted === 'everyone' || wanted === 'team') {
        for (const agent of this.agents) if (agent.id !== authorId) ids.add(agent.id);
        continue;
      }
      if (wanted === 'jeffrey' && authorId !== USER_ID && !this.agents.some((candidate) => candidate.name.toLowerCase() === wanted)) {
        ids.add(USER_ID);
        continue;
      }
      const name = findName(this.agents.map((candidate) => candidate.name), raw);
      const agent = this.agents.find((candidate) => candidate.name === name);
      if (!agent) throw new BoardError(`Nobody on this run is called "${String(raw)}". Agents: ${this.agents.map((a) => a.name).join(', ')}.`);
      if (agent.id !== authorId) ids.add(agent.id);
    }
    return [...ids];
  }

  private resolveFiles(input: unknown): FileRef[] {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input)) throw new BoardError('files must be a list of relative paths.');
    // File references are just pointers; they are checked for shape, not existence.
    const refs = new Map<string, FileRef>();
    for (const raw of input) {
      const ref: FileRef = { ...parseFileRef(raw), revision: null };
      ref.revision = this.revisionOf(ref.path);
      refs.set(formatFileRef(ref), ref);
    }
    return [...refs.values()].slice(0, 20);
  }

  private resolveAsk(input: NewPost, mentions: string[], authorId: string): Ask | null {
    const kind = input.ask === undefined || input.ask === null || input.ask === '' ? (Array.isArray(input.choices) && input.choices.length ? 'choice' : null) : String(input.ask);
    if (!kind) return null;
    let choices: string[];
    if (kind === 'acknowledge') choices = [];
    else if (kind === 'yes_no') choices = ['Yes', 'No'];
    else if (kind === 'choice') {
      choices = Array.isArray(input.choices) ? input.choices.map((choice) => String(choice).trim()).filter(Boolean) : [];
      if (choices.length < 2 || choices.length > MAX_CHOICES) throw new BoardError(`A question needs 2 to ${MAX_CHOICES} choices.`);
      if (choices.some((choice) => choice.length > MAX_CHOICE_CHARS)) throw new BoardError(`A choice may be at most ${MAX_CHOICE_CHARS} characters.`);
      if (new Set(choices.map((choice) => choice.toLowerCase())).size !== choices.length) throw new BoardError('The choices must all be different.');
    } else throw new BoardError('ask must be acknowledge, yes_no or choice.');
    // The user's posts go to everyone when they name nobody; an agent has to say who it is asking.
    const of = mentions.length ? mentions : authorId === USER_ID ? this.agents.map((agent) => agent.id) : [];
    if (!of.length) throw new BoardError('Mention who should answer: "ask" needs at least one name in mentions.');
    return { choices, of };
  }

  private responsesTo(postId: number): ResponseRow[] {
    return this.db.all<ResponseRow>('SELECT * FROM responses WHERE post_id = ? ORDER BY id', postId);
  }

  private view(row: PostRow, names = this.names()): PostView {
    const marks = this.db.all<MarkRow>("SELECT * FROM marks WHERE post_id = ? AND (ended_at IS NULL OR ended_why = 'done') ORDER BY id", row.id);
    const started = row.call_id === null ? null : this.db.get<{ at: number }>('SELECT gathered_at AS at FROM calls WHERE id = ?', row.call_id)?.at ?? null;
    return toView(row, names, this.responsesTo(row.id), marks, started, this.numberOf, this.handoffNumber(row.handoff_id));
  }

  /** The same for many posts, without asking the database about each. */
  private views(rows: PostRow[]): PostView[] {
    for (const row of rows) this.numbers.set(row.id, row.number);
    const names = this.names();
    const by = <T extends { post_id: number }>(found: T[]) => {
      const map = new Map<number, T[]>();
      for (const row of found) map.set(row.post_id, [...(map.get(row.post_id) ?? []), row]);
      return map;
    };
    const responses = by(this.db.all<ResponseRow>('SELECT * FROM responses WHERE run_id = ? ORDER BY id', this.runId));
    const marks = by(this.db.all<MarkRow>("SELECT * FROM marks WHERE run_id = ? AND (ended_at IS NULL OR ended_why = 'done') ORDER BY id", this.runId));
    const started = new Map(this.db.all<{ id: number; at: number }>('SELECT p.id, c.gathered_at AS at FROM posts p JOIN calls c ON c.id = p.call_id WHERE p.run_id = ?', this.runId).map((row) => [row.id, row.at]));
    return rows.map((row) => toView(row, names, responses.get(row.id) ?? [], marks.get(row.id) ?? [], started.get(row.id) ?? null, this.numberOf, this.handoffNumber(row.handoff_id)));
  }

  /** By number. None of this ever changes. */
  private authors = new Map<number, { id: string; name: string }>();
  private author(number: number): { id: string; name: string } | null {
    const known = this.authors.get(number);
    if (known) return known;
    const row = this.row(number);
    if (!row) return null;
    const author = { id: row.author_id, name: row.author_name };
    this.authors.set(number, author);
    return author;
  }

  private numbers = new Map<number, number>();
  /** What the post with this id is called in the run. */
  readonly numberOf = (id: number): number => {
    let number = this.numbers.get(id);
    if (number === undefined) {
      number = this.byId(id)?.number ?? id;
      this.numbers.set(id, number);
    }
    return number;
  };

  private handoffs = new Map<number, number>();
  private handoffNumber(id: number | null): number | null {
    if (id === null) return null;
    let number = this.handoffs.get(id);
    if (number === undefined) {
      number = this.db.get<{ number: number }>('SELECT number FROM handoffs WHERE id = ?', id)?.number ?? id;
      this.handoffs.set(id, number);
    }
    return number;
  }

  private byId(id: number): PostRow | undefined {
    return this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', id);
  }

  authorOf(number: number): string | null {
    return this.author(number)?.id ?? null;
  }

  authorName(number: number): string {
    return this.author(number)?.name ?? 'somebody';
  }

  /** A post by its number, as people and agents name it. */
  private row(given: unknown): PostRow | undefined {
    const number = Number(given);
    return this.db.get<PostRow>('SELECT * FROM posts WHERE run_id = ? AND number = ?', this.runId, Number.isInteger(number) ? number : -1);
  }

  /** The posts a new one answers, and the threads that puts it in, by id. */
  private resolveParents(input: NewPost): { parents: PostRow[]; threads: number[] } {
    const given = (Array.isArray(input.replyTo) ? input.replyTo : [input.replyTo]).filter((id) => id !== undefined && id !== null && id !== '');
    if (given.length > MAX_REPLIES) throw new BoardError(`A post may answer at most ${MAX_REPLIES} others.`);
    const parents: PostRow[] = [];
    for (const id of given) {
      const parent = this.row(id);
      if (!parent) throw new BoardError(`There is no post #${String(id)} to reply to.`);
      if (!parents.some((other) => other.id === parent.id)) parents.push(parent);
    }
    let threads = [...new Set(parents.flatMap(threadsOf))];
    if (input.thread !== undefined && input.thread !== null && input.thread !== '') {
      const only = this.row(input.thread)?.id ?? -1;
      if (!threads.includes(only)) throw new BoardError(threads.length ? `The posts you are replying to are in thread ${threads.map((id) => `#${this.numberOf(id)}`).join(' and ')}, not #${String(input.thread)}.` : 'thread goes with reply_to.');
      threads = [only];
    }
    return { parents, threads };
  }

  post(author: Participant, input: NewPost, kind: 'post' | 'system' = 'post', /** Both by id, not number. */ system: { to?: string[]; reason?: 'handoff' | 'runner' | 'broadcast'; handoffId?: number } = {}, call: { id: number; lastPost: number } | null = null): PostView {
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    if (!body) throw new BoardError('A post needs a body.');
    if (body.length > this.maxPostChars) throw new BoardError(`A post may be at most ${this.maxPostChars} characters. Put long content in a file and reference it.`);
    const { parents, threads } = this.resolveParents(input);
    const mentions = this.resolveMentions(input.mentions, author.id);
    const files = this.resolveFiles(input.files);
    const ask = kind === 'system' ? null : this.resolveAsk(input, mentions, author.id);

    const recipients = new Map<string, Notification['reason']>();
    const add = (id: string, reason: Notification['reason']) => {
      if (id === author.id || !this.agents.some((agent) => agent.id === id)) return;
      if (!recipients.has(id)) recipients.set(id, reason);
    };
    if (kind === 'system') {
      for (const id of system.to ?? []) add(id, system.reason ?? 'runner');
    } else {
      for (const id of mentions) add(id, 'mention');
      if (parents.length) {
        // A reply that names teammates is for them. Waking everyone behind a long thread as well makes its first author pay for every post in it.
        const reason = mentions.some((id) => id !== USER_ID) ? 'broadcast' : 'reply';
        for (const parent of parents) add(parent.author_id, reason);
        for (const thread of threads) add(this.byId(thread)?.author_id ?? '', reason);
      }
      if (author.id === USER_ID && mentions.length === 0) for (const agent of this.agents) add(agent.id, 'user');
      if (author.id !== USER_ID && !parents.length && mentions.length === 0) for (const agent of this.agents) add(agent.id, 'broadcast');
    }

    const unseen = call && threads.length
      ? this.db.all<PostRow>("SELECT * FROM posts WHERE run_id = ? AND id > ? AND author_id != ? AND kind = 'post' ORDER BY id", this.runId, call.lastPost, author.id).filter((other) => threadsOf(other).some((thread) => threads.includes(thread))).map((other) => other.id)
      : [];
    const now = Date.now();
    const id = this.db.tx(() => {
      const inserted = this.db.run(
        'INSERT INTO posts (run_id, author_id, author_name, kind, thread_id, reply_to, body, mentions, file_refs, created_at, ask, handoff_id, threads, replies_to, written_unseen, call_id, number) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, (SELECT COALESCE(MAX(number), 0) + 1 FROM posts WHERE run_id = ?))',
        this.runId, author.id, author.name, kind, threads[0] ?? null, parents[0]?.id ?? null, body, JSON.stringify(mentions), JSON.stringify(files), now, ask ? JSON.stringify(ask) : null, system.handoffId ?? null,
        threads.length > 1 ? JSON.stringify(threads) : null, parents.length > 1 ? JSON.stringify(parents.map((parent) => parent.id)) : null, unseen.length ? JSON.stringify(unseen) : null, call?.id ?? null, this.runId,
      ).lastInsertRowid;
      for (const parent of parents) this.endMarks(author.id, 'responding', 'posted', parent.id);
      for (const [agentId, reason] of recipients) {
        this.db.run('INSERT INTO notifications (run_id, agent_id, post_id, reason) VALUES (?, ?, ?, ?)', this.runId, agentId, inserted, reason);
      }
      return inserted;
    });
    this.hub.emit(`run:${this.runId}`);
    // Only addressed posts wake anyone; unaddressed ones wait for the digest.
    for (const [agentId, reason] of recipients) if (reason !== 'broadcast' || this.unaddressedWakes) this.onNotify(agentId, reason);
    return this.view(this.byId(id)!);
  }

  /** Acknowledge a post, or answer the question it asks. Responding again replaces the earlier response. */
  respond(author: Participant, input: { postId: unknown; choice?: unknown; note?: unknown; /** Answers without picking, where a choice was asked for: it was not sure enough. */ abstain?: boolean }): PostView {
    const row = this.row(input.postId);
    if (!row) throw new BoardError(`There is no post #${String(input.postId)} to respond to.`);
    if (row.author_id === author.id) throw new BoardError('That is your own post.');
    const ask = parseJson<Ask | null>(row.ask, null);
    const given = typeof input.choice === 'string' ? input.choice.trim() : '';
    let choice: string | null = null;
    if (ask?.choices.length && input.abstain === true) {
      choice = null;
    } else if (ask?.choices.length) {
      choice = ask.choices.find((candidate) => candidate.toLowerCase() === given.toLowerCase()) ?? null;
      if (!choice) throw new BoardError(`Post #${row.number} asks for one of: ${ask.choices.join(', ')}. Pass one of them as choice.`);
    } else if (given && !/^(ok|okay|ack|acknowledged?)$/i.test(given)) {
      throw new BoardError(`Post #${row.number} is not a question with choices. Leave choice out to acknowledge it, or reply with post_message.`);
    }
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
    if (note && note.length > MAX_NOTE_CHARS) throw new BoardError(`A note may be at most ${MAX_NOTE_CHARS} characters; use post_message to say more.`);
    const earlier = this.responsesTo(row.id).find((response) => response.author_id === author.id);
    if (earlier && earlier.choice === choice && earlier.note === note) return this.view(row);

    const now = Date.now();
    // The answers to an agent whose work was taken over go to whoever has it now.
    const asker = this.agents.find((agent) => agent.id === (this.heirs.get(row.author_id) ?? row.author_id));
    const wakes = this.db.tx(() => {
      this.db.run('DELETE FROM responses WHERE post_id = ? AND author_id = ?', row.id, author.id);
      const responseId = this.db.run(
        'INSERT INTO responses (run_id, post_id, author_id, author_name, choice, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        this.runId, row.id, author.id, author.name, choice, note, now,
      ).lastInsertRowid;
      if (earlier) this.db.run('DELETE FROM notifications WHERE response_id = ? AND delivered_at IS NULL', earlier.id);
      this.endMarks(author.id, 'responding', 'posted', row.id);
      if (!asker) return false;
      const responded = new Set(this.responsesTo(row.id).map((response) => response.author_id));
      const complete = !!ask && ask.of.includes(author.id) && ask.of.every((id) => responded.has(id));
      const wake = choice !== null || note !== null || complete;
      this.db.run('INSERT INTO notifications (run_id, agent_id, post_id, reason, response_id) VALUES (?, ?, ?, ?, ?)', this.runId, asker.id, row.id, wake ? 'answer' : 'ack', responseId);
      return wake;
    });
    this.hub.emit(`run:${this.runId}`);
    if (asker && wakes) this.onNotify(asker.id, 'answer');
    return this.view(row);
  }

  // ---- marks -----------------------------------------------------------

  private endMarks(authorId: string, kind: MarkKind, why: string, postId?: number): number {
    return this.db.run('UPDATE marks SET ended_at = ?, ended_why = ? WHERE run_id = ? AND author_id = ? AND kind = ? AND ended_at IS NULL AND (? IS NULL OR post_id = ?)', Date.now(), why, this.runId, authorId, kind, postId ?? null, postId ?? null).changes;
  }

  /** Say what this person is doing about a post, or that it is over. Wakes nobody and holds nobody back. */
  mark(author: Participant, input: { postId: unknown; mark: unknown }): PostView {
    const row = this.row(input.postId);
    if (!row) throw new BoardError(`There is no post #${String(input.postId)}.`);
    const { mark } = input;
    if (mark === 'responding' || mark === 'on_it') {
      const already = this.db.get('SELECT 1 FROM marks WHERE post_id = ? AND author_id = ? AND kind = ? AND ended_at IS NULL', row.id, author.id, mark);
      if (!already) this.db.run('INSERT INTO marks (run_id, post_id, author_id, author_name, kind, at) VALUES (?, ?, ?, ?, ?, ?)', this.runId, row.id, author.id, author.name, mark, Date.now());
    } else if (mark === 'done') {
      if (!this.endMarks(author.id, 'on_it', 'done', row.id)) throw new BoardError(`You have not marked #${row.number} as on_it.`);
    } else if (mark === 'none') {
      const ended = this.endMarks(author.id, 'on_it', 'dropped', row.id) + this.endMarks(author.id, 'responding', 'dropped', row.id);
      if (!ended) throw new BoardError(`You have no mark on #${row.number}.`);
    } else throw new BoardError('mark must be responding, on_it, done or none.');
    this.hub.emit(`run:${this.runId}`);
    return this.view(row);
  }

  /** The author's turn is over, so it is no longer writing a reply. */
  stopResponding(authorId: string): void {
    this.endMarks(authorId, 'responding', 'turn');
  }

  /** The author cannot go on, so nothing is being done about what it took. */
  left(authorId: string): void {
    this.endMarks(authorId, 'responding', 'left');
    this.endMarks(authorId, 'on_it', 'left');
  }

  /** Marks as they stand, by everyone, oldest first: under way, or work that was finished. */
  marks(): MarkView[] {
    return this.db.all<MarkRow>("SELECT * FROM marks WHERE run_id = ? AND (ended_at IS NULL OR ended_why = 'done') ORDER BY id", this.runId)
      .map((mark) => ({ id: mark.id, postId: this.numberOf(mark.post_id), authorId: mark.author_id, author: mark.author_name, kind: mark.kind, at: mark.at, done: mark.ended_why === 'done' }));
  }

  // ---- work that passes from one agent to another ------------------------

  /** Posts addressed to this agent that it has not been shown, oldest first. */
  unshown(agentId: string): PostView[] {
    const names = this.names();
    return this.db.all<PostRow>("SELECT p.* FROM notifications n JOIN posts p ON p.id = n.post_id WHERE n.run_id = ? AND n.agent_id = ? AND n.delivered_at IS NULL AND n.response_id IS NULL AND n.reason NOT IN ('broadcast', 'ack') AND p.kind = 'post' ORDER BY p.id", this.runId, agentId)
      .map((row) => this.view(row, names));
  }

  /** Posts this agent marked "on it" and neither finished nor dropped: the mark is still open, or ended because the agent could not go on. */
  takenOn(agentId: string): PostView[] {
    const names = this.names();
    return this.db.all<PostRow>("SELECT DISTINCT p.* FROM marks m JOIN posts p ON p.id = m.post_id WHERE m.run_id = ? AND m.author_id = ? AND m.kind = 'on_it' AND (m.ended_at IS NULL OR m.ended_why = 'left') ORDER BY p.id", this.runId, agentId)
      .map((row) => this.view(row, names));
  }

  lastPostBy(authorId: string): PostView | null {
    const row = this.db.get<PostRow>("SELECT * FROM posts WHERE run_id = ? AND author_id = ? AND kind = 'post' ORDER BY id DESC LIMIT 1", this.runId, authorId);
    return row ? this.view(row) : null;
  }

  /**
   * An agent's work goes to another: the "on it" marks it left, the questions
   * that waited for its answer, and from now on the answers to its own
   * questions. Returns the numbers of the posts whose question moved.
   */
  passWork(from: Participant, to: Participant): number[] {
    const moved: number[] = [];
    this.db.tx(() => {
      for (const post of this.takenOn(from.id)) {
        this.db.run("UPDATE marks SET ended_at = COALESCE(ended_at, ?), ended_why = 'passed' WHERE post_id = ? AND author_id = ? AND kind = 'on_it' AND (ended_at IS NULL OR ended_why = 'left')", Date.now(), post.uid, from.id);
        if (!this.db.get("SELECT 1 FROM marks WHERE post_id = ? AND author_id = ? AND kind = 'on_it' AND ended_at IS NULL", post.uid, to.id)) this.db.run("INSERT INTO marks (run_id, post_id, author_id, author_name, kind, at) VALUES (?, ?, ?, ?, 'on_it', ?)", this.runId, post.uid, to.id, to.name, Date.now());
      }
      for (const row of this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? AND ask IS NOT NULL ORDER BY id', this.runId)) {
        const ask = parseJson<Ask | null>(row.ask, null);
        if (!ask?.of.includes(from.id) || this.responsesTo(row.id).some((response) => response.author_id === from.id)) continue;
        // Whoever asked cannot answer itself, and nobody answers twice.
        const of = ask.of.flatMap((id) => (id !== from.id ? [id] : row.author_id === to.id || ask.of.includes(to.id) ? [] : [to.id]));
        this.db.run('UPDATE posts SET ask = ? WHERE id = ?', JSON.stringify({ ...ask, of }), row.id);
        if (of.includes(to.id) && !ask.of.includes(to.id)) moved.push(row.number);
      }
    });
    this.heirs.set(from.id, to.id);
    // Whoever took over from this agent earlier now answers to the new one too.
    for (const [earlier, heir] of this.heirs) if (heir === from.id) this.heirs.set(earlier, to.id);
    this.hub.emit(`run:${this.runId}`);
    return moved;
  }

  /** The work was given back, so answers go to the agent itself again. */
  endPassing(from: Participant): void {
    this.heirs.delete(from.id);
  }

  /** A post that named nobody turns out to concern this agent: it is handed over as one addressed to it. Returns false when the agent has it already. */
  address(postUid: number, agentId: string): boolean {
    const changed = this.db.run("UPDATE notifications SET reason = 'mention' WHERE run_id = ? AND post_id = ? AND agent_id = ? AND delivered_at IS NULL AND reason = 'broadcast'", this.runId, postUid, agentId).changes > 0;
    if (changed) this.onNotify(agentId, 'mention');
    return changed;
  }

  /** Posts that still wait for a response from this person, oldest first. */
  owedBy(id: string): PostView[] {
    const names = this.names();
    return this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? AND ask IS NOT NULL ORDER BY id', this.runId)
      .filter((row) => parseJson<Ask | null>(row.ask, null)?.of.includes(id) && !this.responsesTo(row.id).some((response) => response.author_id === id))
      .map((row) => this.view(row, names));
  }

  /** Undelivered notifications addressed to this agent (mentions, replies, messages from the user). */
  hasUnread(agentId: string, /** Leave out posts that name nobody, also on runs where those wake agents. */ addressedOnly = false): boolean {
    const skip = this.unaddressedWakes && !addressedOnly ? "AND reason != 'ack'" : "AND reason NOT IN ('broadcast', 'ack')";
    return !!this.db.get(`SELECT 1 AS present FROM notifications WHERE run_id = ? AND agent_id = ? AND delivered_at IS NULL ${skip} LIMIT 1`, this.runId, agentId);
  }

  /** The ids of those who still have to respond to the post with this number. Null when it is not a post by this person that asks for responses. */
  waitingOn(postNumber: number, authorId: string): string[] | null {
    const row = this.row(postNumber);
    const ask = row?.author_id === authorId ? parseJson<Ask | null>(row.ask, null) : null;
    if (!row || !ask) return null;
    const responded = new Set(this.responsesTo(row.id).map((response) => response.author_id));
    return ask.of.filter((id) => !responded.has(id));
  }

  /** Something undelivered from the user or the runner, which reaches an agent whatever it is waiting for. */
  hasUrgent(agentId: string): boolean {
    return !!this.db.get(
      "SELECT 1 AS present FROM notifications n JOIN posts p ON p.id = n.post_id WHERE n.run_id = ? AND n.agent_id = ? AND n.delivered_at IS NULL AND n.response_id IS NULL AND n.reason != 'broadcast' AND (p.author_id = ? OR p.kind = 'system') LIMIT 1",
      this.runId, agentId, USER_ID,
    );
  }

  /** When the oldest unaddressed post this agent has not yet been shown was posted, or null if there is none. */
  oldestUnaddressed(agentId: string): number | null {
    const row = this.db.get<{ at: number | null }>(
      "SELECT MIN(p.created_at) AS at FROM notifications n JOIN posts p ON p.id = n.post_id WHERE n.run_id = ? AND n.agent_id = ? AND n.delivered_at IS NULL AND n.reason = 'broadcast'",
      this.runId, agentId,
    );
    return row?.at ?? null;
  }

  unreadCount(agentId: string): number {
    return this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM notifications WHERE run_id = ? AND agent_id = ? AND delivered_at IS NULL', this.runId, agentId)?.n ?? 0;
  }

  /** Hand an agent its inbox and mark those notifications delivered. */
  takeNotifications(agentId: string): Notification[] {
    const names = this.names();
    const rows = this.db.all<{ id: number; post_id: number; reason: Notification['reason']; response_id: number | null }>(
      'SELECT id, post_id, reason, response_id FROM notifications WHERE run_id = ? AND agent_id = ? AND delivered_at IS NULL ORDER BY id', this.runId, agentId,
    );
    const now = Date.now();
    const result: Notification[] = [];
    for (const row of rows) {
      const post = this.byId(row.post_id);
      if (!post) continue;
      if (row.response_id !== null) {
        const response = this.db.get<ResponseRow>('SELECT * FROM responses WHERE id = ?', row.response_id);
        if (response) result.push({ id: row.id, reason: row.reason, post: this.view(post, names), response: responseView(response), context: [] });
        this.db.run('UPDATE notifications SET delivered_at = ? WHERE id = ?', now, row.id);
        continue;
      }
      const around = new Set([...threadsOf(post), ...parentsOf(post)]);
      around.delete(post.id);
      const context = [...around].map((id) => this.byId(id)).filter((other): other is PostRow => !!other).map((other) => this.view(other, names));
      result.push({ id: row.id, reason: row.reason, post: this.view(post, names), context });
      this.db.run('UPDATE notifications SET delivered_at = ? WHERE id = ?', now, row.id);
    }
    return result;
  }

  /** A bounded window of the most recent posts, oldest first. */
  recent(limit: number, after = 0): PostView[] {
    return this.views(this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? AND number > ? ORDER BY number DESC LIMIT ?', this.runId, after, limit).reverse());
  }

  all(): PostView[] {
    return this.views(this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? ORDER BY id', this.runId));
  }

  /** Posts made after the one with this number, oldest first. */
  after(number: number): PostView[] {
    return this.recent(-1, number);
  }

  has(number: number): boolean {
    return this.row(number) !== undefined;
  }

  /** The number of the newest post. */
  lastPost(): number {
    return this.db.get<{ number: number | null }>('SELECT MAX(number) AS number FROM posts WHERE run_id = ?', this.runId)?.number ?? 0;
  }

  /** The id of the newest post. */
  lastPostId(): number {
    return this.db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM posts WHERE run_id = ?', this.runId)?.id ?? 0;
  }
}
