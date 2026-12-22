import fs from 'node:fs';
import path from 'node:path';
import { Board } from '../board.js';
import { newId, parseJson, type Db } from '../db.js';
import type { EventHub } from '../events.js';
import { isInside } from '../paths.js';
import { InputError, presets, type Providers } from '../providers.js';
import type { Ledger } from '../usage.js';
import { Workspace } from '../workspace.js';
import { RunController, type AgentSeed, type Limits } from './run.js';

export interface RunDefaults {
  callsPerAgent: number;
  minutes: number;
  turnSteps: number;
}

export const FACTORY_DEFAULTS: RunDefaults = { callsPerAgent: 40, minutes: 45, turnSteps: 8 };

interface RunRow {
  id: string;
  directive: string;
  folder: string;
  status: string;
  pause_reason: string | null;
  outcome: string | null;
  reason: string | null;
  max_calls: number;
  max_minutes: number;
  turn_steps: number;
  calls_used: number;
  active_ms: number;
  started_at: number;
  ended_at: number | null;
}

interface RunAgentRow {
  agent_id: string;
  position: number;
  name: string;
  connection_id: string;
  connection_name: string;
  model: string;
  instructions: string;
  state: string;
  state_detail: string | null;
  turns: number;
  calls: number;
}

interface HandoffRow {
  id: number;
  proposer_name: string;
  body: string;
  outstanding: string;
  status: string;
  reviews: string;
  created_at: number;
  resolved_at: number | null;
}

/** Owns the single active run and answers questions about any run, live or finished. */
export class RunManager {
  private active: RunController | null = null;

  constructor(private db: Db, private hub: EventHub, private providers: Providers, private ledger: Ledger, private dataDir: string) {}

  /**
   * Called once at startup. A run that was in progress when the app went away
   * keeps its board, ledger and files, is marked interrupted, and stays stopped.
   */
  recover(): number {
    const result = this.db.run(
      "UPDATE runs SET status = 'ended', outcome = 'interrupted', pause_reason = NULL, ended_at = ?, reason = ? WHERE status != 'ended'",
      Date.now(),
      'The app restarted while this run was in progress. Its board, ledger and files were kept, and the run was left stopped.',
    );
    return result.changes;
  }

  defaults(): RunDefaults {
    return { ...FACTORY_DEFAULTS, ...this.db.getSetting<Partial<RunDefaults>>('runDefaults', {}) };
  }

  saveDefaults(input: Partial<Record<keyof RunDefaults, unknown>>): RunDefaults {
    const next = { ...this.defaults() };
    for (const key of ['callsPerAgent', 'minutes', 'turnSteps'] as const) {
      if (input[key] === undefined) continue;
      const value = Number(input[key]);
      if (!Number.isFinite(value) || value <= 0) throw new InputError(`${key} must be a positive number.`);
      next[key] = key === 'minutes' ? value : Math.round(value);
    }
    this.db.setSetting('runDefaults', next);
    return next;
  }

  activeRun(): RunController | null {
    return this.active;
  }

  controller(id: string): RunController {
    if (!this.active || this.active.id !== id) throw new InputError('That run is not active.');
    return this.active;
  }

  /** Check the folder and return its real path. App state must never sit inside a working folder, or the other way round. */
  checkFolder(input: unknown): string {
    const raw = typeof input === 'string' ? input.trim() : '';
    if (!raw) throw new InputError('Choose a working folder.');
    if (!path.isAbsolute(raw)) throw new InputError('The working folder must be an absolute path.');
    let real: string;
    try {
      real = fs.realpathSync.native(raw);
    } catch {
      throw new InputError('That folder does not exist.');
    }
    if (!fs.statSync(real).isDirectory()) throw new InputError('That path is not a folder.');
    if (path.parse(real).root === real) throw new InputError('Choose a folder, not a whole drive.');
    if (isInside(real, this.dataDir) || isInside(this.dataDir, real)) {
      throw new InputError('The working folder may not contain, or be inside, the app\'s own data folder.');
    }
    return real;
  }

