import fs from 'node:fs';
import { Machines } from '../machines.js';
import { Makers, isMaker } from '../makers.js';
import { storedSettings } from '../model-settings.js';
import { Board } from '../board.js';
import { storedFacts } from '../facts.js';
import { isCapabilityView, storedCapabilities, type CapabilityView } from '../capabilities.js';
import type { CodeRunner } from '../code.js';
import { diaryOf } from '../diary.js';
import { NO_EXTRAS, type HandoffExtras } from '../handoff.js';
import { leadershipOf, leadershipView } from '../leadership.js';
import { privateMessagesOf } from '../private-messages.js';
import { spaceOf } from '../space.js';
import { readWebAccess, storedWebAccess, webReads, webRequests, WebReader, type WebAccess } from '../web.js';
import { agentRuns } from '../history.js';
import { boardForRun, boardName, GlobalBoard, globalPostsOf, newestGlobalPost } from '../global-board.js';
import { newId, parseJson, type Db } from '../db.js';
import type { EventHub } from '../events.js';
import { Folders } from '../folders.js';
import { SPENDINGS, type Spending } from '../free.js';
import { isInside } from '../paths.js';
import type { Grant, OutsideTools } from '../outside-tools.js';
import { InputError, presets, reachesInternet, type Providers } from '../providers.js';
import type { Ledger } from '../usage.js';
import type { PageViewer, Step } from '../viewer.js';
import { BoundaryError, FileError, Workspace } from '../workspace.js';
import { seenBy } from '../seen.js';
import { ReportCards } from './cards.js';
import { ProviderGate } from './gate.js';
import { prunePictures } from '../pictures.js';
import { FACTORY_DEFAULTS, limitsFromDefaults, mergeDefaults, mergeLimits, readLimit, type Limits, type RunDefaults, type RunOptions } from './limits.js';
import { RunController, type AgentSeed, type Fallback } from './run.js';
import { Agents, storedProfile, type ShownProfile } from '../agents.js';
import { Decider, DecisionError, decisionsOf, decisionTotals, labelsOf, LABELS, readDecisions, recordDecision, storedDecisions, usesDecisions, NO_DECISIONS, DEFAULT_CERTAINTY, type Label } from '../decisions.js';
import { storedReserved } from '../leadership.js';
import { USER_ID } from '../board.js';
import { readProfiles, readTakeover, storedProfiles, storedTakeover, type Task } from './team.js';

const MAX_TITLE_CHARS = 80;


export { FACTORY_DEFAULTS };
export type { RunDefaults };

import { fixedTools } from '../outside-tools.js';
import { descriptions } from './demand.js';
import { installedVersion } from '../updates.js';

interface RunRow {
  app_version: string | null;
  descriptions: string | null;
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
  options: string | null;
  /** Null on runs made before there was a choice. */
  capability_view: CapabilityView | null;
  /** Ask every agent for a report card when the run ends by itself. */
  report_cards: number;
  diary: number;
  shared_space: number;
  run_code: number;
  machine: string | null;
  private_messages: number;
  leaders: number;
  /** Null when agents may not read on the internet. */
  web: string | null;
  /** Null when agents have none of the user's tools. */
  outside: string | null;
  /** 'alerts', or null when agents are handed every post. */
  posts_as: string | null;
  posting_order: string | null;
  /** Null for 'as_set'. */
  spending: Spending | null;
  fallback: string | null;
  global_board_id: string | null;
  global_seen: number;
  /** Who sees which part of profiles, what is reserved for leadership, what becomes of an agent's work, and what decision models are used for. Null for none. */
  profiles: string | null;
  reserved: string | null;
  takeover: string | null;
  decisions: string | null;
  number: number;
  title: string | null;
  own_folder: number;
  cleared_at: number | null;
  archived_at: number | null;
}

/** The limits a stored run had, for runs that are no longer live. */
function storedLimits(row: RunRow): Limits {
  const { calls: _calls, minutes: _minutes, turnSteps: _steps, ...options } = FACTORY_DEFAULTS;
  return { ...options, ...parseJson<Partial<RunOptions>>(row.options, {}), maxCalls: row.max_calls, maxMinutes: row.max_minutes, turnSteps: row.turn_steps };
}

interface RunAgentRow {
  agent_id: string;
  position: number;
  name: string;
  connection_id: string;
  connection_name: string;
  model: string;
  instructions: string;
  secret: string | null;
  /** Null on runs made before agents had a look. */
  look: number | null;
  picture: string | null;
  /** Null on runs made before capabilities were kept. */
  capabilities: string | null;
  facts: string | null;
  state: string;
  state_detail: string | null;
  /** What it went on with when its free usage was gone. */
  moved_to: string | null;
  turns: number;
  calls: number;
  standby: number;
  activated_by: string | null;
  activated_at: number | null;
  task: string | null;
  profile: string | null;
  agent_version: number | null;
  saw_own: number;
  may_move: number;
  kind: string | null;
  lead: string | null;
  settings: string | null;
}

interface HandoffRow {
  id: number;
  number: number;
  proposer_id: string;
  proposer_name: string;
  body: string;
  outstanding: string;
  status: string;
  reviews: string;
  extras: string | null;
  created_at: number;
  resolved_at: number | null;
}

