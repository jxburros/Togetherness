import { isCapabilityView } from './capabilities.js';
import { newId, parseJson, type Db } from './db.js';
import type { Folders } from './folders.js';
import type { Grant } from './outside-tools.js';
import { MOVED_LOCAL, type Providers } from './providers.js';
import { SPENDINGS, type Spending } from './free.js';
import { InputError } from './providers.js';
import { FACTORY_DEFAULTS } from './runner/limits.js';
import { storedWebAccess } from './web.js';
import { NO_DECISIONS, readDecisions, storedDecisions, type DecisionSetup } from './decisions.js';
import { storedReserved, type Reserved } from './leadership.js';
import { NO_TAKEOVER, readProfiles, storedProfiles, storedTakeover, type ProfileView, type TakeoverSetup } from './runner/team.js';

/**
 * New run forms the user saved, to start from again. A setup names agents,
 * folders and boards; it holds no copy of them, so a run started from it uses
 * them as they are then. Secrets are never part of one.
 */

const MAX_NAME_CHARS = 60;

/** What New run's form holds, apart from secrets. */
export interface RunForm {
  directive: string;
  /** In the order of first posts, if that is chosen. */
  agentIds: string[];
  /** 'new' for a new folder in the main workspace, 'in:' and its id for one in another, 'other' for the path in `folder`, or the id of a named folder. */
  place: string;
  folder: string;
  ordering: 'random' | 'chosen';
  capabilityView: string;
  reportCards: boolean;
  diary: boolean;
  sharedSpace: boolean;
  runCode: boolean;
  /** Agents may run commands on the machine of the workspace, if it has one. */
  commands: boolean;
  privateMessages: boolean;
  leaders: boolean;
  descriptions: 'auto' | 'full' | 'demand';
  postsAs: 'alerts' | 'full';
  webLevel: 'off' | 'ask' | 'sites';
  webSites: string;
  spending: Spending;
  /** The connection and model to go on with, as JSON, or '' for none. */
  fallback: string;
  /** The user's tools by id: true for everyone, or the ids of the agents that get one. */
  tools: Record<string, true | string[]>;
  /** A global board's id, or '' for none. */
  board: string;
  /** As typed. A limit that is left out follows the default of the day. */
  limits: Record<string, string>;
  /** Agents that stand by, by id. */
  standbyIds: string[];
  /** Which parts of profiles agents are shown. */
  profiles: ProfileView;
  /** What only leadership can do. */
  reserved: Reserved;
  /** What becomes of the work of an agent that cannot go on. */
  takeover: TakeoverSetup;
  /** What decision models are used for. */
  decisions: DecisionSetup;
}

/** Whatever was stored, as what New run can show. Agents that are named are checked when the form is used. */
function cleanTakeover(input: unknown): TakeoverSetup {
  const from = (typeof input === 'object' && input !== null ? input : {}) as Record<string, any>;
  const choice = (one: Record<string, any> | undefined) => ({ mode: one?.mode === 'team' || one?.mode === 'agent' ? one.mode : 'wait' as const, to: typeof one?.to === 'string' && one.to ? one.to : null, then: typeof one?.then === 'string' && one.then ? one.then : null });
  const away = Number(from.awayMinutes);
  return { ...choice(from), awayMinutes: Number.isFinite(away) && away >= 0 && from.awayMinutes !== '' && from.awayMinutes !== null && from.awayMinutes !== undefined ? away : NO_TAKEOVER.awayMinutes, agents: Object.fromEntries(Object.entries((typeof from.agents === 'object' && from.agents !== null ? from.agents : {}) as Record<string, any>).map(([id, one]) => [id, choice(one)])) };
}

function cleanDecisions(input: unknown): DecisionSetup {
  try { return readDecisions(input); } catch { return NO_DECISIONS; }
}

interface SetupRow { id: string; name: string; form: string; created_at: number; updated_at: number; used_at: number | null }

const LIMITS = new Set<string>(['maxCalls', 'maxMinutes', ...Object.keys(FACTORY_DEFAULTS).filter((key) => key !== 'calls' && key !== 'minutes')]);

