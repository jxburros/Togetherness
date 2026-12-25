import type { Db } from './db.js';
import { InputError } from './providers.js';
import type { ReportCards } from './runner/cards.js';
import { cappedCost, type RequestRow } from './usage.js';

/** What the app has kept about one agent across every run it was on. Only the user sees it. */

export interface AgentTotals { runs: number; lastRunAt: number | null; diaryEntries: number }

/** How much each agent has done, for the lists of agents. */
export function agentTotals(db: Db): Map<string, AgentTotals> {
  const totals = new Map<string, AgentTotals>();
  for (const row of db.all<{ agent_id: string; runs: number; last: number }>('SELECT ra.agent_id, COUNT(*) AS runs, MAX(r.started_at) AS last FROM run_agents ra JOIN runs r ON r.id = ra.run_id GROUP BY ra.agent_id')) {
    totals.set(row.agent_id, { runs: row.runs, lastRunAt: row.last, diaryEntries: 0 });
  }
  for (const row of db.all<{ agent_id: string; entries: number }>('SELECT agent_id, COUNT(*) AS entries FROM diary_entries GROUP BY agent_id')) {
    const known = totals.get(row.agent_id);
    if (known) known.diaryEntries = row.entries;
  }
  return totals;
}

/** Deleted agents that were on a run or that the user wrote notes about or gave a badge, so that their history can still be found. */
export function deletedAgents(db: Db) {
  const totals = agentTotals(db);
  const noted = new Set(db.all<{ agent_id: string }>('SELECT agent_id FROM agent_notes UNION SELECT agent_id FROM agent_badges').map((row) => row.agent_id));
  return db.all<{ id: string; name: string; model: string; look: number; picture: string | null; deleted_at: number }>('SELECT id, name, model, look, picture, deleted_at FROM agents WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC')
    .filter((row) => totals.has(row.id) || noted.has(row.id))
    .map((row) => ({ id: row.id, name: row.name, model: row.model, look: row.look, picture: row.picture, deletedAt: row.deleted_at, ...(totals.get(row.id) ?? { runs: 0, lastRunAt: null, diaryEntries: 0 }) }));
}

interface StintRow {
  run_id: string; number: number; title: string | null; directive: string; status: string; outcome: string | null; started_at: number; active_ms: number;
  name: string; connection_name: string; model: string; instructions: string; turns: number; calls: number;
}

/** Every run an agent was on, newest first, with what it did there, what it wrote and what was said about it. */
export function agentRuns(db: Db, cards: ReportCards, agentId: string) {
  if (!db.get('SELECT id FROM agents WHERE id = ?', agentId)) throw new InputError('Unknown agent.');
  const stints = db.all<StintRow>(
    `SELECT ra.*, r.number, r.title, r.directive, r.status, r.outcome, r.started_at, r.active_ms
     FROM run_agents ra JOIN runs r ON r.id = ra.run_id WHERE ra.agent_id = ? ORDER BY r.started_at DESC, r.number DESC`, agentId,
  );
  const group = <T extends { run_id: string }>(rows: T[]) => {
    const map = new Map<string, T[]>();
    for (const row of rows) map.set(row.run_id, [...(map.get(row.run_id) ?? []), row]);
    return map;
  };
  const diary = group(db.all<{ id: number; run_id: string; agent_name: string; turn: number; body: string; created_at: number; hidden_at: number | null }>('SELECT * FROM diary_entries WHERE agent_id = ? ORDER BY id', agentId));
  const requests = group(db.all<RequestRow & { run_id: string; currency: string; purpose: string | null }>('SELECT * FROM requests WHERE agent_id = ? AND run_id IS NOT NULL', agentId));
  const files = group(db.all<{ run_id: string; files: number }>('SELECT run_id, COUNT(DISTINCT path) AS files FROM file_changes WHERE agent_id = ? GROUP BY run_id', agentId));
  const proposed = group(db.all<{ run_id: string; status: string }>('SELECT run_id, status FROM handoffs WHERE proposer_id = ? ORDER BY id', agentId));

  return stints.map((stint) => {
    const id = stint.run_id;
    const all = cards.list(id);
    const handoffs = proposed.get(id) ?? [];
    return {
      runId: id,
      number: stint.number,
      title: stint.title,
      directive: stint.directive,
      status: stint.status,
      outcome: stint.outcome,
      startedAt: stint.started_at,
      activeMs: stint.active_ms,
      name: stint.name,
      connectionName: stint.connection_name,
      model: stint.model,
      instructions: stint.instructions,
      turns: stint.turns,
      // Counted here because a run in progress only stores its own count now and then.
      calls: requests.has(id) ? requests.get(id)!.filter((row) => row.purpose === null).length : stint.calls,
      cost: (requests.get(id) ?? []).reduce((sum, row) => sum + cappedCost(row), 0),
      currency: requests.get(id)?.[0]?.currency ?? 'USD',
      filesChanged: files.get(id)?.[0]?.files ?? 0,
      handoffsProposed: handoffs.length,
      handoffAccepted: handoffs.some((handoff) => handoff.status === 'accepted'),
      teammates: db.all<{ agent_id: string; name: string; look: number | null; picture: string | null; position: number }>(
        'SELECT agent_id, name, look, picture, position FROM run_agents WHERE run_id = ? AND agent_id != ? ORDER BY position', id, agentId,
      ).map((mate) => ({ id: mate.agent_id, name: mate.name, look: mate.look ?? mate.position, picture: mate.picture })),
      diary: (diary.get(id) ?? []).map((entry) => ({ id: entry.id, agentId, agent: entry.agent_name, turn: entry.turn, body: entry.body, at: entry.created_at, hidden: entry.hidden_at !== null })),
      cards: all.filter((card) => card.agentId === agentId && card.status === 'answered'),
      // Teammates are assessed by the name they had on that run.
      said: all.filter((card) => card.agentId !== agentId && card.status === 'answered')
        .flatMap((card) => card.teammates.filter((entry) => entry.name === stint.name).map((entry) => ({ by: card.agent, byId: card.agentId, at: card.askedAt, assessment: entry.assessment }))),
    };
  });
}
