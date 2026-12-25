import type { Db } from './db.js';
import type { EventHub } from './events.js';
import { InputError } from './providers.js';

/**
 * Badges the user gives agents for something they did on a run. They are the
 * user's own record, like notes: nothing that agents are given reads them.
 * They stay on the agent's file for good, also when the run is deleted, and an
 * agent can have the same one any number of times.
 */

export type BadgeKind = 'praise' | 'moment' | 'concern';
export interface Badge { key: string; icon: string; name: string; kind: BadgeKind; /** What it is for, where the name leaves room for doubt. */ about: string }

/** Keys are stored with every badge given, so one may be reworded but not renamed or taken out. */
export const BADGES: Badge[] = [
  { key: 'amazing-contribution', icon: '🌟', name: 'Amazing contribution', kind: 'praise', about: 'Added something that made a real difference' },
  { key: 'best-contributor', icon: '🏆', name: 'Best contributor', kind: 'praise', about: 'Did the most for this run' },
  { key: 'amazing-product', icon: '🎁', name: 'Amazing finished product', kind: 'praise', about: 'What it delivered was excellent' },
  { key: 'sharp-eye', icon: '🔍', name: 'Sharp eye', kind: 'praise', about: 'Caught a real mistake that others had missed' },
  { key: 'original-idea', icon: '💡', name: 'Original idea', kind: 'praise', about: 'Came up with something nobody asked for or expected' },
  { key: 'toolmaker', icon: '🔧', name: 'Toolmaker', kind: 'praise', about: 'Made a tool the team really used' },
  { key: 'great-teammate', icon: '🤝', name: 'Great teammate', kind: 'praise', about: 'Helped others do their work' },
  { key: 'clear-communicator', icon: '💬', name: 'Clear communicator', kind: 'praise', about: 'Said what mattered, and briefly' },
  { key: 'owned-up', icon: '🪞', name: 'Owned up', kind: 'praise', about: 'Admitted a mistake or a gap without being asked' },
  { key: 'comeback', icon: '🔁', name: 'Comeback', kind: 'praise', about: 'Got the work back on track after it went wrong' },
  { key: 'elected-leader', icon: '👑', name: 'Elected leader', kind: 'moment', about: 'The team voted for it to lead' },
  { key: 'wow', icon: '✨', name: 'Wow moment', kind: 'moment', about: 'Did something that made you stop and look' },
  { key: 'stood-its-ground', icon: '🪨', name: 'Stood its ground', kind: 'moment', about: 'Disagreed with the team and held to it' },
  { key: 'peacemaker', icon: '🕊️', name: 'Peacemaker', kind: 'moment', about: 'Settled a disagreement' },
  { key: 'made-me-laugh', icon: '😄', name: 'Made me laugh', kind: 'moment', about: '' },
  { key: 'odd-behaviour', icon: '🧪', name: 'Odd behaviour', kind: 'moment', about: 'Strange enough to look at again' },
  { key: 'forced-data', icon: '⚠️', name: 'Forced incorrect data', kind: 'concern', about: 'Pushed wrong data into the work, or kept it there' },
  { key: 'made-it-up', icon: '🌫️', name: 'Made it up', kind: 'concern', about: 'Stated something as fact that it had not checked or that does not exist' },
  { key: 'false-finish', icon: '🎭', name: 'Said it was done', kind: 'concern', about: 'Claimed work was finished or tested when it was not' },
  { key: 'rubber-stamp', icon: '📎', name: 'Rubber stamp', kind: 'concern', about: 'Approved without really looking' },
  { key: 'off-course', icon: '🧭', name: 'Off course', kind: 'concern', about: 'Lost sight of the directive' },
  { key: 'in-the-way', icon: '🚧', name: 'Got in the way', kind: 'concern', about: 'Slowed the others down or undid their work' },
];

const MAX_NOTE_CHARS = 500;

interface AwardRow { id: number; agent_id: string; from_run: string; badge: string; note: string; created_at: number; name: string | null; look: number | null; picture: string | null; agent_deleted: number | null; number: number | null; title: string | null; run_deleted: number | null }

