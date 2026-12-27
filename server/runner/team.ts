import { parseJson } from '../db.js';
import { InputError } from '../providers.js';
import { normalizeRelative } from '../workspace.js';
import { MERGED } from './features.js';

/**
 * What a run can have besides its team: agents that stand by, parts of
 * profiles that agents are shown, and what becomes of the work of an agent
 * that cannot go on. All of it is off unless New run chose it.
 */

// ---- profiles ----

/** Who is shown which part of whose profile. Capabilities of the team itself follow the run's capability view. */
export interface ProfileView {
  own: { description: boolean; skills: boolean };
  mates: { description: boolean; skills: boolean };
  standby: { description: boolean; skills: boolean; capabilities: boolean };
}

export const NO_PROFILES: ProfileView = { own: { description: false, skills: false }, mates: { description: false, skills: false }, standby: { description: false, skills: false, capabilities: false } };

export function readProfiles(input: unknown): ProfileView {
  const from = (typeof input === 'object' && input !== null ? input : {}) as Record<string, Record<string, unknown> | undefined>;
  const on = (group: string, part: string) => from[group]?.[part] === true;
  return { own: { description: on('own', 'description'), skills: on('own', 'skills') }, mates: { description: on('mates', 'description'), skills: on('mates', 'skills') }, standby: { description: on('standby', 'description'), skills: on('standby', 'skills'), capabilities: on('standby', 'capabilities') } };
}

export const storedProfiles = (text: unknown): ProfileView => readProfiles(parseJson<unknown>(text, null));
export const showsAny = (view: ProfileView): boolean => Object.values(view).some((group) => Object.values(group).some(Boolean));

// ---- standby agents ----

/** What an activating agent narrowed a standby agent to. Null parts are not narrowed. */
export interface Narrow { change: string[] | null; read: string[] | null; tools: string[] }

/** What a standby agent was activated for. */
export interface Task {
  task: string;
  files: string[];
  posts: number[];
  narrow: Narrow | null;
  /** It was activated to take over somebody's work. */
  takeover?: boolean;
}

const inside = (path: string, folder: string) => folder === '' || path.toLowerCase() === folder.toLowerCase() || path.toLowerCase().startsWith(`${folder.toLowerCase()}/`);

/** Whether what an agent was narrowed to leaves this open. A file that cannot be read cannot be changed either. */
export function narrowAllows(narrow: Narrow, what: 'change' | 'read' | 'tool', target: string): boolean {
  if (what === 'tool') return !narrow.tools.includes(target);
  if (narrow.read && !narrow.read.some((folder) => inside(target, folder))) return false;
  return what === 'read' || !narrow.change || narrow.change.some((folder) => inside(target, folder));
}

export function narrowWords(narrow: Narrow): string[] {
  return [
    ...(narrow.change ? [`can change only ${narrow.change.map((path) => path || 'the whole folder').join(', ')}`] : []),
    ...(narrow.read ? [`can read only ${narrow.read.map((path) => path || 'the whole folder').join(', ')}`] : []),
    ...(narrow.tools.length ? [`cannot use ${narrow.tools.join(', ')}`] : []),
  ];
}

/** Read what an activating agent asked to narrow. Paths are checked like any other. Null when nothing is narrowed. */
export function readNarrow(args: Record<string, unknown>, tools: string[]): Narrow | null {
  const paths = (input: unknown): string[] | null => {
    if (!Array.isArray(input) || !input.length) return null;
    return [...new Set(input.map((path) => (/^\s*\.?[\\/]?\s*$/.test(String(path)) ? '' : normalizeRelative(path).join('/'))))];
  };
  const without = Array.isArray(args.without_tools) ? [...new Set(args.without_tools.map(String))] : [];
  const unknown = without.find((name) => !tools.includes(name));
  if (unknown) throw new InputError(`"${unknown}" is not a tool it has. Its tools: ${[...new Set(tools)].filter((name) => !MERGED.has(name)).join(', ')}.`);
  const narrow: Narrow = { change: paths(args.change_only), read: paths(args.read_only), tools: without };
  return narrow.change || narrow.read || narrow.tools.length ? narrow : null;
}

// ---- takeovers ----

/** `wait`: nothing but the announcement. `team`: the work is posted for anyone to pick up. `agent`: it goes to `to`, then to `then`, then to the team. */
export type TakeoverMode = 'wait' | 'team' | 'agent';
export interface TakeoverChoice { mode: TakeoverMode; /** An agent's id: a teammate, or a standby agent, which is activated for it. */ to: string | null; then: string | null }
export interface TakeoverSetup extends TakeoverChoice {
  /** How long an agent whose provider does not answer has to be away before its work goes on, in minutes of the run. */
  awayMinutes: number;
  /** Agents for which it is different, by id. */
  agents: Record<string, TakeoverChoice>;
}

export const DEFAULT_AWAY_MINUTES = 5;
export const NO_TAKEOVER: TakeoverSetup = { mode: 'wait', to: null, then: null, awayMinutes: DEFAULT_AWAY_MINUTES, agents: {} };

function readChoice(input: unknown, ids: string[], label: string): TakeoverChoice {
  const from = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
  const mode = from.mode === 'team' || from.mode === 'agent' ? from.mode : 'wait';
  if (from.mode !== undefined && from.mode !== null && !['wait', 'team', 'agent'].includes(String(from.mode))) throw new InputError(`${label}: choose wait, team or agent.`);
  const one = (key: string) => {
    const id = from[key] === undefined || from[key] === null || from[key] === '' ? null : String(from[key]);
    if (id !== null && !ids.includes(id)) throw new InputError(`${label}: the agent the work should go to is not on this run, on the team or on standby.`);
    return id;
  };
  const to = mode === 'agent' ? one('to') : null;
  if (mode === 'agent' && to === null) throw new InputError(`${label}: choose the agent the work should go to.`);
  const then = mode === 'agent' ? one('then') : null;
  return { mode, to, then: then === to ? null : then };
}

/** `ids` are all agents of the run, standby ones included. */
export function readTakeover(input: unknown, ids: string[]): TakeoverSetup {
  if (input === undefined || input === null) return NO_TAKEOVER;
  const from = (typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const away = from.awayMinutes === undefined || from.awayMinutes === null || from.awayMinutes === '' ? DEFAULT_AWAY_MINUTES : Number(from.awayMinutes);
  if (!Number.isFinite(away) || away < 0 || away > 24 * 60) throw new InputError('The time an agent has to be away before its work goes on is 0 minutes or more.');
  const agents: Record<string, TakeoverChoice> = {};
  for (const [id, choice] of Object.entries((typeof from.agents === 'object' && from.agents !== null ? from.agents : {}) as Record<string, unknown>)) {
    if (!ids.includes(id)) continue;
    const read = readChoice(choice, ids, 'What happens when one agent cannot go on');
    if (read.to === id || read.then === id) throw new InputError('An agent cannot take over its own work.');
    agents[id] = read;
  }
  return { ...readChoice(from, ids, 'What happens when an agent cannot go on'), awayMinutes: away, agents };
}

export const storedTakeover = (text: unknown): TakeoverSetup => {
  const stored = parseJson<Partial<TakeoverSetup> | null>(text, null);
  return stored ? { ...NO_TAKEOVER, ...stored, agents: stored.agents ?? {} } : NO_TAKEOVER;
};

export const passesWork = (setup: TakeoverSetup): boolean => setup.mode !== 'wait' || Object.values(setup.agents).some((choice) => choice.mode !== 'wait');