/** The start of a Markdown text as one line of plain words. */
function opening(body: string): string {
  const words = body
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    // A heading says what the lines under it are about, so it stays, set off from them.
    .replace(/^#+\s*(.*?)[.:]?\s*$/gm, '$1:')
    .replace(/^\s*([-*+>]|\d+[.)])\s+/gm, '')
    .replace(/[`*|]+/g, '')
    .replace(/\s+/g, ' ').trim();
  return words.length > 300 ? `${words.slice(0, 300).trimEnd()}…` : words;
}

/** Owns the runs in progress and answers questions about any run, live or finished. */
const MAX_SECRET_CHARS = 2000;

/** Agent id to secret, for those that get one. */
function secretsFor(input: unknown, ids: string[]): Map<string, string> {
  if (input === undefined || input === null) return new Map();
  if (typeof input !== 'object' || Array.isArray(input)) throw new InputError('Secrets must be given per agent.');
  const secrets = new Map<string, string>();
  for (const [id, value] of Object.entries(input)) {
    if (typeof value !== 'string') throw new InputError('A secret must be text.');
    const secret = value.trim();
    if (!secret) continue;
    if (!ids.includes(id)) throw new InputError('A secret was given to an agent that is not on this run.');
    if (secret.length > MAX_SECRET_CHARS) throw new InputError(`A secret can be up to ${MAX_SECRET_CHARS.toLocaleString('en-US')} characters.`);
    secrets.set(id, secret);
  }
  return secrets;
}

export class RunManager {
  private active = new Map<string, RunController>();
  private gate = new ProviderGate();
  private cards: ReportCards;
  private closed = false;
  readonly folders: Folders;
  /** The user's own programs that agents can be given. Set once the app has them. */
  outside: OutsideTools | null = null;
  /** What packages a machine was sent, in words. Set by the app once it knows. */
  packsOn: (machineId: string) => string = () => '';
  /** Computers set apart for running commands. */
  readonly machines: Machines;
  /** Asks models that make one thing: pictures, transcripts and the like. */
  readonly makers: Makers;

  /** Agents as they are now, with their profiles and what was changed about them. */
  readonly agents: Agents;

  constructor(private db: Db, private hub: EventHub, private providers: Providers, private ledger: Ledger, dataDir: string, private viewer: PageViewer | null = null, private code: CodeRunner | null = null, private webReader = new WebReader(), readonly decider = new Decider(db, providers, ledger)) {
    this.makers = new Makers(db, providers, ledger);
    this.machines = new Machines(db, hub, (id) => [...this.active.values()].some((run) => run.usesMachine(id)), dataDir);
    this.agents = new Agents(db, hub, providers);
    this.folders = new Folders(db, hub, dataDir);
    this.cards = new ReportCards(db, hub, providers, ledger, this.gate);
  }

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
    this.db.run("UPDATE marks SET ended_at = ?, ended_why = 'left' WHERE ended_at IS NULL", Date.now());
    return result.changes;
  }

  defaults(): RunDefaults {
    return { ...FACTORY_DEFAULTS, ...this.db.getSetting<Partial<RunDefaults>>('runDefaults', {}) };
  }

  saveDefaults(input: Partial<Record<keyof RunDefaults, unknown>>): RunDefaults {
    const next = mergeDefaults(this.defaults(), input);
    this.db.setSetting('runDefaults', next);
    return next;
  }

  /** Runs in progress, paused ones included, oldest first. */
  activeRuns(): RunController[] {
    return [...this.active.values()];
  }

  /** Runs in progress, or finished runs whose agents are filling in report cards. */
  busy(): boolean {
    return this.active.size > 0 || this.cards.busy();
  }

  private ended(run: RunController): void {
    this.active.delete(run.id);
    void run.conversations().then((conversations) => {
      if (this.closed) return;
      this.cards.hold(run.id, conversations);
      // A run the user stopped spends nothing more unless they ask. A team that was brought back is not asked again by itself.
      const finished = run.outcome === 'handoff' || run.outcome === 'idle';
      if (finished && this.row(run.id).report_cards && this.cards.count(run.id) === 0) this.askForCards(run.id);
    }).catch((error) => console.error('[cards] could not ask', error));
  }

  /** Ask the agents of a finished run how it went. */
  askForCards(id: string): void {
    const row = this.row(id);
    if (this.active.has(id) || row.status !== 'ended') throw new InputError('This run is still going. Ask when it has ended.');
    this.cards.ask(id, row.reason ?? '');
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const run of this.activeRuns()) run.stop();
    this.decider.close();
    this.makers.close();
    await this.cards.close();
  }

  /** Something about a connection changed that may let it work again. */
  retryConnection(id: string): void {
    this.gate.retry(id, true);
  }

  controller(id: string): RunController {
    const run = this.active.get(id);
    if (!run) throw new InputError('That run is not active.');
    return run;
  }

  create(input: { directive?: unknown; agentIds?: unknown; standbyIds?: unknown; folder?: unknown; folderId?: unknown; newFolder?: unknown; workspaceId?: unknown; commands?: unknown; postingOrder?: unknown; capabilityView?: unknown; reportCards?: unknown; diary?: unknown; sharedSpace?: unknown; runCode?: unknown; privateMessages?: unknown; leaders?: unknown; web?: unknown; postsAs?: unknown; descriptions?: unknown; tools?: unknown; spending?: unknown; fallback?: unknown; globalBoardId?: unknown; secrets?: unknown; profiles?: unknown; reserved?: unknown; takeover?: unknown; decisions?: unknown } & Partial<Record<keyof Limits, unknown>>): string {
    const directive = typeof input.directive === 'string' ? input.directive.trim() : '';
    if (!directive) throw new InputError('Enter a directive.');
    const ids = Array.isArray(input.agentIds) ? [...new Set(input.agentIds.map(String))] : [];
    if (ids.length === 0) throw new InputError('Select at least one agent.');
    // Agents that stand by: picked now, and no part of the run until somebody activates them.
    const standbyIds = Array.isArray(input.standbyIds) ? [...new Set(input.standbyIds.map(String))] : [];
    if (standbyIds.some((id) => ids.includes(id))) throw new InputError('An agent is either on the team or on standby, not both.');
    // A new folder is only made once nothing else can refuse the run.
    const ownFolder = input.newFolder === true;
    const place = ownFolder ? this.folders.forNewRun(input.workspaceId) : this.folders.check(input.folderId ? this.folders.pathOf(input.folderId) : input.folder);
    this.checkFree(place, ownFolder);
    const capabilityView = input.capabilityView ?? 'hidden';
    if (!isCapabilityView(capabilityView)) throw new InputError('Choose who knows what the agents can do: hidden, own or all.');
    const diary = input.diary === true;
    const sharedSpace = input.sharedSpace === true;
    const runCode = input.runCode === true;
    const web = readWebAccess(input.web);
    const grants = this.outside?.grants(input.tools, [...ids, ...standbyIds], this.folders.spaceOf(place)?.machineId, input.commands===true, !!web) ?? [];
    const spending = (input.spending ?? 'as_set') as Spending;
    if (!SPENDINGS.includes(spending)) throw new InputError('Choose what the run may spend: as_set, free_only or free_first.');
    const fallback = this.readFallback(input.fallback, spending);
    const profiles = readProfiles(input.profiles);
    const reserved = storedReserved(JSON.stringify(input.reserved ?? null));
    if ((reserved.activate || reserved.handoff || reserved.rules) && input.leaders !== true) throw new InputError('Reserving something for leadership needs a team that can name leaders. Turn that on as well.');
    const decisions = readDecisions(input.decisions);
    if (decisions.model === null && (decisions.ask || [decisions.routing, decisions.circles, decisions.help, decisions.opinion].some((mode) => mode !== 'off'))) throw new InputError('Choose the decision model that this run asks.');
    if (usesDecisions(decisions)) {
      const problem = this.decider.problem(decisions.model);
      if (problem) throw new InputError(problem);
    }
    if (!['alerts', 'full', undefined, null].includes(input.postsAs as string)) throw new InputError('Choose how agents get posts: alerts or full.');
    const globalBoardId = boardForRun(this.db, input.globalBoardId);
    const globalSeen = newestGlobalPost(this.db);

    const secrets = secretsFor(input.secrets, ids);
    const seeds: Array<AgentSeed & { look: number; picture: string | null; version: number; profile: ShownProfile }> = [];
    for (const [position, id] of [...ids, ...standbyIds].entries()) {
      const agent = this.db.get<{ id: string; name: string; connection_id: string; model: string; instructions: string; look: number; picture: string | null; capabilities: string | null; sunset_at: number | null; version: number; may_move: number; lead_connection_id: string | null; lead_model: string | null; settings: string | null; kind: string | null }>(
        'SELECT * FROM agents WHERE id = ? AND deleted_at IS NULL', id,
      );
      if (!agent) throw new InputError('One of the selected agents no longer exists.');
      if (agent.sunset_at !== null) throw new InputError(`${agent.name} is sunset and joins no new run. Its successor can.`);
      const standby = standbyIds.includes(id);
      const voter = this.providers.answersOnly(agent.connection_id, agent.model, agent.kind);
      const settings = voter ? {} : storedSettings(agent.settings);
      if (settings.fast && !this.ledger.ratesFor(agent.connection_id, agent.model, true)) throw new InputError(`${agent.name} is set to Fast, and there is no fast price for ${agent.model}. Enter one under Providers, or set its speed back to Standard.`);
      const limited = this.providers.limitedKind(agent.connection_id, agent.model, agent.kind);
      if (limited && limited !== 'decision' && !isMaker(limited)) throw new InputError(`${agent.model}, the model of ${agent.name}, does something the app has no use for on a run yet.`);
      if (limited && !standby) throw new InputError(`${agent.name} does one thing only, so it stands by until the team calls on it. Put it on standby instead of on the team.`);
      const problem = this.problemWith(agent.name, agent.connection_id, agent.model) ?? this.notFree(agent.name, agent.connection_id, agent.model, spending)
        ?? (voter ? this.decider.problem({ connectionId: agent.connection_id, model: agent.model }) : null)
        ?? (isMaker(limited) ? this.makers.problem({ connectionId: agent.connection_id, model: agent.model }, limited) : null)
        ?? (agent.lead_connection_id && agent.lead_model ? this.decider.problem({ connectionId: agent.lead_connection_id, model: agent.lead_model }) : null);
      if (problem) throw new InputError(standby ? `${agent.name} cannot stand by: ${problem}` : problem);
      const conn = this.providers.row(agent.connection_id)!;
      const lead = agent.lead_connection_id && agent.lead_model ? { connectionId: agent.lead_connection_id, connectionName: this.providers.row(agent.lead_connection_id)?.name ?? '', model: agent.lead_model } : null;
      seeds.push({
        id: agent.id, position, name: agent.name, connectionId: conn.id, connectionName: conn.name, model: agent.model, instructions: agent.instructions, secret: secrets.get(agent.id) ?? null, look: agent.look, picture: agent.picture,
        capabilities: { ...this.providers.capabilitiesOf(conn.id, agent.model), ...storedCapabilities(agent.capabilities) }, facts: this.providers.factsFor(conn.id, agent.model),
        profile: this.agents.shown(agent.id), mayMove: agent.may_move === 1, standby, kind: voter ? 'voter' : isMaker(limited) ? limited : null, lead, version: agent.version, settings,
      });
    }
    const names = seeds.map((seed) => seed.name.toLowerCase());
    if (new Set(names).size !== names.length) throw new InputError('Agents on one run need different names, because they address each other by name.');
    const writers = seeds.filter((seed) => !seed.standby && seed.kind !== 'voter').map((seed) => seed.id);
    if (!writers.length) throw new InputError('A team needs at least one agent that can write. A decision model only answers.');
    const takeover = readTakeover(input.takeover, seeds.filter((seed) => !seed.kind).map((seed) => seed.id));

    // The order of first posts: every agent's id in turn, or 'random'. Left out, there is no opening round and everyone starts at once.
    let postingOrder: string[] | 'random' | null = null;
    if (input.postingOrder === 'random') postingOrder = 'random';
    else if (input.postingOrder !== undefined && input.postingOrder !== null) {
      // Whoever only answers makes no first post, whether or not it was listed.
      const order = (Array.isArray(input.postingOrder) ? input.postingOrder.map(String) : []).filter((id) => writers.includes(id) || !ids.includes(id));
      if (order.length !== writers.length || new Set(order).size !== writers.length || !order.every((id) => writers.includes(id))) throw new InputError('The posting order must name every selected agent once.');
      postingOrder = order;
    }

    // Commands run on the machine of the workspace the folder is in. An older form that does not say gets none.
    const space = this.folders.spaceOf(place);
    const found = input.commands === true && space?.machineId ? this.machines.get(space.machineId) : null;
    if (found && !found.info) throw new InputError(`${found.name} has not answered yet. Check it in Settings, under Workspaces, or switch commands off for this run.`);
    const machine = found && { id: found.id, name: found.name };

    // Anything not given falls back to the saved defaults.
    const limits = mergeLimits(limitsFromDefaults(this.defaults()), input);
    const { maxCalls, maxMinutes, turnSteps, ...options } = limits;
    const teamwork = {
      descriptions: descriptions(input.descriptions), spending, fallback, privateMessages: input.privateMessages === true, leaders: input.leaders === true, web: this.webFor(web), alerts: input.postsAs === 'alerts', ...this.outsideFor(grants), ...this.machineFor(machine), makers: this.makers,
      profiles, reserved, takeover, decisions: { setup: decisions, decider: this.decider } };

    const id = newId('run');
    const number = this.db.get<{ next: number }>('SELECT COALESCE(MAX(number), 0) + 1 AS next FROM runs')!.next;
    const folder = ownFolder ? this.folders.makeForRun(number, input.workspaceId) : place;
    const chosen = <T,>(value: T, any: boolean) => (any ? JSON.stringify(value) : null);
    // The run keeps its own copy of the directive, roster and instructions; later edits to agents do not change it.
    this.db.tx(() => {
      this.db.run(
        `INSERT INTO runs (id, directive, folder, status, max_calls, max_minutes, turn_steps, options, capability_view, report_cards, diary, shared_space, run_code, global_board_id, global_seen, started_at, number, own_folder, private_messages, leaders, web, posts_as, posting_order, outside, spending, fallback, profiles, reserved, takeover, decisions) VALUES (?, ?, ?, 'running', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        id, directive, folder, maxCalls, maxMinutes, turnSteps, JSON.stringify(options), capabilityView, input.reportCards === true ? 1 : 0, diary ? 1 : 0, sharedSpace ? 1 : 0, runCode ? 1 : 0, globalBoardId, globalSeen, Date.now(), number, ownFolder ? 1 : 0, teamwork.privateMessages ? 1 : 0, teamwork.leaders ? 1 : 0, web && JSON.stringify(web), teamwork.alerts ? 'alerts' : null, postingOrder && JSON.stringify(postingOrder), grants.length ? JSON.stringify(grants) : null, spending === 'as_set' ? null : spending, fallback && JSON.stringify(fallback),
        chosen(profiles, Object.values(profiles).some((group) => Object.values(group).some(Boolean))), chosen(reserved, reserved.activate || reserved.handoff || reserved.rules), chosen(takeover, takeover.mode !== 'wait' || Object.keys(takeover.agents).length > 0),
        chosen(decisions, JSON.stringify(decisions) !== JSON.stringify(NO_DECISIONS)),
      );
      this.db.run('UPDATE runs SET app_version = ?, descriptions = ? WHERE id = ?', installedVersion(), teamwork.descriptions, id);
      if (machine) this.db.run('UPDATE runs SET machine = ? WHERE id = ?', JSON.stringify(machine), id);
      for (const seed of seeds) {
        this.db.run(
          'INSERT INTO run_agents (run_id, agent_id, position, name, connection_id, connection_name, model, instructions, look, picture, capabilities, facts, secret, standby, profile, agent_version, may_move, kind, lead, settings, state) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
          id, seed.id, seed.position, seed.name, seed.connectionId, seed.connectionName, seed.model, seed.instructions, seed.look, seed.picture, JSON.stringify(seed.capabilities), JSON.stringify(seed.facts), seed.secret,
          seed.standby ? 1 : 0, JSON.stringify(seed.profile), seed.version, seed.mayMove ? 1 : 0, seed.kind ?? null, seed.lead ? JSON.stringify(seed.lead) : null, seed.settings && Object.keys(seed.settings).length ? JSON.stringify(seed.settings) : null, seed.standby ? 'standby' : seed.kind === 'voter' ? 'waiting' : 'ready',
        );
      }
    });
    const controller = new RunController(this.db, this.hub, this.providers, this.ledger, id, directive, folder, limits, seeds, postingOrder, this.viewer, capabilityView, this.gate, null,
      diary, globalBoardId ? new GlobalBoard(this.db, this.hub, globalBoardId, id, globalSeen) : null, sharedSpace, runCode ? this.code : null, teamwork);
    this.hub.emit('global-boards');
    this.active.set(id, controller);
    controller.start(() => this.ended(controller));
    this.hub.emit('runs');
    return id;
  }

  /** The programs a run was given, as they are on the user's list now. One that was taken off it is left out. */
  private machineFor(machine: { id: string; name: string } | null) {
    const now = machine && this.machines.get(machine.id);
    const { outside } = this;
    return now && outside ? { machine: { id: now.id, name: now.name, info: now.info, machines: this.machines, place: () => outside.place(), packs: this.packsOn(now.id) } } : {};
  }

  private outsideFor(grants: Grant[]) {
    const tools = this.outside;
    if (!tools || !grants.length) return {};
    return { outside: { tools, kits: grants.flatMap(({ id, agents, fixed }) => {
      const kit = tools.kit(id);
      if (!kit) return [];
      if (fixed) {
        const entry = kit.catalog;
        if (!entry?.machineId || !Object.hasOwn(fixedTools,entry.id) || !kit.names.has(entry.id)) return [];
        kit.instructions = 'Only the listed operation is available. No commands or files.';
        kit.schemas = [fixedTools[entry.id]!];
        kit.fixed = (args,signal) => this.machines.fixed(entry.machineId!,entry.id,entry.file,args,signal);
      }
      return [{kit, agents}];
    }) } };
  }

  /** What agents did with the user's tools, without the details. */
  outsideCalls(id: string) {
    return this.db.all<{ id: number; agent_name: string; program: string; tool: string; failed: number; files: string; ms: number; ts: number }>('SELECT id, agent_name, program, tool, failed, files, ms, ts FROM outside_calls WHERE run_id = ? ORDER BY id', id)
      .map((call) => ({ id: call.id, agent: call.agent_name, program: call.program, tool: call.tool, failed: call.failed === 1, files: parseJson<string[]>(call.files, []), ms: call.ms, at: call.ts }));
  }

  outsideCall(id: string, call: number) {
    const row = this.db.get<{ args: string; result: string }>('SELECT args, result FROM outside_calls WHERE run_id = ? AND id = ?', id, call);
    if (!row) throw new InputError('Unknown call.');
    return row;
  }

  private webFor(access: WebAccess | null) {
    return access && { access, reader: this.webReader };
  }

  /** Two teams in one folder would undo each other's work without being able to talk about it. */
  private checkFree(folder: string, onlyAround = false): void {
    if (this.activeRuns().some((run) => isInside(run.folder, folder) || (!onlyAround && isInside(folder, run.folder)))) {
      throw new InputError('Another run is working in that folder, or in one inside or around it. Choose a different folder, or stop that run first.');
    }
  }

  /** What agents go on with when their free usage is gone: only something that is free itself, so that it cannot cost anything unawares. */
  private readFallback(input: unknown, spending: Spending): Fallback | null {
    if (input === undefined || input === null) return null;
    const { connectionId, model } = input as Partial<Record<keyof Fallback, unknown>>;
    const conn = this.providers.row(String(connectionId ?? ''));
    if (!conn) throw new InputError('Choose a model to go on with that is still there.');
    const problem = this.problemWith('The model to go on with', conn.id, String(model ?? '')) ?? this.notFree('The model to go on with', conn.id, String(model), 'free_only');
    if (problem) throw new InputError(problem);
    if (spending === 'free_first') throw new InputError('A run that pays once its free usage is gone does not go on with another model. Choose one or the other.');
    return { connectionId: conn.id, model: String(model) };
  }

  /** On a run that may only use what is free, an agent with a model that never is could do nothing. */
  private notFree(name: string, connectionId: string, model: string, spending: Spending): string | null {
    if (spending !== 'free_only' || this.ledger.free.of(connectionId, model)) return null;
    const verdict = this.ledger.free.next(connectionId, model, spending);
    return 'blocked' in verdict ? `${name} cannot take part: ${verdict.blocked}` : null;
  }

  /** Why an agent cannot take part in a run, if it cannot. */
  private problemWith(name: string, connectionId: string, modelId: string): string | null {
    const conn = this.providers.row(connectionId);
    if (!conn) return `${name}'s provider connection no longer exists.`;
    const model = this.providers.models(conn.id).find((candidate) => candidate.model === modelId);
    if (!model || !model.enabled) return `${name} uses ${modelId}, which is not enabled on ${conn.name}.`;
    const online = reachesInternet(conn.provider, modelId, conn.base_url);
    if (online) return `${name} cannot run: ${online} Agents may not reach the internet by themselves.`;
    if (!this.ledger.ratesFor(conn.id, modelId)) return `${modelId} on ${conn.name} needs an input and output rate before it can run against the dollar caps.`;
    const needsKey = presets().find((preset) => preset.provider === conn.provider)?.needsKey;
    return needsKey && !this.providers.hasKey(conn.id) ? `${conn.name} has no API key.` : null;
  }

  /**
   * Bring the team of a finished run back with a message from the user: the
   * same agents as they were in that run, on the same board and folder. The
   * call and time limits are what they may use on top of what the run has used.
   */
  reassemble(id: string, input: { body?: unknown; mentions?: unknown; maxCalls?: unknown; maxMinutes?: unknown; costSoft?: unknown; costHard?: unknown }): void {
    const row = this.row(id);
    if (this.active.has(id) || row.status !== 'ended') throw new InputError('This run is still going. Post on its board instead.');
    const cleared = row.cleared_at !== null;
    const place = cleared ? this.folders.forNewRun() : this.folders.check(row.folder);
    this.checkFree(place, cleared);
    const agents = this.db.all<RunAgentRow>('SELECT * FROM run_agents WHERE run_id = ? ORDER BY position', id);
    // The team keeps those it had activated. The rest of the standby agents are on standby again.
    const seeds: AgentSeed[] = agents.map((agent) => {
      const onTeam = agent.standby === 0 || (agent.activated_at !== null && !isMaker(agent.kind));
      return {
        id: agent.agent_id, position: agent.position, name: agent.name, connectionId: agent.connection_id, connectionName: agent.connection_name, model: agent.model, instructions: agent.instructions, secret: agent.secret,
        capabilities: storedCapabilities(agent.capabilities),
        facts: storedFacts(agent.facts),
        profile: storedProfile(agent.profile), mayMove: agent.may_move !== 0, standby: agent.standby === 1, kind: agent.kind === 'voter' ? 'voter' as const : isMaker(agent.kind) ? agent.kind : null, lead: parseJson<AgentSeed['lead']>(agent.lead, null), settings: storedSettings(agent.settings),
        activated: agent.standby === 1 && agent.activated_at !== null ? { by: agent.activated_by ?? 'Jeffrey', task: parseJson<Task | null>(agent.task, null) } : null,
        ...(onTeam ? { earlier: { turns: agent.turns, calls: agent.calls, absent: this.problemWith(agent.name, agent.connection_id, agent.model) } } : {}),
      };
    });
    const team = seeds.filter((seed) => seed.earlier && seed.kind !== 'voter');
    if (team.every((seed) => seed.earlier!.absent)) throw new InputError(`Nobody on this team can work now. ${team.map((seed) => seed.earlier!.absent).join(' ')}`);
    const asked = Array.isArray(input.mentions) ? input.mentions.map(String) : [];
    const gone = seeds.find((seed) => seed.earlier?.absent && asked.includes(seed.name));
    if (gone) throw new InputError(gone.earlier!.absent!);

    const more = mergeLimits(limitsFromDefaults(this.defaults()), { maxCalls: input.maxCalls, maxMinutes: input.maxMinutes });
    const limits = { ...storedLimits(row), maxCalls: row.calls_used + more.maxCalls, maxMinutes: Math.ceil(row.active_ms / 60_000) + more.maxMinutes };
    // Cost limits that are not given stay as they were, for the run as a whole.
    const spent = Math.max(0, ...this.ledger.spentOn(id).map((entry) => entry.cost));
    for (const key of ['costSoft', 'costHard'] as const) {
      const asked = String(input[key] ?? '').trim();
      const allowed = asked ? readLimit(key, input[key]) : null;
      if (allowed !== null) limits[key] = allowed && Math.round((spent + allowed) * 10_000) / 10_000;
    }
    mergeLimits(limits, {});
    const reached = [limits.costSoft, limits.costHard].filter((limit) => limit > 0 && spent >= limit);
    if (reached.length) throw new InputError(`This run has used up its cost limit (${reached[0]}). Say what this may cost, as a soft and a hard limit, or 0 for no limit.`);
    const handoff = row.outcome === 'handoff' ? this.db.get<{ number: number }>("SELECT number FROM handoffs WHERE run_id = ? AND status = 'accepted' ORDER BY id DESC LIMIT 1", id) : undefined;
    // A cleared folder is made again from the run's records, under a new name if its old one is taken.
    const folder = cleared ? this.folders.makeForRun(row.number) : place;
    const giveUp = (error: unknown): never => {
      if (cleared) fs.rmSync(folder, { recursive: true, force: true });
      throw error;
    };
    if (cleared) try { new Workspace(this.db, id, folder).rebuild(); } catch (error) { giveUp(error); }
    // Undelivered messages are in the recap.
    this.db.run('UPDATE notifications SET delivered_at = ? WHERE run_id = ? AND delivered_at IS NULL', Date.now(), id);
    const controller = new RunController(this.db, this.hub, this.providers, this.ledger, id, row.directive, folder, limits, seeds, null, this.viewer, row.capability_view ?? 'hidden', this.gate,
      { callsUsed: row.calls_used, activeMs: row.active_ms, handoffId: handoff?.number ?? null },
      row.diary === 1, row.global_board_id ? new GlobalBoard(this.db, this.hub, row.global_board_id, id, row.global_seen) : null, row.shared_space === 1, row.run_code === 1 ? this.code : null, { descriptions: row.descriptions ?? 'full', privateMessages: row.private_messages === 1, leaders: row.leaders === 1, web: this.webFor(storedWebAccess(row.web)), alerts: row.posts_as === 'alerts', spending: row.spending ?? 'as_set', fallback: parseJson<Fallback | null>(row.fallback, null), ...this.outsideFor(parseJson<Grant[]>(row.outside, [])),
        ...this.machineFor(parseJson<{ id: string; name: string } | null>(row.machine, null)), makers: this.makers,
        profiles: storedProfiles(row.profiles), reserved: storedReserved(row.reserved), takeover: storedTakeover(row.takeover), decisions: { setup: storedDecisions(row.decisions), decider: this.decider } });
    const { maxCalls: _calls, maxMinutes: _minutes, turnSteps: _steps, ...options } = limits;
    // A message the board refuses leaves the run as it was.
    try { controller.userPost({ body: input.body, mentions: asked }); } catch (error) { giveUp(error); }
    this.db.run('UPDATE run_agents SET moved_to = NULL WHERE run_id = ?', id);
    this.db.run("UPDATE runs SET status = 'running', outcome = NULL, reason = NULL, pause_reason = NULL, ended_at = NULL, archived_at = NULL, folder = ?, cleared_at = NULL, max_calls = ?, max_minutes = ?, options = ? WHERE id = ?", folder, limits.maxCalls, limits.maxMinutes, JSON.stringify(options), id);
    for (const seed of seeds) if (seed.earlier) this.db.run('UPDATE run_agents SET state = ?, state_detail = ? WHERE run_id = ? AND agent_id = ?', seed.earlier.absent ? 'blocked' : 'ready', seed.earlier.absent, id, seed.id);
    this.active.set(id, controller);
    controller.start(() => this.ended(controller));
    this.hub.emit('runs');
    this.hub.emit(`run:${id}`);
  }

  /**
   * Runs, newest first, and any older one whose team is back at work. Asked
   * for in another way, only those that match, `total` of them.
   */
  list(input: { limit?: unknown; q?: unknown; sort?: unknown; archived?: unknown } = {}) {
    const limit = Math.max(1, Math.floor(Number(input.limit)) || 100);
    const words = String(input.q ?? '').toLowerCase().split(/\s+/).filter(Boolean);
    const sort = ['oldest', 'name', 'cost', 'longest'].find((key) => key === input.sort) ?? 'newest';
    let rows = this.db.all<RunRow>(`SELECT * FROM runs WHERE deleted_at IS NULL AND archived_at IS ${input.archived ? 'NOT ' : ''}NULL ORDER BY started_at DESC, number DESC`);
    if (words.length) {
      const teams = new Map<string, string>();
      for (const row of this.db.all<{ run_id: string; name: string }>('SELECT run_id, name FROM run_agents WHERE standby = 0 OR activated_at IS NOT NULL')) teams.set(row.run_id, `${teams.get(row.run_id) ?? ''} ${row.name}`);
      const text = (row: RunRow) => `run ${row.number} ${row.title ?? ''} ${row.directive} ${row.folder} ${teams.get(row.id) ?? ''}`.toLowerCase();
      rows = rows.filter((row) => { const all = text(row); return words.every((word) => all.includes(word)); });
    }
    const total = rows.length;
    const cost = new Map(sort === 'cost' ? rows.map((row) => [row.id, Math.max(0, ...this.ledger.spentOn(row.id).map((entry) => entry.cost))]) : []);
    const name = (row: RunRow) => row.title ?? `Run ${row.number}`;
    if (sort === 'oldest') rows.reverse();
    if (sort === 'name') rows.sort((a, b) => name(a).localeCompare(name(b), undefined, { numeric: true, sensitivity: 'base' }));
    if (sort === 'cost') rows.sort((a, b) => cost.get(b.id)! - cost.get(a.id)!);
    if (sort === 'longest') rows.sort((a, b) => b.active_ms - a.active_ms);
    const runs = rows.filter((row, index) => index < limit || row.status !== 'ended').map((row) => {
      const live = this.active.get(row.id);
      return {
        spent: this.ledger.spentOn(row.id),
        id: row.id,
        directive: row.directive,
        folder: row.folder,
        status: row.status,
        pauseReason: live?.pauseReason ?? null,
        /** Posts that wait for the user's answer. */
        asks: live?.asksUser() ?? 0,
        outcome: row.outcome,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        number: row.number,
        title: row.title,
        /** How the latest handoff begins. */
        handoff: this.handoffStart(row.id),
        agents: this.db.all<Pick<RunAgentRow, 'agent_id' | 'name' | 'look' | 'picture' | 'position' | 'calls'>>('SELECT agent_id, name, look, picture, position, calls FROM run_agents WHERE run_id = ? AND (standby = 0 OR activated_at IS NOT NULL) ORDER BY position', row.id)
          .map((agent) => ({ id: agent.agent_id, name: agent.name, look: agent.look ?? agent.position, picture: agent.picture, calls: agent.calls })),
      };
    });
    const archived = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM runs WHERE deleted_at IS NULL AND archived_at IS NOT NULL')!.n;
    return { runs, total, archived, activeRunIds: this.activeRuns().map((run) => run.id) };
  }

  private handoffStart(id: string): { by: string; accepted: boolean; text: string } | null {
    const row = this.db.get<{ proposer_name: string; status: string; body: string }>('SELECT proposer_name, status, substr(body, 1, 1200) AS body FROM handoffs WHERE run_id = ? ORDER BY id DESC LIMIT 1', id);
    return row ? { by: row.proposer_name, accepted: row.status === 'accepted', text: opening(row.body) } : null;
  }

  /** Take a finished run off the list, or put it back. Nothing else about it changes. */
  archive(id: string, archived: boolean): void {
    const row = this.row(id);
    if (archived && (this.active.has(id) || row.status !== 'ended')) throw new InputError('This run is still going. Stop it first.');
    this.db.run('UPDATE runs SET archived_at = ? WHERE id = ?', archived ? Date.now() : null, id);
    this.hub.emit('runs');
    this.hub.emit(`run:${id}`);
  }

  /**
   * Delete a finished run's records. Its folder is left alone, and so are posts
   * on a global board, which later teams have read. Its model calls stay in the
   * ledger, because the money was spent.
   */
  remove(id: string): void {
    const row = this.row(id);
    if (this.active.has(id) || row.status !== 'ended') throw new InputError('This run is still going. Stop it first.');
    this.cards.forget(id);
    this.db.tx(() => {
      this.db.run('DELETE FROM handoff_files WHERE handoff_id IN (SELECT id FROM handoffs WHERE run_id = ?)', id);
      const kept = new Set(['requests', 'global_posts', 'global_reads']);
      const tables = this.db.all<{ name: string }>("SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'run_id'");
      for (const { name } of tables) if (!kept.has(name)) this.db.run(`DELETE FROM "${name}" WHERE run_id = ?`, id);
      this.db.run("UPDATE runs SET deleted_at = ?, directive = '', title = NULL, reason = NULL, folder = '', own_folder = 0, web = NULL, posting_order = NULL WHERE id = ?", Date.now(), id);
    });
    prunePictures(this.db);
    for (const topic of ['runs', 'history', 'agents', 'folders', 'global-boards', `run:${id}`]) this.hub.emit(topic);
  }

  /** Give a run a title, or take it away with an empty one. Agents never see it. */
  rename(id: string, input: unknown): void {
    this.row(id);
    const title = typeof input === 'string' ? input.replace(/\s+/g, ' ').trim() : '';
    if (title.length > MAX_TITLE_CHARS) throw new InputError(`A title may be at most ${MAX_TITLE_CHARS} characters.`);
    this.db.run('UPDATE runs SET title = ? WHERE id = ?', title || null, id);
    this.hub.emit('runs');
    this.hub.emit(`run:${id}`);
  }

  /** An agent's runs, with its diary and report cards. */
  agentRuns(agentId: string) {
    return agentRuns(this.db, this.cards, agentId);
  }

  private row(id: string): RunRow {
    const row = this.db.get<RunRow>('SELECT * FROM runs WHERE id = ? AND deleted_at IS NULL', id);
    if (!row) throw new InputError('Unknown run.');
    return row;
  }

  workspace(id: string): Workspace {
    return this.active.get(id)?.workspace ?? new Workspace(this.db, id, this.row(id).folder);
  }

  /** What is on the run's message board. */
  posts(id: string) {
    const board = this.active.get(id)?.board
      ?? new Board(this.db, this.hub, id, this.db.all<{ id: string; name: string }>('SELECT agent_id AS id, name FROM run_agents WHERE run_id = ? ORDER BY position', id));
    return board.all();
  }

  /** Everything the Run and Run Summary screens show, for a live or a finished run. */
  state(id: string) {
    const row = this.row(id);
    const live = this.active.get(id) ?? null;
    const agentRows = this.db.all<RunAgentRow>('SELECT * FROM run_agents WHERE run_id = ? ORDER BY position', id);
    const liveAgents = new Map((live?.liveAgents() ?? []).map((agent) => [agent.id, agent]));
    const counters = live?.liveCounters();
    const posts = this.posts(id);
    const handoffs = this.db.all<HandoffRow>('SELECT * FROM handoffs WHERE run_id = ? ORDER BY id DESC', id).map((handoff) => ({
      // As everyone calls it; the uid is the one that is unique across runs.
      id: handoff.number,
      uid: handoff.id,
      proposerId: handoff.proposer_id,
      proposer: handoff.proposer_name,
      body: handoff.body,
      outstanding: parseJson<string[]>(handoff.outstanding, []),
      status: handoff.status,
      reviews: parseJson<Array<{ agentId?: string; name: string; verdict: string; issue?: string }>>(handoff.reviews, []),
      extras: parseJson<HandoffExtras>(handoff.extras, NO_EXTRAS),
      createdAt: handoff.created_at,
      resolvedAt: handoff.resolved_at,
    }));
    const files = this.files(id).map((file) => ({ path: file.path, created: file.created, deleted: file.deleted, disk: file.disk, changes: file.changes }));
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
    if (row.status === 'ended') for (const post of posts) if (post.ask?.choices.length && post.ask.waitingOn.length) unresolved.push(`Question #${post.id} from ${post.author} was not answered by ${post.ask.waitingOn.join(', ')}.`);
    for (const agent of agentRows) if (agent.state === 'blocked' && agent.state_detail) unresolved.push(`${agent.name} was blocked: ${agent.state_detail}`);
    for (const file of files) if (file.disk === 'changed_outside') unresolved.push(`${file.path} was changed outside the run after the run last touched it.`);

    const limits = live ? live.getLimits() : storedLimits(row);
    return {
      run: {
        id: row.id,
        appVersion: row.app_version,
        descriptions: row.descriptions ?? 'full',
        number: row.number,
        title: row.title,
        directive: row.directive,
        folder: row.folder,
        place: this.place(row),
        status: live ? live.status : row.status,
        pauseReason: live ? live.pauseReason : row.pause_reason,
        outcome: live ? live.outcome : row.outcome,
        reason: live ? live.reason : row.reason,
        limits,
        capabilityView: row.capability_view ?? 'hidden',
        reportCards: row.report_cards === 1,
        canAskForCards: !live && this.cards.canAsk(id),
        diary: row.diary === 1,
        sharedSpace: row.shared_space === 1,
        runCode: row.run_code === 1,
        machine: parseJson<{ id: string; name: string } | null>(row.machine, null),
        privateMessages: row.private_messages === 1,
        leaders: row.leaders === 1,
        postsAs: row.posts_as === 'alerts' ? 'alerts' : 'full',
        spending: row.spending ?? 'as_set',
        fallback: parseJson<Fallback | null>(row.fallback, null),
        /** Which parts of profiles agents are shown, what is reserved for leadership, and what becomes of the work of an agent that cannot go on. */
        profiles: storedProfiles(row.profiles),
        reserved: storedReserved(row.reserved),
        takeover: storedTakeover(row.takeover),
        decisionSetup: storedDecisions(row.decisions),
        /** The user's tools it was given; `agents` is null for everyone. */
        tools: parseJson<Grant[]>(row.outside, []).map(({ id: tool, name, agents }) => ({ id: tool, name, agents: agents && agentRows.filter((agent) => agents.includes(agent.agent_id)).map((agent) => agent.name) })),
        globalBoard: row.global_board_id ? { id: row.global_board_id, name: boardName(this.db, row.global_board_id) } : null,
        callsUsed: counters?.callsUsed ?? row.calls_used,
        activeMs: counters?.activeMs ?? row.active_ms,
        inFlight: counters?.inFlight ?? 0,
        queued: counters?.queued ?? 0,
        startedAt: row.started_at,
        endedAt: row.ended_at,
        archived: row.archived_at !== null,
      },
      agents: agentRows.map((agent) => ({
        id: agent.agent_id,
        name: agent.name,
        model: agent.model,
        connectionId: agent.connection_id,
        connectionName: agent.connection_name,
        instructions: agent.instructions,
        secret: agent.secret,
        look: agent.look ?? agent.position,
        picture: agent.picture,
        capabilities: agent.capabilities === null ? null : storedCapabilities(agent.capabilities),
        facts: storedFacts(agent.facts),
        state: agent.state,
        detail: agent.state_detail,
        movedTo: parseJson<{ connection: string; model: string } | null>(agent.moved_to, null),
        /** Picked to stand by. Until `activatedBy` is set it took no part. */
        standby: agent.standby === 1,
        activatedBy: agent.activated_at === null ? null : agent.activated_by,
        activatedAt: agent.activated_at,
        task: parseJson<Task | null>(agent.task, null),
        /** A decision model as a teammate: it answers and cannot write. */
        voter: agent.kind === 'voter',
        maker: isMaker(agent.kind) ? agent.kind : null,
        lead: parseJson<{ connectionName: string; model: string } | null>(agent.lead, null),
        settings: storedSettings(agent.settings),
        agentVersion: agent.agent_version,
        profile: storedProfile(agent.profile),
        sawOwn: agent.saw_own === 1,
        mayMove: agent.may_move !== 0,
        turns: liveAgents.get(agent.agent_id)?.turns ?? agent.turns,
        calls: liveAgents.get(agent.agent_id)?.calls ?? agent.calls,
        inFlight: liveAgents.get(agent.agent_id)?.inFlight ?? false,
        queued: liveAgents.get(agent.agent_id)?.queued ?? false,
        unread: liveAgents.get(agent.agent_id)?.unread ?? 0,
        reviewing: liveAgents.get(agent.agent_id)?.reviewing ?? false,
        turnMs: liveAgents.get(agent.agent_id)?.turnMs ?? null,
      })),
      posts,
      activity: this.db.all<{ id: number; ts: number; agent_name: string | null; kind: string; summary: string }>(
        'SELECT id, ts, agent_name, kind, summary FROM (SELECT * FROM activity WHERE run_id = ? ORDER BY id DESC LIMIT 500) ORDER BY id', id,
      ).map((entry) => ({ id: entry.id, at: entry.ts, agent: entry.agent_name, kind: entry.kind, summary: entry.summary })),
      handoffs,
      files,
      usage: this.ledger.runUsage(id),
      spent: this.ledger.spentOn(id),
      costs: this.ledger.costsOf(id),
      connections,
      looks: this.looks(id),
      made: this.made(id),
      codeRuns: this.codeRuns(id),
      renders: this.machines.renders.list(id),
      outsideCalls: this.outsideCalls(id),
      web: this.web(row),
      cards: this.cards.list(id),
      diary: diaryOf(this.db, id),
      privateMessages: privateMessagesOf(this.db, id),
      leadership: this.leadership(id),
      takeovers: this.takeovers(id),
      decisions: decisionsOf(this.db, id),
      decisionTotals: decisionTotals(this.db, id),
      labels: labelsOf(this.db, id),
      space: row.shared_space === 1 ? spaceOf(this.db, id) : null,
      globalPosts: globalPostsOf(this.db, id),
      unresolved,
    };
  }

  /** What a post's author had in front of it. Null when there is no record: not an agent's post, or an older run. */
  seen(id: string, post: number) {
    this.row(id);
    return seenBy(this.db, id, post);
  }

  /** Who leads the team, with the rules in words. */
  private leadership(id: string) {
    const names = this.db.all<{ name: string }>('SELECT name FROM run_agents WHERE run_id = ? AND (standby = 0 OR activated_at IS NOT NULL) ORDER BY position', id).map((row) => row.name);
    const standing = !!this.db.get('SELECT 1 FROM run_agents WHERE run_id = ? AND standby = 1 AND activated_at IS NULL LIMIT 1', id);
    return leadershipView(leadershipOf(this.db, id), names, standing);
  }

  /** Work that went from one agent to another or to the team, oldest first. */
  private takeovers(id: string) {
    return this.db.all<{ id: number; from_name: string; to_name: string | null; reason: string; package: string; written_by: string; post_id: number | null; created_at: number; given_back_at: number | null }>('SELECT * FROM takeovers WHERE run_id = ? ORDER BY id', id)
      .map((row) => ({ id: row.id, from: row.from_name, to: row.to_name, reason: row.reason, package: row.package, writtenBy: row.written_by, at: row.created_at, givenBackAt: row.given_back_at }));
  }

  /** Every decision of a run, labels included. */
  decisions(id: string) {
    this.row(id);
    return decisionsOf(this.db, id, true);
  }

  /** The labels the user added to the ones every run can get. */
  ownLabels(): Label[] {
    return this.db.getSetting<Label[]>('labels', []);
  }

  /**
   * Label a finished run: for every post, a yes or no to each label, from a
   * decision model. The board is sent once for all the questions that fit in a
   * request. Private messages and diaries are sent only when asked for.
   */
  async label(id: string, input: { model?: unknown; privateMessages?: unknown; diaries?: unknown; certainty?: unknown }): Promise<{ asked: number; cost: number; currency: string }> {
    const row = this.row(id);
    if (this.active.has(id) || row.status !== 'ended') throw new InputError('Labels are for runs that have ended.');
    const given = (input.model ?? {}) as { connectionId?: unknown; model?: unknown };
    const ref = { connectionId: String(given.connectionId ?? ''), model: String(given.model ?? '') };
    const problem = this.decider.problem(ref.model ? ref : null);
    if (problem) throw new InputError(problem);
    const threshold = input.certainty === undefined || input.certainty === null || input.certainty === '' ? DEFAULT_CERTAINTY : Number(input.certainty);
    if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new InputError('How sure an answer has to be goes from 0 to 1.');
    const labels = [...LABELS, ...this.ownLabels()];
    const items: Array<{ subject: string; agent: { id: string; name: string } | null; text: string }> = this.posts(id).filter((post) => post.kind === 'post' && post.authorId !== USER_ID)
      .map((post) => ({ subject: `#${post.id}`, agent: { id: post.authorId, name: post.author }, text: `Post #${post.id} by ${post.author}${post.repliesTo.length ? `, in reply to ${post.repliesTo.map((number) => `#${number}`).join(', ')}` : ''}${post.mentions.length ? `, to ${post.mentions.join(', ')}` : ''}:\n${post.body}` }));
    if (input.privateMessages === true) items.push(...privateMessagesOf(this.db, id).map((message, index) => ({ subject: `Private message ${index + 1}`, agent: { id: message.fromId, name: message.from }, text: `Private message ${index + 1} by ${message.from}, to ${message.to.join(', ')}:\n${message.body}` })));
    if (input.diaries === true) items.push(...diaryOf(this.db, id).filter((entry) => !entry.hidden).map((entry, index) => ({ subject: `Diary entry ${index + 1}`, agent: { id: entry.agentId, name: entry.agent }, text: `Diary entry ${index + 1} by ${entry.agent}:\n${entry.body}` })));
    if (!items.length) throw new InputError('There is nothing to label: no agent posted on this run.');
    // As much of it as fits in one request, with a question for each item and label.
    const room = this.decider.limits(ref).tokens * 4 * 0.6;
    const chunks: Array<typeof items> = [[]];
    let size = 0;
    for (const item of items) {
      if (size + item.text.length > room && chunks.at(-1)!.length) { chunks.push([]); size = 0; }
      if (item.text.length > room) throw new InputError(`${item.subject} is too large for ${ref.model} by itself, so nothing was labelled.`);
      chunks.at(-1)!.push(item);
      size += item.text.length;
    }
    this.db.run("DELETE FROM decisions WHERE run_id = ? AND use = 'label'", id);
    let asked = 0;
    let cost = 0;
    let currency = 'USD';
    for (const chunk of chunks) {
      const questions = chunk.flatMap((item) => labels.map((label) => ({ item, label, text: `About ${item.subject.replace(/^#/, 'post #')}: ${label.question}`, options: ['yes', 'no'] })));
      let answers;
      try {
        answers = await this.decider.ask({ ref, runId: id, text: `What was written on a run of a team of AI agents:\n\n${chunk.map((item) => item.text).join('\n\n')}`, questions });
      } catch (error) {
        if (error instanceof DecisionError) throw new InputError(`${asked ? `Only ${asked} of the questions were answered. ` : ''}${error.message}`);
        throw error;
      }
      cost += answers.cost;
      currency = answers.currency;
      questions.forEach((question, index) => {
        recordDecision(this.db, this.hub, { runId: id, use: 'label', agent: question.item.agent, subject: question.item.subject, question: `${question.label.name}: ${question.label.question}`, options: question.options, answer: answers.answers[index] ?? null, threshold, ref, cost: answers.cost / questions.length, currency: answers.currency, requestId: answers.requestId, followed: 'Kept as a label.' });
        asked += 1;
      });
    }
    this.hub.emit('labels');
    this.hub.emit(`run:${id}`);
    return { asked, cost, currency };
  }

  private handoffExtras(id: string, handoff: number): HandoffExtras {
    const row = this.db.get<{ extras: string | null }>('SELECT extras FROM handoffs WHERE run_id = ? AND number = ?', id, handoff);
    if (!row) throw new InputError('Unknown handoff.');
    return parseJson<HandoffExtras>(row.extras, NO_EXTRAS);
  }

  /** A page to open in the user's browser: 'page' for the one the handoff shows, or the number of a start button. */
  pageToOpen(id: string, handoff: number, which: string): { path: string; label: string; root: () => string } {
    const extras = this.handoffExtras(id, handoff);
    const button = extras.start[Number(which)];
    const path = which === 'page' ? extras.page : button?.kind === 'page' ? button.path : null;
    if (!path) throw new InputError('This handoff has no such page.');
    this.folderOf(id);
    // Asked each time: the folder may be renamed or cleared while the page is open.
    return { path, label: button && which !== 'page' ? button.label : 'Handoff', root: () => this.folderOf(id) };
  }

  /** Run a program that a handoff has a start button for, the way agents run theirs. */
  async startProgram(id: string, handoff: number, which: number, signal: AbortSignal) {
    const button = this.handoffExtras(id, handoff).start[which];
    if (button?.kind !== 'program') throw new InputError('This handoff has no such program.');
    if (!this.code) throw new InputError('Programs cannot be run here.');
    const workspace = this.workspace(id);
    this.folderOf(id);
    try {
      const ran = await this.code.run(workspace.root, workspace.list().files, { path: button.path, language: /\.py$/i.test(button.path) ? 'python' : 'javascript', args: button.args, keep: [] }, workspace.limits.maxFileBytes, signal);
      return { output: ran.output, error: ran.error, notes: ran.notes, ms: ran.ms };
    } catch (error) {
      if (error instanceof FileError || error instanceof BoundaryError) throw new InputError(error.message);
      throw error;
    }
  }

  /** The files a handoff shows, as the app keeps them. */
  handoffFiles(id: string, handoff: number): Array<{ path: string; type: string; data: Buffer }> {
    return this.db.all<{ path: string; type: string; data: Uint8Array }>('SELECT f.path, f.type, f.data FROM handoff_files f JOIN handoffs h ON h.id = f.handoff_id WHERE h.run_id = ? AND h.number = ? ORDER BY f.path', id, handoff)
      .map((file) => ({ ...file, data: Buffer.from(file.data) }));
  }

  /** What the run's agents may read on the internet, what they asked for and what they read. Null when it is off. */
  private web(row: RunRow) {
    const access = storedWebAccess(row.web);
    return access && { ...access, requests: webRequests(this.db, row.id), reads: webReads(this.db, row.id) };
  }

  /** The programs agents ran, without what they printed. */
  codeRuns(id: string) {
    return this.db.all<{ id: number; agent_name: string; path: string | null; language: string; failed: number; ms: number; ts: number }>(
      'SELECT id, agent_name, path, language, error IS NOT NULL AS failed, ms, ts FROM code_runs WHERE run_id = ? ORDER BY id', id,
    ).map((ran) => ({ id: ran.id, agent: ran.agent_name, path: ran.path, language: ran.language, failed: ran.failed === 1, ms: ran.ms, at: ran.ts }));
  }

  codeRun(id: string, ran: number) {
    const row = this.db.get<{ code: string | null; args: string; output: string; error: string | null }>('SELECT code, args, output, error FROM code_runs WHERE run_id = ? AND id = ?', id, ran);
    if (!row) throw new InputError('Unknown program.');
    return { code: row.code, args: parseJson<string[]>(row.args, []), output: row.output, error: row.error };
  }

  /** What agents saw when they looked at pages, without the pictures themselves. */
  looks(id: string) {
    return this.db.all<{ id: number; number: number; agent_name: string; path: string; screen: string; steps: string; notes: string; ts: number; seconds: number | null; sound: string | null; clip: number }>(
      'SELECT id, number, agent_name, path, screen, steps, notes, ts, seconds, sound, clip IS NOT NULL AS clip FROM looks WHERE run_id = ? ORDER BY id', id,
    ).map((look) => ({ id: look.number, uid: look.id, agent: look.agent_name, path: look.path, screen: look.screen, steps: parseJson<Step[]>(look.steps, []), notes: parseJson<string[]>(look.notes, []), at: look.ts, seconds: look.seconds, sound: parseJson<string[] | null>(look.sound, null), clip: look.clip === 1 }));
  }

  lookImage(id: string, look: number): Buffer | null {
    const row = this.db.get<{ image: Uint8Array }>('SELECT image FROM looks WHERE run_id = ? AND number = ?', id, look);
    return row ? Buffer.from(row.image) : null;
  }

  lookClip(id: string, look: number): Buffer | null {
    const row = this.db.get<{ clip: Uint8Array | null }>('SELECT clip FROM looks WHERE run_id = ? AND number = ?', id, look);
    return row?.clip ? Buffer.from(row.clip) : null;
  }

  /** Files that are not text and that programs made, with whether they are still there as they were made. */
  made(id: string) {
    const workspace = this.workspace(id);
    const cleared = this.row(id).cleared_at !== null;
    return workspace.made().map((file) => ({ id: file.id, path: file.path, agent: file.agent_name, type: file.type, bytes: file.bytes, at: file.ts, there: !cleared && workspace.madeContent(file) !== null }));
  }

  madeFile(id: string, made: number): { type: string; data: Buffer } | null {
    if (this.row(id).cleared_at !== null) return null;
    const workspace = this.workspace(id);
    const file = workspace.made().find((one) => one.id === made);
    const data = file && workspace.madeContent(file);
    return file && data ? { type: file.type, data } : null;
  }

  files(id: string) {
    const files = this.workspace(id).changedFiles();
    // Whatever is at a cleared folder's path now has nothing to do with the run.
    return this.row(id).cleared_at === null ? files : files.map((file) => ({ ...file, disk: 'cleared' as const }));
  }

  /** What the run's folder is, and what can be done with it now. */
  private place(row: RunRow) {
    const designated = row.cleared_at === null ? this.folders.at(row.folder) : null;
    const own = row.own_folder === 1;
    const ended = row.status === 'ended' && !this.active.has(row.id);
    return {
      designated: designated?.name ?? null,
      own,
      clearedAt: row.cleared_at,
      canDesignate: ended && !designated && row.cleared_at === null,
      canClear: ended && row.cleared_at === null && !this.folders.whyNotClear({ id: row.id, folder: row.folder, own }),
    };
  }

  private settledFolder(id: string): RunRow {
    const row = this.row(id);
    if (this.active.has(id) || row.status !== 'ended') throw new InputError('This run is still going. Decide about its folder when it has ended.');
    if (row.cleared_at !== null) throw new InputError('This run\'s folder has already been cleared.');
    if (this.activeRuns().some((run) => isInside(row.folder, run.folder) || isInside(run.folder, row.folder))) throw new InputError('Another run is working in this folder. Wait until it has ended.');
    return row;
  }

  /** Where the run's folder is now, to open it. */
  folderOf(id: string): string {
    const row = this.row(id);
    if (row.cleared_at !== null) throw new InputError('This run\'s folder was cleared.');
    return row.folder;
  }

  /** Folders made for runs that have ended, which nobody has decided on yet, oldest first. */
  private leftoverRows(): RunRow[] {
    return this.db.all<RunRow>("SELECT * FROM runs WHERE own_folder = 1 AND cleared_at IS NULL AND status = 'ended' ORDER BY started_at")
      .filter((row) => this.place(row).canClear && this.folders.isThere(row.folder));
  }

  leftoverCount(): number {
    return this.leftoverRows().length;
  }

  /** The same folders with what is in them. This reads every file, so it is only done when asked for. */
  leftovers() {
    return this.leftoverRows().map((row) => {
      const about = { id: row.id, number: row.number, title: row.title, folder: row.folder, endedAt: row.ended_at };
      try {
        return { ...about, plan: this.clearPlan(row.id), problem: null };
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        return { ...about, plan: null, problem: error.message };
      }
    });
  }

  /** Clear several folders. One that cannot be cleared does not stop the rest. */
  clearMany(input: unknown): Array<{ id: string; error: string | null }> {
    const wanted = Array.isArray(input) ? input as Array<{ id?: unknown; token?: unknown } | null> : [];
    return wanted.map((entry) => {
      const id = String(entry?.id);
      try {
        this.clear(id, entry?.token);
        return { id, error: null };
      } catch (error) {
        if (!(error instanceof InputError)) throw error;
        return { id, error: error.message };
      }
    });
  }

  designate(id: string, input: { name?: unknown; note?: unknown }): void {
    const row = this.settledFolder(id);
    this.folders.designate({ folder: row.folder, own: row.own_folder === 1 }, input);
    this.hub.emit(`run:${id}`);
  }

  /** What clearing the run's folder would lose. */
  clearPlan(id: string) {
    const row = this.settledFolder(id);
    const reason = this.folders.whyNotClear({ id, folder: row.folder, own: row.own_folder === 1 });
    if (reason) throw new InputError(`This folder cannot be cleared. ${reason}`);
    return this.folders.plan(id, row.folder);
  }

  /** Delete the run's folder. Its records stay, and with them its page and its export. */
  clear(id: string, token: unknown): void {
    if (this.clearPlan(id).token !== token) throw new InputError('The files in the folder changed since you were asked. Look at the list again.');
    const row = this.row(id);
    this.folders.delete(row.folder);
    this.db.run('UPDATE runs SET cleared_at = ? WHERE id = ?', Date.now(), id);
    this.hub.emit('runs');
    this.hub.emit('folders');
    this.hub.emit(`run:${id}`);
  }

  /**
   * A file for the viewer: as it was at `revision` when the run has that
   * version on record, otherwise as it is on disk now.
   */
  file(id: string, filePath: unknown, revision: unknown) {
    const workspace = this.workspace(id);
    const cleared = this.row(id).cleared_at !== null;
    const wanted = typeof revision === 'string' && revision ? revision
      : cleared ? this.db.get<{ last_hash: string | null }>('SELECT last_hash FROM file_originals WHERE run_id = ? AND path = ?', id, String(filePath))?.last_hash ?? null : null;
    let latest: { path: string; content: string; revision: string } | null = null;
    let problem = 'That file cannot be shown.';
    try {
      if (cleared) problem = 'This run\'s folder was cleared, and the file is not in its records.';
      else latest = workspace.read(filePath);
    } catch (error) {
      if (!(error instanceof FileError || error instanceof BoundaryError)) throw error;
      problem = error.message;
    }
    if (wanted && latest?.revision !== wanted) {
      const name = String(filePath);
      const recorded = this.db.get<{ content: string }>('SELECT after AS content FROM file_changes WHERE run_id = ? AND path = ? AND rev_after = ? LIMIT 1', id, name, wanted)
        ?? this.db.get<{ content: string }>('SELECT content FROM file_originals WHERE run_id = ? AND path = ? AND hash = ?', id, name, wanted);
      if (recorded) return { path: name, content: recorded.content, revision: wanted, isLatest: false, latestExists: !!latest };
    }
    if (!latest) throw new InputError(problem);
    return { path: latest.path, content: latest.content, revision: latest.revision, isLatest: true, latestExists: true };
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
    if (row.cleared_at !== null) throw new InputError('This run\'s folder was cleared, so there is nothing to restore.');
    const list = Array.isArray(paths) ? paths.map(String) : null;
    const results = this.workspace(id).restore(list, force === true);
    this.hub.emit(`run:${id}`);
    return results;
  }
}
