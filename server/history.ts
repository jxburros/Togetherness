import { parseJson, type Db } from './db.js';
import { InputError } from './providers.js';
import type { ReportCards } from './runner/cards.js';
import { COST_SQL, cappedCost, type RequestRow, type Spent } from './usage.js';

/** What the app has kept about one agent across every run it was on. Only the user sees it. */

export interface AgentTotals { runs: number; lastRunAt: number | null; diaryEntries: number; /** Everything it ever cost, by currency, runs that were deleted included. */ spent: Spent[] }

/** How much each agent has done, for the lists of agents. */
export function agentTotals(db: Db): Map<string, AgentTotals> {
  const totals = new Map<string, AgentTotals>();
  for (const row of db.all<{ agent_id: string; runs: number; last: number }>('SELECT ra.agent_id, COUNT(*) AS runs, MAX(r.started_at) AS last FROM run_agents ra JOIN runs r ON r.id = ra.run_id WHERE ra.standby = 0 OR ra.activated_at IS NOT NULL GROUP BY ra.agent_id')) {
    totals.set(row.agent_id, { runs: row.runs, lastRunAt: row.last, diaryEntries: 0, spent: [] });
  }
  for (const row of db.all<{ agent_id: string; entries: number }>('SELECT agent_id, COUNT(*) AS entries FROM diary_entries GROUP BY agent_id')) {
    const known = totals.get(row.agent_id);
    if (known) known.diaryEntries = row.entries;
  }
  for (const row of db.all<{ agent_id: string; currency: string; cost: number }>(`SELECT agent_id, currency, SUM(${COST_SQL}) AS cost FROM requests WHERE agent_id IS NOT NULL GROUP BY agent_id, currency`)) {
    const known = totals.get(row.agent_id) ?? { runs: 0, lastRunAt: null, diaryEntries: 0, spent: [] };
    known.spent.push({ currency: row.currency, cost: row.cost });
    totals.set(row.agent_id, known);
  }
  return totals;
}

/** Deleted agents that were on a run or that the user wrote notes about or gave a badge, so that their history can still be found. */
export function deletedAgents(db: Db) {
  const totals = agentTotals(db);
  const noted = new Set(db.all<{ agent_id: string }>('SELECT agent_id FROM agent_notes UNION SELECT agent_id FROM agent_badges').map((row) => row.agent_id));
  return db.all<{ id: string; name: string; model: string; look: number; picture: string | null; deleted_at: number }>('SELECT id, name, model, look, picture, deleted_at FROM agents WHERE deleted_at IS NOT NULL ORDER BY deleted_at DESC')
    .filter((row) => totals.has(row.id) || noted.has(row.id))
    .map((row) => ({ id: row.id, name: row.name, model: row.model, look: row.look, picture: row.picture, deletedAt: row.deleted_at, ...(totals.get(row.id) ?? { runs: 0, lastRunAt: null, diaryEntries: 0, spent: [] }) }));
}

interface StintRow {
  run_id: string; number: number; title: string | null; directive: string; status: string; outcome: string | null; started_at: number; active_ms: number;
  name: string; connection_name: string; model: string; instructions: string; turns: number; calls: number;
  standby: number; activated_by: string | null; activated_at: number | null; agent_version: number | null; saw_own: number; kind: string | null; lead: string | null;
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
  const passed = group(db.all<{ run_id: string; from_id: string; from_name: string; to_name: string | null; created_at: number; given_back_at: number | null }>('SELECT run_id, from_id, from_name, to_name, created_at, given_back_at FROM takeovers WHERE from_id = ? OR to_id = ? ORDER BY id', agentId, agentId));
  const decided = group(db.all<{ run_id: string; n: number }>("SELECT run_id, COUNT(*) AS n FROM decisions WHERE agent_id = ? AND use IN ('vote', 'lead') GROUP BY run_id", agentId));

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
      /** The version of the agent this run used. Null on runs from before versions were kept. */
      agentVersion: stint.agent_version,
      /** It was picked to stand by. `activatedBy` is null while nobody called it, and then it took no part. */
      standby: stint.standby === 1,
      activatedBy: stint.activated_by,
      /** Its own description or skills were in its prompt. */
      sawOwn: stint.saw_own === 1,
      voter: stint.kind === 'voter',
      lead: parseJson<{ connectionName: string; model: string } | null>(stint.lead, null),
      /** Work that went from it or came to it. */
      takeovers: (passed.get(id) ?? []).map((entry) => (entry.from_id === agentId ? { passedTo: entry.to_name ?? 'the team', at: entry.created_at, givenBack: entry.given_back_at !== null } : { tookOverFrom: entry.from_name, at: entry.created_at, givenBack: entry.given_back_at !== null })),
      decisions: decided.get(id)?.[0]?.n ?? 0,
      turns: stint.turns,
      // Counted here because a run in progress only stores its own count now and then.
      calls: requests.has(id) ? requests.get(id)!.filter((row) => row.purpose === null).length : stint.calls,
      cost: (requests.get(id) ?? []).reduce((sum, row) => sum + cappedCost(row), 0),
      currency: requests.get(id)?.[0]?.currency ?? 'USD',
      filesChanged: files.get(id)?.[0]?.files ?? 0,
      handoffsProposed: handoffs.length,
      handoffAccepted: handoffs.some((handoff) => handoff.status === 'accepted'),
      teammates: db.all<{ agent_id: string; name: string; look: number | null; picture: string | null; position: number }>(
        'SELECT agent_id, name, look, picture, position FROM run_agents WHERE run_id = ? AND agent_id != ? AND (standby = 0 OR activated_at IS NOT NULL) ORDER BY position', id, agentId,
      ).map((mate) => ({ id: mate.agent_id, name: mate.name, look: mate.look ?? mate.position, picture: mate.picture })),
      diary: (diary.get(id) ?? []).map((entry) => ({ id: entry.id, agentId, agent: entry.agent_name, turn: entry.turn, body: entry.body, at: entry.created_at, hidden: entry.hidden_at !== null })),
      cards: all.filter((card) => card.agentId === agentId && card.status === 'answered'),
      // Teammates are assessed by the name they had on that run.
      said: all.filter((card) => card.agentId !== agentId && card.status === 'answered')
        .flatMap((card) => card.teammates.filter((entry) => entry.name === stint.name).map((entry) => ({ by: card.agent, byId: card.agentId, at: card.askedAt, assessment: entry.assessment }))),
    };
  });
}
