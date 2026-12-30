import { useSyncExternalStore } from 'react';
import { CAPABILITY_VIEWS, type CapabilityView } from './Capabilities';
import { SPENDINGS, type Spending } from './Free';
import { STARTER_SITES, WEB_LEVELS, type WebLevel } from './Internet';

/** What New run's form holds. The same as a saved setup; see server/setups.ts. */
export interface RunForm {
  directive: string;
  /** The order they were chosen in is also the order of first posts, if that is chosen. */
  agentIds: string[];
  /** 'new' for a new folder in the home folder, 'other' for the path in `folder`, or a designated folder's id. */
  place: string;
  folder: string;
  ordering: 'random' | 'chosen';
  capabilityView: CapabilityView;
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
  spending: Spending;
  /** The connection and model to go on with, as JSON, or '' for none. */
  fallback: string;
  webLevel: WebLevel;
  webSites: string;
  /** The user's tools by id: true for everyone, or the ids of the agents that get one. */
  tools: Record<string, true | string[]>;
  /** A board's id, '' for none, or 'new'. */
  board: string;
  limits: Record<string, string>;
  /** Agents that stand by, by id. */
  standbyIds: string[];
  profiles: ProfileView;
  reserved: Reserved;
  takeover: TakeoverSetup;
  decisions: DecisionSetup;
}

/** Which parts of profiles agents are shown: their own, their teammates' and standby agents'. */
export interface ProfileView {
  own: { description: boolean; skills: boolean };
  mates: { description: boolean; skills: boolean };
  standby: { description: boolean; skills: boolean; capabilities: boolean };
}
/** What only leadership can do. */
export interface Reserved { activate: boolean; handoff: boolean; rules: boolean }
export interface TakeoverChoice { mode: 'wait' | 'team' | 'agent'; to: string | null; then: string | null }
export interface TakeoverSetup extends TakeoverChoice { awayMinutes: number; agents: Record<string, TakeoverChoice> }
export type UseMode = 'off' | 'record' | 'act';
export const THRESHOLD_USES = ['ask', 'vote', 'routing', 'circles', 'help', 'opinion', 'lead'] as const;
export interface DecisionSetup {
  model: { connectionId: string; model: string } | null;
  maxCalls: number;
  ask: boolean;
  routing: UseMode; circles: UseMode; circlesTell: 'agent' | 'team' | 'jeffrey'; help: UseMode; opinion: UseMode; opinionFor: 'reviewers' | 'jeffrey';
  voter: 'posts' | 'votes' | 'both';
  certainty: Record<string, number>;
}

export const NO_PROFILES: ProfileView = { own: { description: false, skills: false }, mates: { description: false, skills: false }, standby: { description: false, skills: false, capabilities: false } };
export const NOTHING_RESERVED: Reserved = { activate: false, handoff: false, rules: false };
export const NO_TAKEOVER: TakeoverSetup = { mode: 'wait', to: null, then: null, awayMinutes: 5, agents: {} };
export const DEFAULT_CERTAINTY = 0.7;
export const NO_DECISIONS: DecisionSetup = {
  model: null, maxCalls: 200, ask: false, routing: 'off', circles: 'off', circlesTell: 'jeffrey', help: 'off', opinion: 'off', opinionFor: 'jeffrey', voter: 'posts',
  certainty: Object.fromEntries(THRESHOLD_USES.map((use) => [use, DEFAULT_CERTAINTY])),
};

/**
 * The run being prepared. It lasts until a run is started from it, also when
 * the page is closed. Secrets are only ever held in memory: they are gone with
 * the page, and in no setup.
 */
export interface Draft {
  form: RunForm;
  boardName: string;
  /** Parts of the form that are unfolded. */
  open: string[];
  /** The setup the form was filled in from. */
  setup: { id: string; name: string } | null;
  /** What had to be left out of the setup, or is different now. */
  notes: string[];
  secrets: Record<string, string>;
}

const KEY = 'togetherness.draft';
const SITES_KEY = 'togetherness.sites';
/** The form as it was remembered up to 0.17.0, also after its run had started. */
const OLD_KEY = 'togetherness.newRun';

const read = (key: string): any => { try { return JSON.parse(window.localStorage.getItem(key) ?? 'null'); } catch { return null; } };
const write = (key: string, value: unknown) => { try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* The draft then lasts as long as the page. */ } };

/** The list of sites is built up over time, so it outlives the runs it was used for. */
const sites = (): string => read(SITES_KEY) ?? STARTER_SITES.join('\n');

function emptyForm(): RunForm {
  return {
    directive: '', agentIds: [], place: 'new', folder: '', ordering: 'random', capabilityView: 'hidden', reportCards: false, diary: false, sharedSpace: false, runCode: true, commands: true,
    privateMessages: false, leaders: false, descriptions: 'auto', postsAs: 'alerts', spending: 'as_set', fallback: '', webLevel: 'off', webSites: sites(), tools: {}, board: '', limits: {},
    standbyIds: [], profiles: NO_PROFILES, reserved: NOTHING_RESERVED, takeover: NO_TAKEOVER, decisions: NO_DECISIONS,
  };
}