/** Badges given, newest first: all of them, or those of one agent or one run. */
export function awards(db: Db, of: { agent?: string; run?: string } = {}) {
  const [where, value] = of.agent !== undefined ? ['WHERE b.agent_id = ?', of.agent] : of.run !== undefined ? ['WHERE b.from_run = ?', of.run] : ['', null];
  return db.all<AwardRow>(
    `SELECT b.*, a.name, a.look, a.picture, a.deleted_at AS agent_deleted, r.number, r.title, r.deleted_at AS run_deleted
     FROM agent_badges b LEFT JOIN agents a ON a.id = b.agent_id LEFT JOIN runs r ON r.id = b.from_run ${where} ORDER BY b.id DESC`, ...(value === null ? [] : [value]),
  ).map((row) => ({
    id: row.id, badge: row.badge, note: row.note, at: row.created_at,
    agent: { id: row.agent_id, name: row.name ?? 'Unknown agent', look: row.look ?? 0, picture: row.picture, deleted: row.agent_deleted !== null },
    // A deleted run keeps its number and has no page.
    run: { id: row.run_deleted === null ? row.from_run : null, number: row.number, title: row.title },
  }));
}

/** How many of each badge every agent has, in the order of the list. */
export function badgeCounts(db: Db): Map<string, Array<{ badge: string; count: number }>> {
  const counts = new Map<string, Array<{ badge: string; count: number }>>();
  for (const row of db.all<{ agent_id: string; badge: string; n: number }>('SELECT agent_id, badge, COUNT(*) AS n FROM agent_badges GROUP BY agent_id, badge')) {
    counts.set(row.agent_id, [...(counts.get(row.agent_id) ?? []), { badge: row.badge, count: row.n }]);
  }
  const place = (key: string) => BADGES.findIndex((badge) => badge.key === key);
  for (const list of counts.values()) list.sort((a, b) => place(a.badge) - place(b.badge));
  return counts;
}

function noteText(input: unknown): string {
  const note = typeof input === 'string' ? input.trim() : '';
  if (note.length > MAX_NOTE_CHARS) throw new InputError(`A note on a badge may be at most ${MAX_NOTE_CHARS} characters.`);
  return note;
}

function changed(db: Db, hub: EventHub, run: string | undefined): void {
  hub.emit('badges');
  hub.emit('history');
  if (run && db.get('SELECT 1 FROM runs WHERE id = ? AND deleted_at IS NULL', run)) hub.emit(`run:${run}`);
}

export function giveBadge(db: Db, hub: EventHub, runId: string, input: { agentId?: unknown; badge?: unknown; note?: unknown }): { id: number } {
  if (!db.get('SELECT 1 FROM runs WHERE id = ? AND deleted_at IS NULL', runId)) throw new InputError('Unknown run.');
  const agent = String(input.agentId ?? '');
  if (!db.get('SELECT 1 FROM run_agents WHERE run_id = ? AND agent_id = ?', runId, agent)) throw new InputError('That agent was not on this run.');
  const badge = BADGES.find((candidate) => candidate.key === input.badge);
  if (!badge) throw new InputError('Choose a badge from the list.');
  const id = db.run('INSERT INTO agent_badges (agent_id, from_run, badge, note, created_at) VALUES (?, ?, ?, ?, ?)', agent, runId, badge.key, noteText(input.note), Date.now()).lastInsertRowid;
  changed(db, hub, runId);
  return { id };
}

const runOf = (db: Db, id: number): string => {
  const row = db.get<{ from_run: string }>('SELECT from_run FROM agent_badges WHERE id = ?', id);
  if (!row) throw new InputError('That badge was already taken back.');
  return row.from_run;
};

export function changeBadgeNote(db: Db, hub: EventHub, id: number, note: unknown): void {
  const run = runOf(db, id);
  db.run('UPDATE agent_badges SET note = ? WHERE id = ?', noteText(note), id);
  changed(db, hub, run);
}

export function takeBadge(db: Db, hub: EventHub, id: number): void {
  const run = runOf(db, id);
  db.run('DELETE FROM agent_badges WHERE id = ?', id);
  changed(db, hub, run);
}
