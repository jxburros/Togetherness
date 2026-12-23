import type { Db } from './db.js';
import { parseJson } from './db.js';
import type { EventHub } from './events.js';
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
  id: number;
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
}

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
  id: number;
  authorId: string;
  author: string;
  kind: string;
  threadId: number;
  replyTo: number | null;
  body: string;
  mentions: string[];
  files: FileRef[];
  at: number;
  ask: { choices: string[]; of: string[]; waitingOn: string[] } | null;
  responses: ResponseView[];
  /** Set on the runner's announcement of a handoff. */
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
  replyTo?: unknown;
  mentions?: unknown;
  files?: unknown;
  /** 'acknowledge', 'yes_no' or 'choice' (with `choices`). */
  ask?: unknown;
  choices?: unknown;
}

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

function toView(row: PostRow, names: Map<string, string>, responses: ResponseRow[]): PostView {
  const ask = parseJson<Ask | null>(row.ask, null);
  const nameOf = (id: string) => names.get(id) ?? id;
  const responded = new Set(responses.map((response) => response.author_id));
  return {
    id: row.id,
    authorId: row.author_id,
    author: row.author_name,
    kind: row.kind,
    threadId: row.thread_id ?? row.id,
    replyTo: row.reply_to,
    body: row.body,
    mentions: parseJson<string[]>(row.mentions, []).map(nameOf),
    // Runs from before line references stored plain paths.
    files: parseJson<Array<string | FileRef>>(row.file_refs, []).map((ref) => (typeof ref === 'string' ? { path: ref, start: null, end: null, revision: null } : ref)),
    at: row.created_at,
    ask: ask ? { choices: ask.choices, of: ask.of.map(nameOf), waitingOn: ask.of.filter((id) => !responded.has(id)).map(nameOf) } : null,
    responses: responses.map(responseView),
    handoffId: row.handoff_id,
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
  private onNotify: (agentId: string) => void = () => undefined;

  /** Longest post an agent or the user may publish; the run controller keeps it current. */
  maxPostChars = DEFAULT_MAX_POST_CHARS;
  /** When true, unaddressed posts wake agents like addressed ones (a digest interval of zero). */
  unaddressedWakes = false;
  /** Current revision of a file, or null; the run controller points this at the workspace. */
  revisionOf: (path: string) => string | null = () => null;

  constructor(private db: Db, private hub: EventHub, readonly runId: string, private agents: Participant[]) {}

  setNotifier(fn: (agentId: string) => void): void {
    this.onNotify = fn;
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
      const agent = this.agents.find((candidate) => candidate.name.toLowerCase() === wanted);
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
    return toView(row, names, this.responsesTo(row.id));
  }

  post(author: Participant, input: NewPost, kind: 'post' | 'system' = 'post', system: { to?: string[]; reason?: 'handoff' | 'runner' | 'broadcast'; handoffId?: number } = {}): PostView {
    const body = typeof input.body === 'string' ? input.body.trim() : '';
    if (!body) throw new BoardError('A post needs a body.');
    if (body.length > this.maxPostChars) throw new BoardError(`A post may be at most ${this.maxPostChars} characters. Put long content in a file and reference it.`);
    let parent: PostRow | undefined;
    if (input.replyTo !== undefined && input.replyTo !== null && input.replyTo !== '') {
      const replyTo = Number(input.replyTo);
      parent = this.db.get<PostRow>('SELECT * FROM posts WHERE run_id = ? AND id = ?', this.runId, Number.isInteger(replyTo) ? replyTo : -1);
      if (!parent) throw new BoardError(`There is no post #${String(input.replyTo)} to reply to.`);
    }
    const mentions = this.resolveMentions(input.mentions, author.id);
    const files = this.resolveFiles(input.files);
    const ask = kind === 'system' ? null : this.resolveAsk(input, mentions, author.id);
    const threadId = parent ? parent.thread_id ?? parent.id : null;

    const recipients = new Map<string, Notification['reason']>();
    const add = (id: string, reason: Notification['reason']) => {
      if (id === author.id || !this.agents.some((agent) => agent.id === id)) return;
      if (!recipients.has(id)) recipients.set(id, reason);
    };
    if (kind === 'system') {
      for (const id of system.to ?? []) add(id, system.reason ?? 'runner');
    } else {
      for (const id of mentions) add(id, 'mention');
      if (parent) {
        // A reply that names teammates is for them. Waking everyone behind a long thread as well makes its first author pay for every post in it.
        const reason = mentions.some((id) => id !== USER_ID) ? 'broadcast' : 'reply';
        add(parent.author_id, reason);
        const root = threadId === parent.id ? parent : this.db.get<PostRow>('SELECT * FROM posts WHERE run_id = ? AND id = ?', this.runId, threadId);
        if (root) add(root.author_id, reason);
      }
      if (author.id === USER_ID && mentions.length === 0) for (const agent of this.agents) add(agent.id, 'user');
      if (author.id !== USER_ID && !parent && mentions.length === 0) for (const agent of this.agents) add(agent.id, 'broadcast');
    }

    const now = Date.now();
    const id = this.db.tx(() => {
      const inserted = this.db.run(
        'INSERT INTO posts (run_id, author_id, author_name, kind, thread_id, reply_to, body, mentions, file_refs, created_at, ask, handoff_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        this.runId, author.id, author.name, kind, threadId, parent?.id ?? null, body, JSON.stringify(mentions), JSON.stringify(files), now, ask ? JSON.stringify(ask) : null, system.handoffId ?? null,
      ).lastInsertRowid;
      for (const [agentId, reason] of recipients) {
        this.db.run('INSERT INTO notifications (run_id, agent_id, post_id, reason) VALUES (?, ?, ?, ?)', this.runId, agentId, inserted, reason);
      }
      return inserted;
    });
    this.hub.emit(`run:${this.runId}`);
    // Only addressed posts wake anyone; unaddressed ones wait for the digest.
    for (const [agentId, reason] of recipients) if (reason !== 'broadcast' || this.unaddressedWakes) this.onNotify(agentId);
    return this.view(this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', id)!);
  }

  /** Acknowledge a post, or answer the question it asks. Responding again replaces the earlier response. */
  respond(author: Participant, input: { postId: unknown; choice?: unknown; note?: unknown }): PostView {
    const postId = Number(input.postId);
    const row = this.db.get<PostRow>('SELECT * FROM posts WHERE run_id = ? AND id = ?', this.runId, Number.isInteger(postId) ? postId : -1);
    if (!row) throw new BoardError(`There is no post #${String(input.postId)} to respond to.`);
    if (row.author_id === author.id) throw new BoardError('That is your own post.');
    const ask = parseJson<Ask | null>(row.ask, null);
    const given = typeof input.choice === 'string' ? input.choice.trim() : '';
    let choice: string | null = null;
    if (ask?.choices.length) {
      choice = ask.choices.find((candidate) => candidate.toLowerCase() === given.toLowerCase()) ?? null;
      if (!choice) throw new BoardError(`Post #${row.id} asks for one of: ${ask.choices.join(', ')}. Pass one of them as choice.`);
    } else if (given && !/^(ok|okay|ack|acknowledged?)$/i.test(given)) {
      throw new BoardError(`Post #${row.id} is not a question with choices. Leave choice out to acknowledge it, or reply with post_message.`);
    }
    const note = typeof input.note === 'string' && input.note.trim() ? input.note.trim() : null;
    if (note && note.length > MAX_NOTE_CHARS) throw new BoardError(`A note may be at most ${MAX_NOTE_CHARS} characters; use post_message to say more.`);
    const earlier = this.responsesTo(row.id).find((response) => response.author_id === author.id);
    if (earlier && earlier.choice === choice && earlier.note === note) return this.view(row);

    const now = Date.now();
    const asker = this.agents.find((agent) => agent.id === row.author_id);
    const wakes = this.db.tx(() => {
      this.db.run('DELETE FROM responses WHERE post_id = ? AND author_id = ?', row.id, author.id);
      const responseId = this.db.run(
        'INSERT INTO responses (run_id, post_id, author_id, author_name, choice, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        this.runId, row.id, author.id, author.name, choice, note, now,
      ).lastInsertRowid;
      if (earlier) this.db.run('DELETE FROM notifications WHERE response_id = ? AND delivered_at IS NULL', earlier.id);
      if (!asker) return false;
      const responded = new Set(this.responsesTo(row.id).map((response) => response.author_id));
      const complete = !!ask && ask.of.includes(author.id) && ask.of.every((id) => responded.has(id));
      const wake = choice !== null || note !== null || complete;
      this.db.run('INSERT INTO notifications (run_id, agent_id, post_id, reason, response_id) VALUES (?, ?, ?, ?, ?)', this.runId, asker.id, row.id, wake ? 'answer' : 'ack', responseId);
      return wake;
    });
    this.hub.emit(`run:${this.runId}`);
    if (asker && wakes) this.onNotify(asker.id);
    return this.view(row);
  }

  /** Posts that still wait for a response from this person, oldest first. */
  owedBy(id: string): PostView[] {
    const names = this.names();
    return this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? AND ask IS NOT NULL ORDER BY id', this.runId)
      .filter((row) => parseJson<Ask | null>(row.ask, null)?.of.includes(id) && !this.responsesTo(row.id).some((response) => response.author_id === id))
      .map((row) => this.view(row, names));
  }

  /** Undelivered notifications addressed to this agent (mentions, replies, messages from the user). */
  hasUnread(agentId: string): boolean {
    const skip = this.unaddressedWakes ? "AND reason != 'ack'" : "AND reason NOT IN ('broadcast', 'ack')";
    return !!this.db.get(`SELECT 1 AS present FROM notifications WHERE run_id = ? AND agent_id = ? AND delivered_at IS NULL ${skip} LIMIT 1`, this.runId, agentId);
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
      const post = this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', row.post_id);
      if (!post) continue;
      if (row.response_id !== null) {
        const response = this.db.get<ResponseRow>('SELECT * FROM responses WHERE id = ?', row.response_id);
        if (response) result.push({ id: row.id, reason: row.reason, post: this.view(post, names), response: responseView(response), context: [] });
        this.db.run('UPDATE notifications SET delivered_at = ? WHERE id = ?', now, row.id);
        continue;
      }
      const context: PostView[] = [];
      const threadId = post.thread_id;
      if (threadId && threadId !== post.id) {
        const root = this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', threadId);
        if (root) context.push(this.view(root, names));
      }
      if (post.reply_to && post.reply_to !== threadId) {
        const parent = this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', post.reply_to);
        if (parent) context.push(this.view(parent, names));
      }
      result.push({ id: row.id, reason: row.reason, post: this.view(post, names), context });
      this.db.run('UPDATE notifications SET delivered_at = ? WHERE id = ?', now, row.id);
    }
    return result;
  }

  /** A bounded window of the most recent posts, oldest first. */
  recent(limit: number, afterId = 0): PostView[] {
    const names = this.names();
    const rows = this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? AND id > ? ORDER BY id DESC LIMIT ?', this.runId, afterId, limit);
    return rows.reverse().map((row) => this.view(row, names));
  }

  all(): PostView[] {
    const names = this.names();
    return this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? ORDER BY id', this.runId).map((row) => this.view(row, names));
  }

  has(id: number): boolean {
    return !!this.db.get('SELECT 1 AS present FROM posts WHERE run_id = ? AND id = ?', this.runId, id);
  }

  lastPostId(): number {
    return this.db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM posts WHERE run_id = ?', this.runId)?.id ?? 0;
  }
}
