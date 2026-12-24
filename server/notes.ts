import type { Db } from './db.js';
import type { EventHub } from './events.js';
import { InputError } from './providers.js';

/**
 * The user's own notes about an agent. Nothing that agents are given reads
 * them, and only an export of the agent that asks for them holds them.
 */
export interface AgentNote { id: number; body: string; at: number; /** When it was last changed, if it was. */ changedAt: number | null }

const MAX_NOTE_CHARS = 20_000;

function text(input: unknown): string {
  const body = typeof input === 'string' ? input.trim() : '';
  if (!body) throw new InputError('Write something first.');
  if (body.length > MAX_NOTE_CHARS) throw new InputError(`A note may be at most ${MAX_NOTE_CHARS.toLocaleString('en-US')} characters.`);
  return body;
}

/** Newest first. */
export function notesOn(db: Db, agentId: string): AgentNote[] {
  return db.all<{ id: number; body: string; created_at: number; changed_at: number | null }>('SELECT id, body, created_at, changed_at FROM agent_notes WHERE agent_id = ? ORDER BY id DESC', agentId)
    .map((row) => ({ id: row.id, body: row.body, at: row.created_at, changedAt: row.changed_at }));
}

export function addNote(db: Db, hub: EventHub, agentId: string, input: unknown): { id: number } {
  if (!db.get('SELECT id FROM agents WHERE id = ?', agentId)) throw new InputError('Unknown agent.');
  const id = db.run('INSERT INTO agent_notes (agent_id, body, created_at) VALUES (?, ?, ?)', agentId, text(input), Date.now()).lastInsertRowid;
  hub.emit('history');
  return { id };
}

export function changeNote(db: Db, hub: EventHub, id: number, input: unknown): void {
  if (!db.run('UPDATE agent_notes SET body = ?, changed_at = ? WHERE id = ?', text(input), Date.now(), id).changes) throw new InputError('That note no longer exists.');
  hub.emit('history');
}

export function deleteNote(db: Db, hub: EventHub, id: number): void {
  if (!db.run('DELETE FROM agent_notes WHERE id = ?', id).changes) throw new InputError('That note no longer exists.');
  hub.emit('history');
}