/** Only what belongs in a form, whatever else came along. */
export function cleanForm(input: unknown): RunForm {
  const from = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const text = (key: string, max: number) => (typeof from[key] === 'string' ? from[key].slice(0, max) : '');
  const tools = (typeof from.tools === 'object' && from.tools !== null ? from.tools : {}) as Record<string, unknown>;
  const limits = (typeof from.limits === 'object' && from.limits !== null ? from.limits : {}) as Record<string, unknown>;
  return {
    directive: text('directive', 200_000),
    agentIds: Array.isArray(from.agentIds) ? [...new Set(from.agentIds.map(String))] : [],
    place: text('place', 100) || 'new',
    folder: text('folder', 4000),
    ordering: from.ordering === 'chosen' ? 'chosen' : 'random',
    capabilityView: isCapabilityView(from.capabilityView) ? from.capabilityView : 'hidden',
    reportCards: from.reportCards === true,
    diary: from.diary === true,
    sharedSpace: from.sharedSpace === true,
    runCode: from.runCode === true,
    commands: from.commands !== false,
    privateMessages: from.privateMessages === true,
    leaders: from.leaders === true,
    descriptions: from.descriptions === 'full' || from.descriptions === 'demand' ? from.descriptions : 'auto',
    postsAs: from.postsAs === 'full' ? 'full' : 'alerts',
    spending: SPENDINGS.find((one) => one === from.spending) ?? 'as_set',
    fallback: text('fallback', 1000),
    webLevel: from.webLevel === 'ask' || from.webLevel === 'sites' ? from.webLevel : 'off',
    webSites: text('webSites', 20_000),
    tools: Object.fromEntries(Object.entries(tools).filter(([, who]) => who === true || Array.isArray(who)).map(([id, who]) => [id, who === true ? true : (who as unknown[]).map(String)])),
    board: text('board', 100),
    limits: Object.fromEntries(Object.entries(limits).filter(([key, value]) => LIMITS.has(key) && ['string', 'number'].includes(typeof value) && String(value).trim() !== '').map(([key, value]) => [key, String(value)])),
    // An agent is on the team or on standby, not both.
    standbyIds: Array.isArray(from.standbyIds) ? [...new Set(from.standbyIds.map(String))].filter((id) => !(Array.isArray(from.agentIds) && from.agentIds.map(String).includes(id))) : [],
    profiles: readProfiles(from.profiles),
    reserved: storedReserved(JSON.stringify(from.reserved ?? null)),
    takeover: cleanTakeover(from.takeover),
    decisions: cleanDecisions(from.decisions),
  };
}

export class Setups {
  constructor(private db: Db, private folders: Folders, private providers: Providers) {}

  private row(id: string): SetupRow {
    const row = this.db.get<SetupRow>('SELECT * FROM setups WHERE id = ?', id);
    if (!row) throw new InputError('That setup does not exist any more.');
    return row;
  }

  private name(input: unknown, but = ''): string {
    const name = typeof input === 'string' ? input.replace(/\s+/g, ' ').trim() : '';
    if (!name) throw new InputError('Give the setup a name.');
    if (name.length > MAX_NAME_CHARS) throw new InputError(`A name may be at most ${MAX_NAME_CHARS} characters.`);
    if (this.db.get('SELECT 1 FROM setups WHERE name = ? COLLATE NOCASE AND id != ?', name, but)) throw new InputError(`There is already a setup called ${name}.`);
    return name;
  }

