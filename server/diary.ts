import type { Db } from './db.js';
import type { EventHub } from './events.js';
import { BoardError } from './board.js';
import { InputError } from './providers.js';

/**
 * Agents' diaries. Only the agent writes in its diary, nothing it writes wakes
 * anyone, and no agent is ever shown another's. The user can read every entry,
 * so agents are never told that a diary is private, only that teammates cannot
 * read it.
 */

/** What an agent finds with its diary. */
export const DIARY_NOTE = 'No teammates can see your diary.';

export interface DiaryEntry {
  id: number;
  agentId: string;
  agent: string;
  turn: number;
  body: string;
  at: number;
  hidden: boolean;
}

interface DiaryRow { id: number; run_id: string; agent_id: string; agent_name: string; turn: number; body: string; created_at: number; hidden_at: number | null }

/** Everything written on a run, oldest first, with what the user has hidden. */
export function diaryOf(db: Db, runId: string): DiaryEntry[] {
  return db.all<DiaryRow>('SELECT * FROM diary_entries WHERE run_id = ? ORDER BY id', runId)
    .map((row) => ({ id: row.id, agentId: row.agent_id, agent: row.agent_name, turn: row.turn, body: row.body, at: row.created_at, hidden: row.hidden_at !== null }));
}

export function writeDiary(db: Db, hub: EventHub, runId: string, author: { id: string; name: string }, turn: number, input: unknown, maxChars: number): void {
  const body = typeof input === 'string' ? input.trim() : '';
  if (!body) throw new BoardError('A diary entry needs a body.');
  if (body.length > maxChars) throw new BoardError(`A diary entry may be at most ${maxChars} characters.`);
  db.run('INSERT INTO diary_entries (run_id, agent_id, agent_name, turn, body, created_at) VALUES (?, ?, ?, ?, ?, ?)', runId, author.id, author.name, turn, body, Date.now());
  hub.emit(`run:${runId}`);
  hub.emit('history');
}

function runOf(db: Db, id: number): string {
  const row = db.get<{ run_id: string }>('SELECT run_id FROM diary_entries WHERE id = ?', id);
  if (!row) throw new InputError('That diary entry no longer exists.');
  return row.run_id;
}

export function hideDiaryEntry(db: Db, hub: EventHub, id: number, hidden: boolean): void {
  const runId = runOf(db, id);
  db.run('UPDATE diary_entries SET hidden_at = ? WHERE id = ?', hidden ? Date.now() : null, id);
  hub.emit(`run:${runId}`);
  hub.emit('history');
}

export function deleteDiaryEntry(db: Db, hub: EventHub, id: number): void {
  const runId = runOf(db, id);
  db.run('DELETE FROM diary_entries WHERE id = ?', id);
  hub.emit(`run:${runId}`);
  hub.emit('history');
}
