import { BoardError } from './board.js';
import { parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { findName } from './names.js';

/**
 * Messages between some of the agents. Teammates who are not on one never hear
 * of it. The user can read them all, and agents are told so.
 */
export interface PrivateMessage {
  id: number;
  fromId: string;
  from: string;
  to: string[];
  body: string;
  at: number;
}

interface PrivateRow { id: number; author_id: string; author_name: string; recipients: string; body: string; created_at: number }

export function privateMessagesOf(db: Db, runId: string): PrivateMessage[] {
  return db.all<PrivateRow>('SELECT * FROM private_messages WHERE run_id = ? ORDER BY id', runId)
    .map((row) => ({ id: row.id, fromId: row.author_id, from: row.author_name, to: parseJson<string[]>(row.recipients, []), body: row.body, at: row.created_at }));
}

/** `names` is everyone on the run. */
export function sendPrivately(db: Db, hub: EventHub, runId: string, author: { id: string; name: string }, names: string[], input: { to?: unknown; body?: unknown }, maxChars: number): PrivateMessage {
  const body = typeof input.body === 'string' ? input.body.trim() : '';
  if (!body) throw new BoardError('A message needs a body.');
  if (body.length > maxChars) throw new BoardError(`A message may be at most ${maxChars} characters.`);
  const to = new Set<string>();
  for (const raw of Array.isArray(input.to) ? input.to : []) {
    const wanted = String(raw).trim().replace(/^@/, '').toLowerCase();
    const name = findName(names, raw);
    if (wanted === 'jeffrey' && name?.toLowerCase() !== wanted) throw new BoardError('Private messages go to teammates. Jeffrey can read them, but to ask Jeffrey something, mention Jeffrey on the board.');
    if (!name) throw new BoardError(`Nobody on this run is called "${String(raw)}". Teammates: ${names.filter((candidate) => candidate !== author.name).join(', ')}.`);
    if (name !== author.name) to.add(name);
  }
  if (!to.size) throw new BoardError('Name at least one teammate in "to".');
  const at = Date.now();
  const id = db.run('INSERT INTO private_messages (run_id, author_id, author_name, recipients, body, created_at) VALUES (?, ?, ?, ?, ?, ?)', runId, author.id, author.name, JSON.stringify([...to]), body, at).lastInsertRowid;
  hub.emit(`run:${runId}`);
  return { id, fromId: author.id, from: author.name, to: [...to], body, at };
}

/** As shown to `reader`, who sent it or got it. */
export function formatPrivate(message: PrivateMessage, reader: string): string {
  const others = message.to.filter((name) => name !== reader);
  const to = message.from === reader ? message.to.join(', ') : ['you', ...others].join(', ');
  return `Private message from ${message.from === reader ? 'you' : message.from} to ${to}:\n${message.body.split('\n').map((line) => `    ${line}`).join('\n')}`;
}