  /** The form as it can be used now, and what had to be left out of it. */
  private usable(stored: RunForm): { form: RunForm; notes: string[] } {
    const form = { ...stored };
    const notes: string[] = [];
    const there = (where: string) => (id: string) => {
      const agent = this.db.get<{ name: string; deleted_at: number | null; sunset_at: number | null }>('SELECT name, deleted_at, sunset_at FROM agents WHERE id = ?', id);
      if (agent && agent.deleted_at === null && agent.sunset_at === null) return true;
      notes.push(agent && agent.deleted_at === null ? `${agent.name} is sunset and joins no new run, so it is not ${where}.` : `${agent?.name ?? 'An agent'} was deleted and is not ${where}.`);
      return false;
    };
    form.agentIds = stored.agentIds.filter(there('on this team'));
    form.standbyIds = stored.standbyIds.filter((id) => !form.agentIds.includes(id)).filter(there('on standby'));
    // Up to 0.22.0 a decision model could be on the team from the start.
    const limited = form.agentIds.filter((id) => { const agent = this.db.get<{ connection_id: string; model: string; kind: string | null }>('SELECT connection_id, model, kind FROM agents WHERE id = ?', id); return !!agent && this.providers.limitedKind(agent.connection_id, agent.model, agent.kind) !== null; });
    if (limited.length) {
      form.agentIds = form.agentIds.filter((id) => !limited.includes(id));
      form.standbyIds = [...form.standbyIds, ...limited];
      notes.push(`${limited.map((id) => this.db.get<{ name: string }>('SELECT name FROM agents WHERE id = ?', id)!.name).join(', ')} ${limited.length === 1 ? 'does' : 'do'} one thing only, so ${limited.length === 1 ? 'it stands' : 'they stand'} by until the team calls on ${limited.length === 1 ? 'it' : 'them'}.`);
    }
    // Work can only go to an agent that is still on the run.
    const on = [...form.agentIds, ...form.standbyIds];
    const kept = (choice: { mode: 'wait' | 'team' | 'agent'; to: string | null; then: string | null }, whose: string) => {
      const still = (id: string | null) => (id !== null && on.includes(id) ? id : null);
      const [to, then] = [still(choice.to), still(choice.then)];
      if (choice.mode !== 'agent' || (to === choice.to && then === choice.then)) return choice;
      // With the first choice gone, the second is the one.
      const first = to ?? then;
      notes.push(`An agent that ${whose} work should go to is not on this run any more${first === null ? ', so it goes to the team' : ''}.`);
      return first === null ? { mode: 'team' as const, to: null, then: null } : { mode: 'agent' as const, to: first, then: to === null ? null : then };
    };
    form.takeover = { ...stored.takeover, ...kept(stored.takeover, "an agent's"), agents: Object.fromEntries(Object.entries(stored.takeover.agents).filter(([id]) => on.includes(id)).map(([id, choice]) => [id, kept(choice, "one agent's")])) };
    const model = stored.decisions.model;
    if (model && !this.db.get('SELECT 1 FROM models m JOIN connections c ON c.id = m.connection_id WHERE m.connection_id = ? AND m.model = ? AND m.decision = 1 AND m.enabled = 1 AND c.deleted_at IS NULL', model.connectionId, model.model)) {
      form.decisions = { ...stored.decisions, model: null };
      notes.push(`Its decision model, ${model.model}, is not there any more. Choose another, or what it was used for stays off.`);
    }
    // What a program on the computer this was moved from served is not here by itself.
    for (const id of this.db.getSetting<string[]>(MOVED_LOCAL, [])) {
      const connection = this.db.get<{ name: string }>('SELECT name FROM connections WHERE id = ? AND deleted_at IS NULL', id);
      if (!connection) continue;
      const users = [...form.agentIds, ...form.standbyIds].flatMap((agent) => this.db.get<{ name: string }>('SELECT name FROM agents WHERE id = ? AND (connection_id = ? OR lead_connection_id = ?)', agent, id, id)?.name ?? []);
      if (form.decisions.model?.connectionId === id) users.push('its decision model');
      if (users.length) notes.push(`${connection.name} reached a program on the computer this was moved from, and has not been tested here. ${users.join(', ')} ${users.length === 1 ? 'needs' : 'need'} a model from it. Test it under Providers.`);
    }
    if (form.place.startsWith('in:') && !this.db.get('SELECT 1 FROM workspaces WHERE id = ?', form.place.slice(3))) {
      form.place = 'new';
      notes.push('Its workspace is no longer on the list, so a new folder in the first one is chosen.');
    }
    if (!['new', 'other'].includes(form.place) && !form.place.startsWith('in:') && !this.db.get('SELECT 1 FROM folders WHERE id = ?', form.place)) {
      form.place = 'new';
      notes.push('Its folder is not on your list any more, so a new one is chosen.');
    }
    if (form.board && !this.db.get('SELECT 1 FROM global_boards WHERE id = ? AND archived_at IS NULL', form.board)) {
      form.board = '';
      notes.push('Its global board was archived, so none is chosen.');
    }
    const here = Object.entries(form.tools).filter(([id]) => this.db.get('SELECT 1 FROM outside_tools WHERE id = ?', id));
    if (here.length < Object.keys(form.tools).length) notes.push('A tool it gave agents is not on your list any more and is left out.');
    form.tools = Object.fromEntries(here);
    return { form, notes };
  }

  list() {
    return this.db.all<SetupRow>('SELECT * FROM setups ORDER BY COALESCE(used_at, updated_at) DESC, rowid DESC')
      .map((row) => ({ id: row.id, name: row.name, updatedAt: row.updated_at, usedAt: row.used_at, ...this.usable(cleanForm(parseJson(row.form, {}))) }));
  }

  create(input: { name?: unknown; form?: unknown; runId?: unknown; directive?: unknown }): string {
    const name = this.name(input.name);
    const form = input.runId === undefined ? cleanForm(input.form) : this.ofRun(String(input.runId)).form;
    if (input.directive === false) form.directive = '';
    const id = newId('setup');
    const now = Date.now();
    this.db.run('INSERT INTO setups (id, name, form, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', id, name, JSON.stringify(form), now, now);
    return id;
  }

  change(id: string, input: { name?: unknown; form?: unknown; directive?: unknown; used?: unknown }): void {
    const row = this.row(id);
    if (input.used === true) this.db.run('UPDATE setups SET used_at = ? WHERE id = ?', Date.now(), id);
    if (input.name === undefined && input.form === undefined) return;
    const name = input.name === undefined ? row.name : this.name(input.name, id);
    const form = input.form === undefined ? row.form : JSON.stringify({ ...cleanForm(input.form), ...(input.directive === false ? { directive: '' } : {}) });
    this.db.run('UPDATE setups SET name = ?, form = ?, updated_at = ? WHERE id = ?', name, form, Date.now(), id);
  }