  create(input: { directive?: unknown; agentIds?: unknown; folder?: unknown; maxCalls?: unknown; maxMinutes?: unknown; turnSteps?: unknown }): string {
    if (this.active && this.active.status !== 'ended') throw new InputError('A run is already active. Stop it before starting another.');
    const directive = typeof input.directive === 'string' ? input.directive.trim() : '';
    if (!directive) throw new InputError('Enter a directive.');
    const ids = Array.isArray(input.agentIds) ? [...new Set(input.agentIds.map(String))] : [];
    if (ids.length === 0) throw new InputError('Select at least one agent.');
    const folder = this.checkFolder(input.folder);

    const seeds: AgentSeed[] = [];
    const known = presets();
    for (const [position, id] of ids.entries()) {
      const agent = this.db.get<{ id: string; name: string; connection_id: string; model: string; instructions: string }>(
        'SELECT * FROM agents WHERE id = ? AND deleted_at IS NULL', id,
      );
      if (!agent) throw new InputError('One of the selected agents no longer exists.');
      const conn = this.providers.row(agent.connection_id);
      if (!conn) throw new InputError(`${agent.name}'s provider connection no longer exists.`);
      const model = this.providers.models(conn.id).find((candidate) => candidate.model === agent.model);
      if (!model || !model.enabled) throw new InputError(`${agent.name} uses ${agent.model}, which is not enabled on ${conn.name}.`);
      if (!this.ledger.ratesFor(conn.id, agent.model)) throw new InputError(`${agent.model} on ${conn.name} needs an input and output rate before it can run against the dollar caps.`);
      const needsKey = known.find((preset) => preset.provider === conn.provider)?.needsKey;
      if (needsKey && !this.providers.hasKey(conn.id)) throw new InputError(`${conn.name} has no API key.`);
      seeds.push({ id: agent.id, position, name: agent.name, connectionId: conn.id, connectionName: conn.name, model: agent.model, instructions: agent.instructions });
    }
    const names = seeds.map((seed) => seed.name.toLowerCase());
    if (new Set(names).size !== names.length) throw new InputError('Agents on one run need different names, because they address each other by name.');

    const defaults = this.defaults();
    const limits: Limits = {
      maxCalls: input.maxCalls === undefined || input.maxCalls === '' ? defaults.callsPerAgent * seeds.length : Number(input.maxCalls),
      maxMinutes: input.maxMinutes === undefined || input.maxMinutes === '' ? defaults.minutes : Number(input.maxMinutes),
      turnSteps: input.turnSteps === undefined || input.turnSteps === '' ? defaults.turnSteps : Number(input.turnSteps),
    };
    if (!Number.isInteger(limits.maxCalls) || limits.maxCalls < 1) throw new InputError('The call limit must be a whole number of at least 1.');
    if (!Number.isFinite(limits.maxMinutes) || limits.maxMinutes <= 0) throw new InputError('The time limit must be a positive number of minutes.');
    if (!Number.isInteger(limits.turnSteps) || limits.turnSteps < 2 || limits.turnSteps > 50) throw new InputError('Calls per turn must be a whole number from 2 to 50.');

    const id = newId('run');
    // The run keeps its own copy of the directive, roster and instructions; later edits to agents do not change it.
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO runs (id, directive, folder, status, max_calls, max_minutes, turn_steps, started_at) VALUES (?, ?, ?, 'running', ?, ?, ?, ?)`,
        id, directive, folder, limits.maxCalls, limits.maxMinutes, limits.turnSteps, Date.now(),
      );
      for (const seed of seeds) {
        this.db.run(
          'INSERT INTO run_agents (run_id, agent_id, position, name, connection_id, connection_name, model, instructions) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          id, seed.id, seed.position, seed.name, seed.connectionId, seed.connectionName, seed.model, seed.instructions,
        );
      }
    });
    const controller = new RunController(this.db, this.hub, this.providers, this.ledger, id, directive, folder, limits, seeds);
    this.active = controller;
    controller.start(() => {
      if (this.active === controller) this.active = null;
    });
    this.hub.emit('runs');
    return id;
  }

  list() {
    return this.db.all<RunRow>('SELECT * FROM runs ORDER BY started_at DESC LIMIT 100').map((row) => ({
      id: row.id,
      directive: row.directive,
      folder: row.folder,
      status: row.status,
      outcome: row.outcome,
      startedAt: row.started_at,
      endedAt: row.ended_at,
      agents: this.db.all<{ name: string }>('SELECT name FROM run_agents WHERE run_id = ? ORDER BY position', row.id).map((agent) => agent.name),
    }));
  }

  private row(id: string): RunRow {
    const row = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ?', id);
    if (!row) throw new InputError('Unknown run.');
    return row;
  }

  workspace(id: string): Workspace {
    if (this.active?.id === id) return this.active.workspace;
    return new Workspace(this.db, id, this.row(id).folder);
  }

  /** Everything the Run and Run Summary screens show, for a live or a finished run. */
  state(id: string) {
    const row = this.row(id);
    const live = this.active?.id === id ? this.active : null;
    const agentRows = this.db.all<RunAgentRow>('SELECT * FROM run_agents WHERE run_id = ? ORDER BY position', id);
    const liveAgents = new Map((live?.liveAgents() ?? []).map((agent) => [agent.id, agent]));
    const counters = live?.liveCounters();
    const board = live?.board ?? new Board(this.db, this.hub, id, agentRows.map((agent) => ({ id: agent.agent_id, name: agent.name })));
    const handoffs = this.db.all<HandoffRow>('SELECT * FROM handoffs WHERE run_id = ? ORDER BY id DESC', id).map((handoff) => ({
      id: handoff.id,
      proposer: handoff.proposer_name,
      body: handoff.body,
      outstanding: parseJson<string[]>(handoff.outstanding, []),
      status: handoff.status,
      reviews: parseJson<Array<{ name: string; verdict: string; issue?: string }>>(handoff.reviews, []),
      createdAt: handoff.created_at,
      resolvedAt: handoff.resolved_at,
    }));
    const files = this.workspace(id).changedFiles().map((file) => ({ path: file.path, created: file.created, disk: file.disk, changes: file.changes }));
    const connectionIds = [...new Set(agentRows.map((agent) => agent.connection_id))];
    const connections = connectionIds.map((connectionId) => {
      const conn = this.providers.row(connectionId);
      return {
        id: connectionId,
        name: conn?.name ?? agentRows.find((agent) => agent.connection_id === connectionId)?.connection_name ?? connectionId,
        kind: conn?.kind ?? 'managed',
        currency: conn?.currency ?? 'USD',
        cap: this.ledger.capState(connectionId),
      };
    });

    // What is still open: the latest handoff's own list, objections nobody resolved, and agents that could not finish.
    const unresolved: string[] = [];
    const latest = handoffs[0];
    if (latest) {
      for (const item of latest.outstanding) unresolved.push(`Listed as outstanding in handoff #${latest.id}: ${item}`);
      if (latest.status !== 'accepted') {
        for (const review of latest.reviews) if (review.verdict === 'object') unresolved.push(`Objection from ${review.name} on handoff #${latest.id}: ${review.issue ?? ''}`);
        if (latest.status === 'in_review') unresolved.push(`Handoff #${latest.id} was still under review when the run ended.`);
      }
      for (const review of latest.reviews) if (review.verdict === 'abstain') unresolved.push(`${review.name} did not complete a review of handoff #${latest.id}.`);
    } else if (row.status === 'ended') {
      unresolved.push('No handoff was proposed.');
    }
    for (const agent of agentRows) if (agent.state === 'blocked' && agent.state_detail) unresolved.push(`${agent.name} was blocked: ${agent.state_detail}`);
    for (const file of files) if (file.disk === 'changed_outside') unresolved.push(`${file.path} was changed outside the run after its last recorded write.`);