/** Whatever was stored, as a form that can be shown. */
function asForm(stored: any): RunForm {
  const base = emptyForm();
  const form = { ...base, ...(typeof stored === 'object' ? stored : {}) } as RunForm;
  for (const key of Object.keys(base) as Array<keyof RunForm>) if (typeof form[key] !== typeof base[key] || form[key] === null) (form as any)[key] = base[key];
  if (!CAPABILITY_VIEWS.some(([id]) => id === form.capabilityView)) form.capabilityView = 'hidden';
  if (!WEB_LEVELS.some(([level]) => level === form.webLevel)) form.webLevel = 'off';
  if (!SPENDINGS.some(([key]) => key === form.spending)) form.spending = 'as_set';
  if (!Array.isArray(form.agentIds)) form.agentIds = [];
  if (!Array.isArray(form.standbyIds)) form.standbyIds = [];
  // A form from before 0.22.0, or one with a part missing, has that part as it is when nothing is chosen.
  form.profiles = { own: { ...NO_PROFILES.own, ...form.profiles?.own }, mates: { ...NO_PROFILES.mates, ...form.profiles?.mates }, standby: { ...NO_PROFILES.standby, ...form.profiles?.standby } };
  form.reserved = { ...NOTHING_RESERVED, ...form.reserved };
  form.takeover = { ...NO_TAKEOVER, ...form.takeover, agents: { ...form.takeover?.agents } };
  form.decisions = { ...NO_DECISIONS, ...form.decisions, certainty: { ...NO_DECISIONS.certainty, ...form.decisions?.certainty } };
  // The old form kept more than belongs in one.
  return Object.fromEntries(Object.keys(base).map((key) => [key, form[key as keyof RunForm]])) as unknown as RunForm;
}

const fresh = (): Draft => ({ form: emptyForm(), boardName: '', open: [], setup: null, notes: [], secrets: {} });

function first(): Draft {
  const old = read(OLD_KEY);
  if (old && !read(KEY)) {
    if (typeof old.webSites === 'string') write(SITES_KEY, old.webSites);
    return { ...fresh(), form: asForm({ ...old, agentIds: old.selected }) };
  }
  const stored = read(KEY);
  return stored ? { ...fresh(), ...stored, form: asForm(stored.form), secrets: {} } : fresh();
}

let draft = first();
/** The draft before it was last replaced as a whole. */
let before: { draft: Draft; why: string } | null = null;
const listeners = new Set<() => void>();

function save(next: Draft): void {
  draft = next;
  const { secrets: _secrets, ...kept } = draft;
  write(KEY, kept);
  try { window.localStorage.removeItem(OLD_KEY); } catch { /* nothing to remove */ }
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
};

export function useDraft() {
  const current = useSyncExternalStore(subscribe, () => draft);
  const undo = useSyncExternalStore(subscribe, () => before);
  return { draft: current, undo };
}

/** Whether something has been entered that a run was not started with yet. */
export function useDraftBegun(): boolean {
  return useSyncExternalStore(subscribe, begun);
}

function begun(): boolean {
  const empty = emptyForm();
  return Object.values(draft.secrets).some((secret) => secret.trim()) || (Object.keys(empty) as Array<keyof RunForm>).some((key) => JSON.stringify(draft.form[key]) !== JSON.stringify(empty[key]));
}

export function change(part: Partial<Draft>): void {
  // Unfolding a part of the form changes nothing that undoing would lose.
  if (Object.keys(part).some((key) => key !== 'open' && key !== 'notes')) before = null;
  save({ ...draft, ...part });
}

export function changeForm(part: Partial<RunForm>): void {
  if (part.webSites !== undefined) write(SITES_KEY, part.webSites);
  change({ form: { ...draft.form, ...part } });
}

/** Put another form in place of the draft, which can be brought back until something is changed. */
function replace(next: Draft, why: string): void {
  before = begun() ? { draft, why } : null;
  save(next);
}

/** Fill in the form from a setup or a run. Its sites are used, but do not become the list for every run. */
export function fillIn(form: unknown, notes: string[], setup: Draft['setup'] = null): void {
  const next = asForm(form);
  if (!next.webSites) next.webSites = sites();
  replace({ ...fresh(), form: next, notes, setup }, 'What you had entered was replaced.');
}

export const startOver = () => replace(fresh(), 'The form was cleared.');

/** A run was started with it. */
export function finishDraft(): void {
  before = null;
  save(fresh());
}

export function undoReplace(): void {
  if (!before) return;
  const { draft: earlier } = before;
  before = null;
  save(earlier);
}