  copy(id: string): string {
    const row = this.row(id);
    const base = row.name.slice(0, MAX_NAME_CHARS - 10);
    let name = `${base} copy`;
    for (let n = 2; this.db.get('SELECT 1 FROM setups WHERE name = ? COLLATE NOCASE', name); n += 1) name = `${base} copy ${n}`;
    return this.create({ name, form: parseJson(row.form, {}) });
  }

  remove(id: string): void {
    this.db.run('DELETE FROM setups WHERE id = ?', this.row(id).id);
  }

  /** The form that would start a run like this one, with what differs in words. */
  ofRun(runId: string): { form: RunForm; notes: string[] } {
    const run = this.db.get<{
      directive: string; folder: string; max_calls: number; max_minutes: number; turn_steps: number; options: string | null; capability_view: string | null; report_cards: number; diary: number; shared_space: number;
      run_code: number; private_messages: number; leaders: number; web: string | null; global_board_id: string | null; own_folder: number; cleared_at: number | null; descriptions: 'auto' | 'full' | 'demand' | null; posts_as: string | null; posting_order: string | null; outside: string | null; spending: string | null; fallback: string | null;
      profiles: string | null; reserved: string | null; takeover: string | null; decisions: string | null; machine: string | null;
    }>('SELECT * FROM runs WHERE id = ? AND deleted_at IS NULL', runId);
    if (!run) throw new InputError('Unknown run.');
    const everyone = this.db.all<{ agent_id: string; name: string; connection_id: string; model: string; instructions: string; standby: number }>('SELECT * FROM run_agents WHERE run_id = ? ORDER BY position', runId);
    // Whoever stood by stands by again, whether or not somebody activated it.
    const team = everyone.filter((agent) => agent.standby !== 1);
    const order = parseJson<string[] | 'random' | null>(run.posting_order, null);
    const web = storedWebAccess(run.web);
    const named = run.cleared_at === null ? this.folders.at(run.folder) : null;
    const space = this.folders.spaceOf(run.folder);
    const { form, notes } = this.usable(cleanForm({
      directive: run.directive,
      agentIds: Array.isArray(order) ? [...order, ...team.map((agent) => agent.agent_id).filter((id) => !order.includes(id))] : team.map((agent) => agent.agent_id),
      standbyIds: everyone.filter((agent) => agent.standby === 1).map((agent) => agent.agent_id),
      profiles: storedProfiles(run.profiles), reserved: storedReserved(run.reserved), takeover: storedTakeover(run.takeover), decisions: storedDecisions(run.decisions),
      place: named ? named.id : run.own_folder === 1 || run.cleared_at !== null ? (space && space.id !== 'main' ? `in:${space.id}` : 'new') : 'other',
      folder: named || run.own_folder === 1 ? '' : run.folder,
      ordering: Array.isArray(order) ? 'chosen' : 'random',
      capabilityView: run.capability_view, reportCards: run.report_cards === 1, diary: run.diary === 1, sharedSpace: run.shared_space === 1, runCode: run.run_code === 1, commands: run.machine !== null || !space?.machineId, privateMessages: run.private_messages === 1, leaders: run.leaders === 1,
      descriptions: run.descriptions ?? 'full',
      postsAs: run.posts_as === 'alerts' ? 'alerts' : 'full',
      spending: run.spending ?? 'as_set', fallback: run.fallback ?? '',
      webLevel: web?.level ?? 'off', webSites: web?.sites.join('\n') ?? '',
      tools: Object.fromEntries(parseJson<Grant[]>(run.outside, []).map(({ id, agents }) => [id, agents ?? true])),
      board: run.global_board_id ?? '',
      limits: { ...parseJson<Record<string, number>>(run.options, {}), maxCalls: run.max_calls, maxMinutes: run.max_minutes, turnSteps: run.turn_steps },
    }));
    for (const agent of everyone) {
      const now = this.db.get<{ connection_id: string; model: string; instructions: string }>('SELECT connection_id, model, instructions FROM agents WHERE id = ? AND deleted_at IS NULL', agent.agent_id);
      if (now && (now.model !== agent.model || now.connection_id !== agent.connection_id || now.instructions !== agent.instructions)) notes.push(`${agent.name} was changed after this run and takes part as it is now.`);
    }
    if (order === null && team.length > 1) notes.push('This run did not keep the order of first posts, so it is random.');
    if (this.db.get('SELECT 1 FROM run_agents WHERE run_id = ? AND secret IS NOT NULL', runId)) notes.push('Secrets are not carried over.');
    return { form, notes };
  }
}