    return {
      run: {
        id: row.id,
        directive: row.directive,
        folder: row.folder,
        status: live ? live.status : row.status,
        pauseReason: live ? live.pauseReason : row.pause_reason,
        outcome: live ? live.outcome : row.outcome,
        reason: live ? live.reason : row.reason,
        limits: live ? live.getLimits() : { maxCalls: row.max_calls, maxMinutes: row.max_minutes, turnSteps: row.turn_steps },
        callsUsed: counters?.callsUsed ?? row.calls_used,
        activeMs: counters?.activeMs ?? row.active_ms,
        inFlight: counters?.inFlight ?? 0,
        queued: counters?.queued ?? 0,
        startedAt: row.started_at,
        endedAt: row.ended_at,
      },
      agents: agentRows.map((agent) => ({
        id: agent.agent_id,
        name: agent.name,
        model: agent.model,
        connectionId: agent.connection_id,
        connectionName: agent.connection_name,
        instructions: agent.instructions,
        state: agent.state,
        detail: agent.state_detail,
        turns: liveAgents.get(agent.agent_id)?.turns ?? agent.turns,
        calls: liveAgents.get(agent.agent_id)?.calls ?? agent.calls,
        inFlight: liveAgents.get(agent.agent_id)?.inFlight ?? false,
        queued: liveAgents.get(agent.agent_id)?.queued ?? false,
        unread: liveAgents.get(agent.agent_id)?.unread ?? 0,
        reviewing: liveAgents.get(agent.agent_id)?.reviewing ?? false,
      })),
      posts: board.all(),
      activity: this.db.all<{ id: number; ts: number; agent_name: string | null; kind: string; summary: string }>(
        'SELECT id, ts, agent_name, kind, summary FROM (SELECT * FROM activity WHERE run_id = ? ORDER BY id DESC LIMIT 500) ORDER BY id', id,
      ).map((entry) => ({ id: entry.id, at: entry.ts, agent: entry.agent_name, kind: entry.kind, summary: entry.summary })),
      handoffs,
      files,
      usage: this.ledger.runUsage(id),
      connections,
      unresolved,
    };
  }

  files(id: string) {
    return this.workspace(id).changedFiles();
  }

  change(id: string, changeId: number) {
    const row = this.db.get<{ id: number; path: string; agent_name: string; op: string; before: string | null; after: string; ts: number }>(
      'SELECT id, path, agent_name, op, before, after, ts FROM file_changes WHERE run_id = ? AND id = ?', id, changeId,
    );
    if (!row) throw new InputError('Unknown change.');
    return { id: row.id, path: row.path, agent: row.agent_name, op: row.op, before: row.before ?? '', after: row.after, at: row.ts };
  }

  restore(id: string, paths: unknown, force: unknown) {
    const row = this.row(id);
    if (row.status !== 'ended') throw new InputError('Stop the run before restoring files.');
    const list = Array.isArray(paths) ? paths.map(String) : null;
    const results = this.workspace(id).restore(list, force === true);
    this.hub.emit(`run:${id}`);
    return results;
  }
}
