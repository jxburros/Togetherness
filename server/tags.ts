import type { Db } from './db.js';
import { InputError } from './providers.js';

/**
 * The user's own labels for agents. All agents with a tag are a group. Agents
 * are never told of them.
 */

const MAX_TAG_CHARS = 30;
const MAX_TAGS = 20;

function readTag(value: unknown): string {
  const tag = typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';
  if (!tag) throw new InputError('A tag needs a name.');
  if (tag.length > MAX_TAG_CHARS || tag.includes(',')) throw new InputError(`A tag is at most ${MAX_TAG_CHARS} characters, without commas.`);
  return tag;
}

const readTags = (value: unknown): string[] => {
  if (!Array.isArray(value)) throw new InputError('Tags must be a list.');
  return value.map(readTag);
};

/** A tag that exists keeps the way it was first written. */
const asWritten = (db: Db, tag: string) => db.get<{ tag: string }>('SELECT tag FROM agent_tags WHERE tag = ? LIMIT 1', tag)?.tag ?? tag;

export function tagsByAgent(db: Db): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const row of db.all<{ agent_id: string; tag: string }>('SELECT agent_id, tag FROM agent_tags ORDER BY tag COLLATE NOCASE')) map.set(row.agent_id, [...(map.get(row.agent_id) ?? []), row.tag]);
  return map;
}

export function setTags(db: Db, agentId: string, input: unknown): void {
  const tags = readTags(input).map((tag) => asWritten(db, tag));
  if (tags.length > MAX_TAGS) throw new InputError(`An agent can have up to ${MAX_TAGS} tags.`);
  db.run('DELETE FROM agent_tags WHERE agent_id = ?', agentId);
  for (const tag of tags) db.run('INSERT OR IGNORE INTO agent_tags (agent_id, tag) VALUES (?, ?)', agentId, tag);
}

/** Give a tag to several agents, or take it from them. */
export function tagMany(db: Db, input: { agentIds?: unknown; tag?: unknown; on?: unknown }): void {
  const tag = asWritten(db, readTag(input.tag));
  const ids = Array.isArray(input.agentIds) ? input.agentIds.map(String) : [];
  if (!ids.length) throw new InputError('Choose at least one agent.');
  db.tx(() => {
    for (const id of ids) {
      if (!db.get('SELECT 1 FROM agents WHERE id = ? AND deleted_at IS NULL', id)) throw new InputError('One of the agents no longer exists.');
      if (input.on === false) db.run('DELETE FROM agent_tags WHERE agent_id = ? AND tag = ?', id, tag);
      else if (db.get<{ n: number }>('SELECT COUNT(*) AS n FROM agent_tags WHERE agent_id = ? AND tag != ?', id, tag)!.n >= MAX_TAGS) throw new InputError(`An agent can have up to ${MAX_TAGS} tags.`);
      else db.run('INSERT OR IGNORE INTO agent_tags (agent_id, tag) VALUES (?, ?)', id, tag);
    }
  });
}

/** Rename a tag on every agent that has it. A name that is taken joins the two. */
export function renameTag(db: Db, input: { from?: unknown; to?: unknown }): void {
  const from = readTag(input.from);
  const to = readTag(input.to);
  db.tx(() => {
    const ids = db.all<{ agent_id: string }>('SELECT agent_id FROM agent_tags WHERE tag = ?', from).map((row) => row.agent_id);
    if (!ids.length) throw new InputError('There is no such tag.');
    db.run('DELETE FROM agent_tags WHERE tag = ?', from);
    const written = asWritten(db, to);
    for (const id of ids) db.run('INSERT OR IGNORE INTO agent_tags (agent_id, tag) VALUES (?, ?)', id, written);
  });
}

export function deleteTag(db: Db, tag: unknown): void {
  db.run('DELETE FROM agent_tags WHERE tag = ?', readTag(tag));
}
