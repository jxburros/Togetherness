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
  files: string[];
  at: number;
}

export interface Notification {
  id: number;
  reason: 'mention' | 'reply' | 'broadcast' | 'user' | 'handoff';
  post: PostView;
  /** The post this one answers and the post that opened the thread, when they are different posts. */
  context: PostView[];
}

export interface NewPost {
  body: unknown;
  replyTo?: unknown;
  mentions?: unknown;
  files?: unknown;
}

function toView(row: PostRow, names: Map<string, string>): PostView {
  return {
    id: row.id,
    authorId: row.author_id,
    author: row.author_name,
    kind: row.kind,
    threadId: row.thread_id ?? row.id,
    replyTo: row.reply_to,
    body: row.body,
    mentions: parseJson<string[]>(row.mentions, []).map((id) => names.get(id) ?? id),
    files: parseJson<string[]>(row.file_refs, []),
    at: row.created_at,
  };
}

/**
 * The message board: the one place agents talk to each other. Posts, replies
 * and addressed mentions are stored durably, and each post produces
 * notifications that are held in the recipient's inbox until that agent's next
 * turn picks them up.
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
 */
export class Board {
  private onNotify: (agentId: string) => void = () => undefined;

  /** Longest post an agent or the user may publish; the run controller keeps it current. */
  maxPostChars = DEFAULT_MAX_POST_CHARS;
  /** When true, unaddressed posts wake agents like addressed ones (a digest interval of zero). */
  unaddressedWakes = false;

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
      const agent = this.agents.find((candidate) => candidate.name.toLowerCase() === wanted);
      if (!agent) throw new BoardError(`Nobody on this run is called "${String(raw)}". Agents: ${this.agents.map((a) => a.name).join(', ')}.`);
      if (agent.id !== authorId) ids.add(agent.id);
    }
    return [...ids];
  }

  private resolveFiles(input: unknown): string[] {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input)) throw new BoardError('files must be a list of relative paths.');
    // File references are just pointers; they are checked for shape, not existence.
    return [...new Set(input.map((raw) => normalizeRelative(raw).join('/')))].slice(0, 20);
  }

  post(author: Participant, input: NewPost, kind: 'post' | 'system' = 'post', forceRecipients?: string[]): PostView {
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
    const threadId = parent ? parent.thread_id ?? parent.id : null;

    const recipients = new Map<string, Notification['reason']>();
    const add = (id: string, reason: Notification['reason']) => {
      if (id === author.id || !this.agents.some((agent) => agent.id === id)) return;
      if (!recipients.has(id)) recipients.set(id, reason);
    };
    if (forceRecipients) {
      for (const id of forceRecipients) add(id, 'handoff');
    } else {
      for (const id of mentions) add(id, 'mention');
      if (parent) {
        add(parent.author_id, 'reply');
        const root = threadId === parent.id ? parent : this.db.get<PostRow>('SELECT * FROM posts WHERE run_id = ? AND id = ?', this.runId, threadId);
        if (root) add(root.author_id, 'reply');
      }
      if (author.id === USER_ID && mentions.length === 0) for (const agent of this.agents) add(agent.id, 'user');
      if (author.id !== USER_ID && !parent && mentions.length === 0) for (const agent of this.agents) add(agent.id, 'broadcast');
    }

    const now = Date.now();
    const id = this.db.tx(() => {
      const inserted = this.db.run(
        'INSERT INTO posts (run_id, author_id, author_name, kind, thread_id, reply_to, body, mentions, file_refs, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        this.runId, author.id, author.name, kind, threadId, parent?.id ?? null, body, JSON.stringify(mentions), JSON.stringify(files), now,
      ).lastInsertRowid;
      for (const [agentId, reason] of recipients) {
        this.db.run('INSERT INTO notifications (run_id, agent_id, post_id, reason) VALUES (?, ?, ?, ?)', this.runId, agentId, inserted, reason);
      }
      return inserted;
    });
    this.hub.emit(`run:${this.runId}`);
    // Only addressed posts wake anyone; unaddressed ones wait for the digest.
    for (const [agentId, reason] of recipients) if (reason !== 'broadcast' || this.unaddressedWakes) this.onNotify(agentId);
    return toView(this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', id)!, this.names());
  }

  /** Undelivered notifications addressed to this agent (mentions, replies, messages from the user). */
  hasUnread(agentId: string): boolean {
    const skip = this.unaddressedWakes ? '' : "AND reason != 'broadcast'";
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

  /** Hand an agent its inbox at the start of a turn and mark those notifications delivered. */
  takeNotifications(agentId: string): Notification[] {
    const names = this.names();
    const rows = this.db.all<{ id: number; post_id: number; reason: Notification['reason'] }>(
      'SELECT id, post_id, reason FROM notifications WHERE run_id = ? AND agent_id = ? AND delivered_at IS NULL ORDER BY id', this.runId, agentId,
    );
    const now = Date.now();
    const result: Notification[] = [];
    for (const row of rows) {
      const post = this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', row.post_id);
      if (!post) continue;
      const context: PostView[] = [];
      const threadId = post.thread_id;
      if (threadId && threadId !== post.id) {
        const root = this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', threadId);
        if (root) context.push(toView(root, names));
      }
      if (post.reply_to && post.reply_to !== threadId) {
        const parent = this.db.get<PostRow>('SELECT * FROM posts WHERE id = ?', post.reply_to);
        if (parent) context.push(toView(parent, names));
      }
      result.push({ id: row.id, reason: row.reason, post: toView(post, names), context });
      this.db.run('UPDATE notifications SET delivered_at = ? WHERE id = ?', now, row.id);
    }
    return result;
  }

  /** A bounded window of the most recent posts, oldest first. */
  recent(limit: number, afterId = 0): PostView[] {
    const names = this.names();
    const rows = this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? AND id > ? ORDER BY id DESC LIMIT ?', this.runId, afterId, limit);
    return rows.reverse().map((row) => toView(row, names));
  }

  all(): PostView[] {
    const names = this.names();
    return this.db.all<PostRow>('SELECT * FROM posts WHERE run_id = ? ORDER BY id', this.runId).map((row) => toView(row, names));
  }

  lastPostId(): number {
    return this.db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM posts WHERE run_id = ?', this.runId)?.id ?? 0;
  }
}
