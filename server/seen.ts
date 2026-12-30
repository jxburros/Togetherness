import type { Db } from './db.js';

/**
 * What was in front of a post's author when the post was written, from the
 * record each model call leaves. A model cannot take anything in while it is
 * responding, so the moment its prompt was gathered divides what it could have
 * known from what it could not.
 *
 * "In front of it" means in that call's prompt. It says nothing about whether
 * the author took it into account.
 */
export interface Seen {
  postId: number;
  gatheredAt: number;
  turn: number;
  /** Post numbers: with their text in the prompt, told of only, and there but not even told of. */
  full: number[];
  alert: number[];
  available: number[];
  /** Posted while the author was writing. */
  meanwhile: number[];
  /** How many came after the post. */
  after: number;
  files: { part: Array<{ path: string; revision: string; lines: string }>; full: Array<{ path: string; revision: string }>; alert: string[]; meanwhile: Array<{ path: string; by: string }> };
  /** What the author did earlier in the same turn. */
  earlier: Array<{ at: number; what: string }>;
}

const MAX_EARLIER = 40;

/** The post, and every post in the answer, by its number in the run. Null for posts by the user or the runner, and on runs from before calls were recorded. */
export function seenBy(db: Db, runId: string, number: number): Seen | null {
  const post = db.get<{ id: number; author_id: string; call_id: number | null; created_at: number }>('SELECT id, author_id, call_id, created_at FROM posts WHERE run_id = ? AND number = ?', runId, number);
  if (!post || post.call_id === null) return null;
  const call = db.get<{ id: number; turn: number; gathered_at: number; last_post_id: number; last_change_id: number }>('SELECT * FROM calls WHERE id = ?', post.call_id);
  if (!call) return null;
  const items = db.all<{ kind: string; ref: string; revision: string | null; level: string; how: string }>(
    'SELECT kind, ref, revision, level, how FROM context_items WHERE run_id = ? AND agent_id = ? AND from_call <= ? AND (until_call IS NULL OR until_call > ?) ORDER BY id', runId, post.author_id, call.id, call.id,
  );
  const level = (kind: string, wanted: string) => new Set(items.filter((item) => item.kind === kind && item.level === wanted).map((item) => item.ref));
  const [full, alert] = [level('post', 'full'), level('post', 'alert')];
  const others = db.all<{ id: number; number: number }>('SELECT id, number FROM posts WHERE run_id = ? AND id != ? ORDER BY id', runId, post.id);
  const before = others.filter((other) => other.id <= call.last_post_id);
  const those = (posts: typeof others, which: (id: number) => boolean) => posts.filter((other) => which(other.id)).map((other) => other.number);
  const versions = new Map(items.filter((item) => item.kind === 'file' && item.level === 'full').map((item) => [item.ref, item.revision ?? '']));
  const changes = db.all<{ path: string; agent_name: string }>('SELECT DISTINCT path, agent_name FROM file_changes WHERE run_id = ? AND id > ? AND ts <= ? AND agent_id != ? ORDER BY id', runId, call.last_change_id, post.created_at, post.author_id);
  const begun = db.get<{ at: number }>('SELECT MIN(gathered_at) AS at FROM calls WHERE run_id = ? AND agent_id = ? AND turn = ?', runId, post.author_id, call.turn)!.at;
  return {
    postId: number,
    gatheredAt: call.gathered_at,
    turn: call.turn,
    full: those(before, (id) => full.has(String(id))),
    alert: those(before, (id) => !full.has(String(id)) && alert.has(String(id))),
    available: those(before, (id) => !full.has(String(id)) && !alert.has(String(id))),
    meanwhile: those(others, (id) => id > call.last_post_id && id < post.id),
    after: those(others, (id) => id > post.id).length,
    files: {
      part: items.filter(item => item.kind === 'file' && item.level === 'part' && versions.get(item.ref) !== item.revision).map(item => ({ path: item.ref, revision: item.revision ?? '', lines: item.how })),
      full: [...versions].map(([path, revision]) => ({ path, revision })),
      alert: [...level('file', 'alert')].filter((path) => !versions.has(path) && !level('file', 'part').has(path)),
      meanwhile: changes.map((change) => ({ path: change.path, by: change.agent_name })),
    },
    earlier: db.all<{ ts: number; summary: string }>(
      "SELECT ts, summary FROM activity WHERE run_id = ? AND agent_id = ? AND ts >= ? AND ts < ? AND kind NOT IN ('turn', 'provider', 'run') ORDER BY id DESC LIMIT ?", runId, post.author_id, begun, call.gathered_at, MAX_EARLIER,
    ).reverse().map((entry) => ({ at: entry.ts, what: entry.summary })),
  };
}
