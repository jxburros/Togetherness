import crypto from 'node:crypto';
import { BoardError, formatFileRef, parseFileRef } from './board.js';
import { parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { findName } from './names.js';
import { keepDesigns } from './space-tools.js';
import { isHidden, normalizeRelative } from './workspace.js';

/**
 * The team's shared workspace: a place where agents make their own small tools
 * out of neutral blocks. (Not to be confused with workspace.ts, the working
 * folder.) Everything in it is data that is interpreted here; no code written
 * by an agent ever runs.
 *
 * The blocks have no loops and no calls from one action to another, so every
 * call does a bounded amount of work. A call's steps are carried out on a copy
 * that is kept only if all of them succeed.
 *
 * What agents are told matters as much as what they can do: nothing here may
 * suggest a use, so the texts have no examples. See GUIDE.
 */

const MAX_OBJECTS = 20;
const MAX_FIELDS = 12;
const MAX_ENTRIES = 200;
/** Of each kind, on one object. */
const MAX_DEFINED = 12;
/** Watches on files, in the whole workspace. */
const MAX_FILE_WATCHES = 20;
const MAX_STEPS = 20;
const MAX_ACTION_STEPS = 8;
const MAX_NAME_CHARS = 40;
const MAX_TEXT_CHARS = 4000;
const MAX_ABOUT_CHARS = 500;
const MAX_CHOICES = 12;
const MAX_TOTAL = 1_000_000;
const MAX_AFTER_TURNS = 200;
/** How often the workspace may wake one agent in a run. After that its messages wait for the agent's next turn. */
export const MAX_WAKES = 20;
/** Past this, long texts in a list are cut; opening the entry gives all of it. */
const MAX_LIST_CHARS = 12_000;
const CUT_TEXT_CHARS = 200;
const HISTORY = 20;
const EVENTS_SHOWN = 400;
/** Files a watch's message names one by one. */
const FILES_NAMED = 10;

const TYPES = ['text', 'number', 'yes_no', 'choice', 'agent', 'link', 'quantity'] as const;
const TESTS = ['equal', 'not_equal', 'empty', 'not_empty', 'more', 'less', 'contains'] as const;
const VERBS = ['make', 'add', 'change', 'remove', 'move', 'action', 'use', 'watch', 'timer', 'view'] as const;
/** What an action may be made of. */
const ACTION_VERBS = ['add', 'change', 'remove', 'move'] as const;
const FILE_EVENTS = ['made', 'changed', 'removed'] as const;
export const SPACE_WORDS = { types: TYPES, tests: TESTS, verbs: VERBS, actionVerbs: ACTION_VERBS, fileEvents: ['any', ...FILE_EVENTS] as const };

type FieldType = (typeof TYPES)[number];
type Test = (typeof TESTS)[number];
type FileEventKind = (typeof FILE_EVENTS)[number];

/** Something that happened to a file in the working folder. `by` is null when it was done from outside the run. */
export interface FileEvent { path: string; what: FileEventKind; by: string | null }
type Value = string | number | boolean;
type Raw = Record<string, unknown>;

export interface Field { name: string; type: FieldType; choices?: string[]; total?: number }
export interface Condition { field: string; is: Test; value?: string }
export interface Pair { field: string; value: string }
/** A step of an action, kept as it was given. `$` words are filled in when the action is used. */
export interface Template { do: (typeof ACTION_VERBS)[number]; object: string; entry?: string; values?: Pair[]; if?: Condition[]; field?: string; amount?: string; from?: string; to?: string }

export interface Entry {
  id: number;
  by: string;
  at: number;
  changedBy: string;
  changedAt: number;
  /** Goes up with every change. */
  rev: number;
  /** The team's turn count at the last change; timers count from here. */
  turn: number;
  values: Record<string, Value>;
}

export interface Defined { name: string; by: string; used: number }
export interface Action extends Defined { steps: Template[] }
export interface Watch extends Defined { entry?: number; if: Condition[]; when: 'any' | 'all'; wake: string[]; /** Entries that fit when last checked. */ fitting: number[]; allFit: boolean }
export interface Timer extends Defined { if: Condition[]; afterTurns: number; values: Pair[]; wake: string[]; /** Entry id to the revision it fired for, so that it fires once per change. */ fired: Record<string, number> }
export interface View extends Defined { if: Condition[]; sortBy?: string; descending: boolean; countBy?: string }

/**
 * A watch on the working folder instead of on entries. With a `path` it is about that file, that folder or (when
 * empty) every file. With a `field` it is about the files that entries of `object` link to in that field, and can
 * set values on those entries. It only ever changes data in the workspace, and nothing in the workspace changes a
 * file, so one cannot set itself off.
 */
export interface FileWatch extends Defined { path?: string; object?: string; field?: string; on: 'any' | FileEventKind; if: Condition[]; values: Pair[]; wake: string[] }

export interface SpaceObject {
  name: string;
  about: string;
  by: string;
  at: number;
  /** 'sealed' until every agent has an entry, then 'opened' for good. */
  seal: 'none' | 'sealed' | 'opened';
  /** Agents are never told who added which entry. Only for sealed objects, and fixed when one is made. The user still sees it. */
  anonymous?: boolean;
  fields: Field[];
  /** What is left of each quantity field's total outside the entries. */
  pool: Record<string, number>;
  entries: Entry[];
  actions: Action[];
  watches: Watch[];
  timers: Timer[];
  views: View[];
}

interface State { nextEntry: number; objects: SpaceObject[]; files: FileWatch[] }

/** The kinds of block, for the user's overview. */
export type BlockName = 'object' | 'entry' | 'condition' | 'action' | 'watch' | 'view' | 'link' | 'sealed' | 'timer' | 'quantity';
type Verb = 'made' | 'added' | 'changed' | 'removed' | 'moved' | 'defined' | 'used' | 'fired' | 'viewed' | 'opened' | 'held';

export interface SpaceEvent { id: number; at: number; agent: string | null; verb: Verb; blocks: BlockName[]; object: string; entry: number | null; text: string }
interface EventRow { id: number; ts: number; agent_name: string | null; verb: Verb; blocks: string; object: string; entry: number | null; text: string }
type NewEvent = Omit<SpaceEvent, 'id' | 'at'>;

/** What an agent finds when it first opens the workspace. */
export const GUIDE = [
  'Everyone on the team can see and change what is here. Changes are recorded with who made them. Steps are carried out in order, all together or not at all.',
  `make: an object that holds entries. object (its name), about, fields. Making one that exists adds the fields to it. Field types: text, number, yes_no, choice (give choices), agent (a name), link (a file path, a post such as #12 or an entry such as E3), quantity (give total: an amount that can be moved but never made or lost, and starts in the pool).`,
  'make with sealed true: entries can be read only by whoever added them until every agent has added one. Then all of them open at once.',
  'make with anonymous true: sealed in the same way, and agents are never told who added which entry, not even once it is open. Each agent adds one entry. When it opens, the entries get new numbers in a random order and can no longer be changed. Who has added one so far can be seen, and Jeffrey can see who added what.',
  'add: an entry. object, values.',
  'change: values of an entry. entry, values. An empty value clears the field. With object and if instead of entry: the first entry that fits.',
  'remove: an entry; an object; or, with object and name, an action, watch, timer or view.',
  'move: part of a quantity. object, field, amount, from, to. from and to are entries or "pool".',
  'if, with change, remove or move: conditions that must all hold at that moment, or nothing is done. "by" and "changed_by" count as fields.',
  'action: steps (add, change, remove, move) under a name, for anyone to use. object, name, steps. A value that is only $me, $entry, or $ and another word is filled in on use.',
  'use: an action. object, name, entry if it takes one, and values for its $ words.',
  'watch: wakes agents when an entry comes to fit if; with when "all", when every entry fits; without if, at any change. object, name, if, entry to watch only that one, wake (names, or $ and an agent field; you if left out). Nobody is woken by their own change.',
  'watch with file: wakes agents when a file in the working folder is made, changed or removed by a teammate or from outside the run. name, file (a file, a folder, or "." for all of them), on (made, changed, removed or any), wake. It does not keep the run going. With object and, as file, $ and a link field: it is about the files that entries link to there, and if, values and wake work on those entries as in timer.',
  'timer: when an entry that fits if has not changed for after_turns turns, counted over the whole team, sets values, wakes agents, or both. object, name, if, after_turns, values, wake.',
  'view: a selection of entries under a name. object, name, if, sort_by, descending, count_by.',
  'open: an object, a view, or an entry with its history.',
];

/** A call that cannot be carried out. `held` when it was a condition that stopped it. */
class SpaceError extends BoardError {
  constructor(message: string, readonly held?: { object: string; entry: number | null }) { super(message); }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const text = (input: unknown) => (typeof input === 'string' ? input.trim() : typeof input === 'number' || typeof input === 'boolean' ? String(input) : '');
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max)}…` : value);
/** A value that is nothing but a `$` word. */
const word = (value: string) => /^\$([A-Za-z_]\w*)$/.exec(value)?.[1] ?? null;
const entryNumber = (input: string) => { const match = /^e(\d{1,9})$/i.exec(input); return match ? Number(match[1]) : null; };
const get = (entry: Entry, field: string): Value | undefined => (Object.hasOwn(entry.values, field) ? entry.values[field] : undefined);
const show = (value: Value | undefined) => (value === undefined ? 'nothing' : value === true ? 'yes' : value === false ? 'no' : String(value));

function nameOf(input: unknown, what: string): string {
  const name = text(input).replace(/\s+/g, ' ');
  if (!name) throw new SpaceError(`${what} is missing.`);
  if (name.length > MAX_NAME_CHARS) throw new SpaceError(`${what} may be at most ${MAX_NAME_CHARS} characters.`);
  if (!/^[\p{L}\p{N}][^"/$\p{C}]*$/u.test(name) || entryNumber(name) !== null || same(name, 'pool')) throw new SpaceError(`"${name}" cannot be used as a name. Start with a letter or digit, leave out quotation marks, / and $, and do not use "pool" or an entry number.`);
  return name;
}

function items(input: unknown, what: string): Raw[] {
  if (input === undefined || input === null) return [];
  const list = Array.isArray(input) ? input : [input];
  for (const item of list) if (typeof item !== 'object' || item === null || Array.isArray(item)) throw new SpaceError(`${what} must be a list of objects.`);
  return list as Raw[];
}

/** [{field, value}], or the {field: value} many models write instead. */
function pairs(input: unknown): Pair[] {
  const scalar = (value: unknown, field: string): string => {
    if (value !== undefined && value !== null && typeof value === 'object') throw new SpaceError(`The value of "${field}" must be plain text, a number or yes/no.`);
    return text(value);
  };
  if (input && typeof input === 'object' && !Array.isArray(input) && !('field' in input && 'value' in input)) return Object.entries(input).map(([field, value]) => ({ field, value: scalar(value, field) }));
  return items(input, 'values').map((item) => {
    const field = text(item.field ?? item.name);
    if (!field) throw new SpaceError('Each of values needs a field and a value.');
    return { field, value: scalar(item.value, field) };
  });
}

function conditions(input: unknown): Condition[] {
  return items(input, 'if').map((item) => {
    const field = text(item.field);
    if (!field) throw new SpaceError('Each condition in if needs a field.');
    const is = (text(item.is) || 'equal') as Test;
    if (!TESTS.includes(is)) throw new SpaceError(`"${is}" is not a test. Use one of: ${TESTS.join(', ')}.`);
    const value = text(item.value);
    if (is !== 'empty' && is !== 'not_empty' && !value) throw new SpaceError(`The condition on "${field}" needs a value.`);
    return { field, is, ...(value ? { value } : {}) };
  });
}

const names = (input: unknown): string[] => (Array.isArray(input) ? input : input === undefined || input === null ? [] : [input]).map(text).filter(Boolean);

function fieldOf(object: SpaceObject, name: string): Field {
  const field = object.fields.find((candidate) => same(candidate.name, name));
  if (!field) throw new SpaceError(`"${object.name}" has no field "${name}". Its fields: ${object.fields.map((candidate) => candidate.name).join(', ')}.`);
  return field;
}

/** As fieldOf, with the two facts every entry has besides. */
function testable(object: SpaceObject, name: string): Field {
  if (!/^(by|changed_by)$/i.test(name)) return fieldOf(object, name);
  if (object.anonymous) throw new SpaceError(`"${object.name}" is anonymous, so "${name.toLowerCase()}" cannot be used with it.`);
  return { name: name.toLowerCase(), type: 'agent' };
}

function valueOf(entry: Entry, field: Field): Value | undefined {
  if (field.type === 'agent' && field.name === 'by') return entry.by;
  if (field.type === 'agent' && field.name === 'changed_by') return entry.changedBy;
  return get(entry, field.name) ?? (field.type === 'quantity' ? 0 : undefined);
}

// ---- in words, for agents and for the user -----------------------------

const TEST_WORDS: Record<Test, string> = { equal: 'is', not_equal: 'is not', empty: 'is empty', not_empty: 'is not empty', more: 'is more than', less: 'is less than', contains: 'contains' };
const conditionText = (list: Condition[]) => list.map((condition) => `${condition.field} ${TEST_WORDS[condition.is]}${condition.value === undefined ? '' : ` ${condition.value}`}`).join(' and ');
const pairText = (list: Pair[]) => list.map((pair) => `${pair.field}: ${pair.value ? clip(pair.value, 80) : '(empty)'}`).join('; ');
export const fieldText = (field: Field) => `${field.name} (${field.type}${field.choices ? `: ${field.choices.join(' | ')}` : ''}${field.total === undefined ? '' : `, ${field.total} in all`})`;
const valuesText = (object: SpaceObject, entry: Entry, max = 80) => object.fields.filter((field) => get(entry, field.name) !== undefined).map((field) => `${field.name}: ${clip(show(get(entry, field.name)), max)}`).join('; ');

function stepText(step: Template, home: string): string {
  const where = same(step.object, home) ? '' : ` in "${step.object}"`;
  const target = step.entry ?? 'the first entry that fits';
  const only = step.if?.length ? ` if ${conditionText(step.if)}` : '';
  if (step.do === 'add') return `adds an entry${where}${step.values?.length ? ` with ${pairText(step.values)}` : ''}`;
  if (step.do === 'remove') return `removes ${target}${where}${only}`;
  if (step.do === 'move') return `moves ${step.amount} ${step.field}${where} from ${step.from} to ${step.to}${only}`;
  return `sets ${pairText(step.values ?? [])} on ${target}${where}${only}`;
}

export const actionText = (action: Pick<Action, 'steps'>, home: string) => action.steps.map((step) => stepText(step, home)).join(', then ');
export const watchText = (watch: Pick<Watch, 'if' | 'when' | 'wake' | 'entry'>) => `wakes ${watch.wake.join(', ')} ${watch.if.length ? `when ${watch.when === 'all' ? 'every entry' : watch.entry ? `E${watch.entry}` : 'an entry'} fits: ${conditionText(watch.if)}` : `when ${watch.entry ? `E${watch.entry}` : 'anything'} changes`}`;
export const timerText = (timer: Pick<Timer, 'if' | 'afterTurns' | 'values' | 'wake'>) => `after ${plural(timer.afterTurns, 'turn')} without a change${timer.if.length ? ` while ${conditionText(timer.if)}` : ''}: ${does(timer.values, timer.wake)}`;
const FILE_WORDS: Record<FileWatch['on'], string> = { any: 'is made, changed or removed', made: 'is made', changed: 'is changed', removed: 'is removed' };
const does = (values: Pair[], wake: string[]) => [values.length ? `sets ${pairText(values)}` : '', wake.length ? `wakes ${wake.join(', ')}` : ''].filter(Boolean).join(' and ');
export const fileWatchText = (watch: Pick<FileWatch, 'path' | 'field' | 'on' | 'if' | 'values' | 'wake'>) => (watch.field
  ? `${does(watch.values, watch.wake)} when the file in ${watch.field} ${FILE_WORDS[watch.on]}${watch.if.length ? ` while ${conditionText(watch.if)}` : ''}`
  : `${does([], watch.wake)} when ${watch.path ? `${watch.path}, or a file in it,` : 'any file'} ${FILE_WORDS[watch.on]}`);
export const viewText = (view: Pick<View, 'if' | 'sortBy' | 'descending' | 'countBy'>) => [view.if.length ? `entries where ${conditionText(view.if)}` : 'all entries', view.sortBy ? `by ${view.sortBy}${view.descending ? ', highest first' : ''}` : '', view.countBy ? `counted by ${view.countBy}` : ''].filter(Boolean).join(', ');

/** The `$` words an action needs besides $me, in the order they appear. */
function takes(action: Action): string[] {
  const found = new Set<string>();
  for (const step of action.steps) {
    for (const value of [step.entry, step.from, step.to, step.amount, ...(step.values ?? []).map((pair) => pair.value), ...(step.if ?? []).map((condition) => condition.value)]) {
      const name = value === undefined ? null : word(value);
      if (name && name !== 'me') found.add(name);
    }
  }
  return [...found];
}

function eventOf(row: EventRow): SpaceEvent {
  return { id: row.id, at: row.ts, agent: row.agent_name, verb: row.verb, blocks: parseJson<BlockName[]>(row.blocks, []), object: row.object, entry: row.entry, text: row.text };
}

/** Up to 0.20.0 there were no watches on files. */
const load = (db: Db, runId: string): State => ({ files: [], ...parseJson<Partial<State> & Pick<State, 'nextEntry' | 'objects'>>(db.get<{ state: string }>('SELECT state FROM spaces WHERE run_id = ?', runId)?.state, { nextEntry: 1, objects: [] }) });

const fileRule = (watch: FileWatch) => ({ block: 'watch' as BlockName, name: watch.name, by: watch.by, used: watch.used, text: fileWatchText(watch) });

/** Everything in a run's workspace, for the user, who sees sealed entries too. */
export function spaceOf(db: Db, runId: string) {
  const uses = new Map<BlockName, { count: number; agents: Set<string> }>();
  for (const row of db.all<{ blocks: string; agent_name: string | null; n: number }>('SELECT blocks, agent_name, COUNT(*) AS n FROM space_events WHERE run_id = ? GROUP BY blocks, agent_name ORDER BY MIN(id)', runId)) {
    for (const block of parseJson<BlockName[]>(row.blocks, [])) {
      const use = uses.get(block) ?? { count: 0, agents: new Set() };
      use.count += row.n;
      if (row.agent_name) use.agents.add(row.agent_name);
      uses.set(block, use);
    }
  }
  const state = load(db, runId);
  return {
    /** Watches on files that belong to no object. */
    files: state.files.filter((watch) => !watch.object).map(fileRule),
    objects: state.objects.map((object) => ({
      name: object.name, about: object.about, by: object.by, at: object.at, seal: object.seal, anonymous: object.anonymous === true, fields: object.fields, pool: object.pool,
      entries: object.entries.map(({ id, by, at, changedBy, changedAt, rev, values }) => ({ id, by, at, changedBy, changedAt, rev, values })),
      rules: [
        ...object.actions.map((action) => ({ block: 'action' as BlockName, name: action.name, by: action.by, used: action.used, text: actionText(action, object.name) })),
        ...object.watches.map((watch) => ({ block: 'watch' as BlockName, name: watch.name, by: watch.by, used: watch.used, text: watchText(watch) })),
        ...state.files.filter((watch) => watch.object === object.name).map(fileRule),
        ...object.timers.map((timer) => ({ block: 'timer' as BlockName, name: timer.name, by: timer.by, used: timer.used, text: timerText(timer) })),
        ...object.views.map((view) => ({ block: 'view' as BlockName, name: view.name, by: view.by, used: view.used, text: viewText(view) })),
      ],
    })),
    uses: [...uses].map(([block, use]) => ({ block, count: use.count, agents: [...use.agents] })),
    events: db.all<EventRow>('SELECT * FROM (SELECT * FROM space_events WHERE run_id = ? ORDER BY id DESC LIMIT ?) ORDER BY id', runId, EVENTS_SHOWN).map(eventOf),
  };
}

export type SpaceState = ReturnType<typeof spaceOf>;

export interface SpaceHooks {
  /** Something happened that belongs in the activity log. */
  log(agent: string | null, summary: string): void;
  /** Tell an agent something, waking it if `wakes`. */
  tell(agent: string, message: string, wakes: boolean): void;
  /** Agents who can still add an entry to a sealed object. */
  present(): string[];
  postExists(id: number): boolean;
  /** Something now watches files, or no longer does. */
  watchFiles?(on: boolean): void;
}

/** One run's workspace, as its agents use it. */
export class Space {
  private state: State;
  /** Turns taken by the whole team. */
  private turns = 0;
  private wakes = new Map<string, number>();
  /** The last event each agent has been told of or has seen. */
  private told = new Map<string, number>();
  private guided = new Set<string>();

  constructor(private db: Db, private hub: EventHub, private runId: string, private agents: string[], private hooks: SpaceHooks) {
    this.state = load(db, runId);
    const last = this.lastEvent();
    for (const agent of agents) this.told.set(agent, last);
  }

  // ---- what agents call --------------------------------------------------

  /** Carry out one tool call. */
  call(agent: string, args: Raw): Record<string, unknown> {
    const steps = args.steps === undefined ? [] : items(args.steps, 'steps');
    try {
      const results = steps.length ? this.perform(agent, steps) : null;
      const opened = args.open !== undefined || !results ? this.open(agent, text(args.open)) : null;
      return { ok: true, ...(results ? { results } : {}), ...opened, ...(opened && args.open === undefined ? this.guide(agent) : {}) };
    } catch (error) {
      if (!(error instanceof BoardError)) throw error;
      return { ok: false, error: error.message, ...this.guide(agent) };
    }
  }

  /** The guide, for an agent whose conversation does not hold it. */
  private guide(agent: string): Record<string, unknown> {
    if (this.guided.has(agent)) return {};
    this.guided.add(agent);
    return { guide: GUIDE };
  }

  /** The agent's conversation was cut, so it may no longer have the guide. */
  forget(agent: string): void {
    this.guided.delete(agent);
  }

  private perform(agent: string, steps: Raw[]): unknown[] {
    if (steps.length > MAX_STEPS) throw new SpaceError(`At most ${MAX_STEPS} steps in one call.`);
    const draft = structuredClone(this.state);
    const events: NewEvent[] = [];
    const results: unknown[] = [];
    for (const [index, step] of steps.entries()) {
      try {
        results.push(this.step(draft, agent, step, events));
      } catch (error) {
        if (!(error instanceof Error)) throw error;
        if (error instanceof SpaceError && error.held) this.commit(this.state, [{ agent, verb: 'held', blocks: ['condition'], ...error.held, text: `was held back by a condition on "${error.held.object}": ${error.message.replace(/\.$/, '')}` }]);
        if (steps.length > 1) error.message = `Nothing was done, because step ${index + 1} failed: ${error.message}`;
        throw error;
      }
    }
    this.settleSeals(draft, agent, events);
    this.commit(draft, events, agent);
    return results;
  }

  private open(agent: string, target: string): Record<string, unknown> {
    if (!target) {
      this.told.set(agent, this.lastEvent());
      const files = this.state.files.filter((watch) => !watch.object);
      return { objects: this.state.objects.map((object) => this.summary(object)), ...(files.length ? { file_watches: files.map((watch) => `${watch.name}: ${fileWatchText(watch)}`) } : {}) };
    }
    const id = entryNumber(target);
    if (id !== null) {
      const { object, entry } = this.entry(this.state, target);
      this.mustSee(object, entry, agent);
      if (object.anonymous) return { object: object.name, ...this.entryView(object, entry, agent) };
      const history = this.db.all<EventRow>("SELECT * FROM space_events WHERE run_id = ? AND entry = ? AND verb IN ('added', 'changed', 'moved') ORDER BY id DESC LIMIT ?", this.runId, id, HISTORY).reverse();
      return { object: object.name, ...this.entryView(object, entry, agent), history: history.map((row) => `${row.agent_name ?? 'A timer or file watch'} ${row.text}, ${this.ago(row.ts)}`) };
    }
    const object = this.state.objects.find((candidate) => same(candidate.name, target));
    if (object) return { ...this.summary(object), entries: this.listed(object, object.entries, agent) };

    const slash = target.indexOf('/');
    const found = this.state.objects.flatMap((home) => home.views.map((view) => ({ home, view })))
      .filter(({ home, view }) => (slash < 0 ? same(view.name, target) : same(home.name, target.slice(0, slash).trim()) && same(view.name, target.slice(slash + 1).trim())));
    if (found.length !== 1) throw new SpaceError(found.length ? `More than one object has a view called "${target}". Open it as object/view.` : `There is no "${target}" here. ${this.contents(this.state)}`);
    const { home, view } = found[0]!;
    const chosen = home.entries.filter((entry) => this.sees(home, entry, agent) && this.fits(home, entry, view.if, agent));
    if (view.sortBy) {
      const field = testable(home, view.sortBy);
      const order = (a: Value | undefined, b: Value | undefined) => (a === undefined ? (b === undefined ? 0 : 1) : b === undefined ? -1 : (typeof a === 'number' && typeof b === 'number' ? a - b : show(a).localeCompare(show(b))) * (view.descending ? -1 : 1));
      chosen.sort((a, b) => order(valueOf(a, field), valueOf(b, field)));
    }
    const draft = structuredClone(this.state);
    draft.objects.find((candidate) => candidate.name === home.name)!.views.find((candidate) => candidate.name === view.name)!.used += 1;
    this.commit(draft, [{ agent, verb: 'viewed', blocks: ['view'], object: home.name, entry: null, text: `opened the view "${view.name}" of "${home.name}"` }]);
    if (view.countBy) {
      const field = testable(home, view.countBy);
      const counts = new Map<string, number>();
      for (const entry of chosen) counts.set(show(valueOf(entry, field)), (counts.get(show(valueOf(entry, field))) ?? 0) + 1);
      return { object: home.name, view: view.name, shows: viewText(view), total: chosen.length, counts: [...counts].map(([value, count]) => ({ value, count })) };
    }
    return { object: home.name, view: view.name, shows: viewText(view), entries: this.listed(home, chosen, agent) };
  }

  private summary(object: SpaceObject): Record<string, unknown> {
    const defined = <T extends Defined>(list: T[], describe: (item: T) => string) => list.map((item) => `${item.name}: ${describe(item)}`);
    const part = (name: string, list: unknown[]) => (list.length ? { [name]: list } : {});
    return {
      object: object.name, ...(object.about ? { about: object.about } : {}), made_by: object.by,
      fields: object.fields.map(fieldText), entries: object.entries.length,
      ...(object.anonymous ? { anonymous: true } : {}),
      ...(object.seal === 'sealed' ? { sealed: `Until every agent has added an entry. Still to add one: ${this.toAdd(object).join(', ')}.` } : {}),
      ...(Object.keys(object.pool).length ? { pool: { ...object.pool } } : {}),
      ...part('actions', object.actions.map((action) => ({ name: action.name, does: actionText(action, object.name), ...(takes(action).length ? { takes: takes(action) } : {}) }))),
      ...part('watches', [...defined(object.watches, watchText), ...defined(this.state.files.filter((watch) => watch.object === object.name), fileWatchText)]), ...part('timers', defined(object.timers, timerText)), ...part('views', defined(object.views, viewText)),
    };
  }

  private entryView(object: SpaceObject, entry: Entry, agent: string): Record<string, unknown> {
    if (!this.sees(object, entry, agent)) return object.anonymous ? { sealed: true } : { entry: `E${entry.id}`, by: entry.by, sealed: true };
    const values = Object.fromEntries(object.fields.map((field) => [field.name, valueOf(entry, field)]).filter(([, value]) => value !== undefined));
    if (object.anonymous) return { entry: `E${entry.id}`, ...(object.seal === 'sealed' ? { by: entry.by } : {}), values };
    return { entry: `E${entry.id}`, by: entry.by, ...(entry.rev > 1 ? { changed_by: entry.changedBy } : {}), values };
  }

  private listed(object: SpaceObject, entries: Entry[], agent: string): unknown[] {
    const list = entries.map((entry) => this.entryView(object, entry, agent));
    if (JSON.stringify(list).length <= MAX_LIST_CHARS) return list;
    return list.map((entry) => (entry.values ? { ...entry, values: Object.fromEntries(Object.entries(entry.values as Record<string, Value>).map(([name, value]) => [name, typeof value === 'string' ? clip(value, CUT_TEXT_CHARS) : value])) } : entry));
  }

  private ago(at: number): string {
    const minutes = Math.round((Date.now() - at) / 60_000);
    return minutes < 1 ? 'just now' : `${plural(minutes, 'minute')} ago`;
  }

  // ---- finding things ----------------------------------------------------

  private contents(state: State): string {
    return state.objects.length ? `It holds: ${state.objects.map((object) => object.name).join(', ')}.` : 'The workspace is empty.';
  }

  private object(state: State, input: unknown): SpaceObject {
    const name = text(input);
    if (!name) throw new SpaceError('Say which object, by name.');
    const object = state.objects.find((candidate) => same(candidate.name, name));
    if (!object) throw new SpaceError(`There is no object "${name}". ${this.contents(state)}`);
    return object;
  }

  private entry(state: State, input: string): { object: SpaceObject; entry: Entry } {
    const id = entryNumber(input);
    for (const object of state.objects) {
      const entry = object.entries.find((candidate) => candidate.id === id);
      if (entry) return { object, entry };
    }
    throw new SpaceError(`There is no entry ${input || '(none given)'}. Entries are numbered like E3.`);
  }

  private sees(object: SpaceObject, entry: Entry, agent: string | null): boolean {
    return object.seal !== 'sealed' || entry.by === agent;
  }

  private mustSee(object: SpaceObject, entry: Entry, agent: string | null): void {
    if (!this.sees(object, entry, agent)) throw new SpaceError(`E${entry.id} is sealed until every agent has added an entry to "${object.name}". Still to add one: ${this.toAdd(object).join(', ')}.`);
  }

  private agent(input: string, self: string | null): string {
    if (self && input.replace(/^@/, '') === '$me') return self;
    const found = findName(this.agents, input);
    if (!found) throw new SpaceError(`Nobody on this run is called "${input}". Agents: ${this.agents.join(', ')}.`);
    return found;
  }

  /** Undefined for an empty value. */
  private parse(state: State, field: Field, raw: string, self: string | null): Value | undefined {
    if (!raw) return undefined;
    if (field.type === 'text') {
      if (raw.length > MAX_TEXT_CHARS) throw new SpaceError(`"${field.name}" may be at most ${MAX_TEXT_CHARS} characters.`);
      return self && raw === '$me' ? self : raw;
    }
    if (field.type === 'number' || field.type === 'quantity') {
      const number = Number(raw);
      if (!Number.isFinite(number)) throw new SpaceError(`"${field.name}" takes a number, not "${clip(raw, 60)}".`);
      return number;
    }
    if (field.type === 'yes_no') {
      if (/^(yes|true)$/i.test(raw)) return true;
      if (/^(no|false)$/i.test(raw)) return false;
      throw new SpaceError(`"${field.name}" takes yes or no.`);
    }
    if (field.type === 'choice') {
      const choice = field.choices!.find((candidate) => same(candidate, raw));
      if (!choice) throw new SpaceError(`"${field.name}" takes one of: ${field.choices!.join(', ')}.`);
      return choice;
    }
    if (field.type === 'agent') return this.agent(raw, self);
    const post = /^#(\d{1,9})$/.exec(raw);
    if (post) {
      if (!this.hooks.postExists(Number(post[1]))) throw new SpaceError(`There is no post ${raw}.`);
      return raw;
    }
    if (entryNumber(raw) !== null) return `E${this.entry(state, raw).entry.id}`;
    return formatFileRef({ ...parseFileRef(raw), revision: null });
  }

  private fits(object: SpaceObject, entry: Entry, list: Condition[], self: string | null): boolean {
    return list.every((condition) => {
      const field = testable(object, condition.field);
      const value = valueOf(entry, field);
      if (condition.is === 'empty') return value === undefined || value === 0 && field.type === 'quantity';
      if (condition.is === 'not_empty') return value !== undefined && !(value === 0 && field.type === 'quantity');
      const raw = self && condition.value === '$me' ? self : condition.value!;
      if (condition.is === 'contains') return value !== undefined && show(value).toLowerCase().includes(raw.toLowerCase());
      if (condition.is === 'more' || condition.is === 'less') return typeof value === 'number' && (condition.is === 'more' ? value > Number(raw) : value < Number(raw));
      const equal = value !== undefined && same(show(value), field.type === 'yes_no' ? (/^(yes|true)$/i.test(raw) ? 'yes' : 'no') : field.type === 'number' || field.type === 'quantity' ? String(Number(raw)) : field.type === 'agent' ? raw.replace(/^@/, '') : raw);
      return condition.is === 'equal' ? equal : !equal;
    });
  }

  /** Conditions that make sense for the object. With `open`, `$` words are left for later. */
  private check(state: State, object: SpaceObject, list: Condition[], self: string, open = false): Condition[] {
    return list.map((condition) => {
      const field = testable(object, condition.field);
      if ((condition.is === 'more' || condition.is === 'less') && field.type !== 'number' && field.type !== 'quantity') throw new SpaceError(`"${field.name}" is not a number, so it cannot be tested with "${condition.is}".`);
      const fixed = condition.value !== undefined && condition.is !== 'contains' && !(open && word(condition.value));
      const parsed = fixed ? this.parse(state, field, condition.value!, self) : undefined;
      // Part of a name is enough here too, so the whole one is what is compared from now on.
      return { ...condition, field: field.name, ...(field.type === 'agent' && typeof parsed === 'string' && !word(condition.value!) ? { value: parsed } : {}) };
    });
  }

  private setting(state: State, object: SpaceObject, list: Pair[], self: string, open = false): Pair[] {
    return list.map(({ field: name, value }) => {
      const field = fieldOf(object, name);
      if (field.type === 'quantity') throw new SpaceError(`"${field.name}" is a quantity, so it can only be moved.`);
      if (!(open && word(value))) this.parse(state, field, value, self);
      return { field: field.name, value };
    });
  }

  /** The entry a step is about: the one it names, or the first that fits its conditions. */
  private target(state: State, agent: string, step: Raw, tests: Condition[]): { object: SpaceObject; entry: Entry } {
    const named = text(step.entry);
    if (named) {
      const found = this.entry(state, named);
      if (text(step.object) && !same(found.object.name, text(step.object))) throw new SpaceError(`${named} is in "${found.object.name}", not in "${text(step.object)}".`);
      this.mustSee(found.object, found.entry, agent);
      this.mustBeOpenToChange(found.object);
      this.must(state, found.object, found.entry, tests, agent);
      return found;
    }
    if (!tests.length) throw new SpaceError('Say which entry, or give object and if to take the first one that fits.');
    const object = this.object(state, step.object);
    this.mustBeOpenToChange(object);
    const checked = this.check(state, object, tests, agent);
    const entry = object.entries.find((candidate) => this.sees(object, candidate, agent) && this.fits(object, candidate, checked, agent));
    if (!entry) throw new SpaceError(`Nothing in "${object.name}" fits: ${conditionText(tests)}.`, { object: object.name, entry: null });
    return { object, entry };
  }

  private mustBeOpenToChange(object: SpaceObject): void {
    if (object.anonymous && object.seal === 'opened') throw new SpaceError(`"${object.name}" is anonymous and open, so its entries can no longer be changed.`);
  }

  private must(state: State, object: SpaceObject, entry: Entry, tests: Condition[], agent: string): void {
    const failed = this.check(state, object, tests, agent).filter((condition) => !this.fits(object, entry, [condition], agent));
    if (!failed.length) return;
    const now = failed.map((condition) => { const field = testable(object, condition.field); return `${field.name} is ${clip(show(valueOf(entry, field)), 80)}`; });
    throw new SpaceError(`E${entry.id} does not fit "${conditionText(failed)}": ${now.join(', ')}.`, { object: object.name, entry: entry.id });
  }

  // ---- the steps ---------------------------------------------------------

  private touch(entry: Entry, by: string): void {
    entry.changedBy = by;
    entry.changedAt = Date.now();
    entry.rev += 1;
    entry.turn = this.turns;
  }

  private step(state: State, agent: string, step: Raw, events: NewEvent[]): unknown {
    const verb = text(step.do);
    const event = (verb: Verb, blocks: BlockName[], object: string, entry: number | null, words: string) => events.push({ agent, verb, blocks, object, entry, text: words });
    switch (verb) {
      case 'make': return this.make(state, agent, step, event);
      case 'add': {
        const object = this.object(state, step.object);
        if (step.if !== undefined && conditions(step.if).length) throw new SpaceError('add takes no if.');
        this.mustBeOpenToChange(object);
        const own = object.anonymous ? object.entries.find((entry) => entry.by === agent) : undefined;
        if (own) throw new SpaceError(`"${object.name}" is anonymous and takes one entry from each agent. Yours is E${own.id}; you can change it until it opens.`);
        if (object.entries.length >= MAX_ENTRIES) throw new SpaceError(`"${object.name}" is full: an object holds up to ${MAX_ENTRIES} entries.`);
        const values = this.setting(state, object, pairs(step.values), agent);
        const now = Date.now();
        const entry: Entry = { id: state.nextEntry, by: agent, at: now, changedBy: agent, changedAt: now, rev: 1, turn: this.turns, values: {} };
        state.nextEntry += 1;
        for (const { field, value } of values) this.set(state, object, entry, field, value, agent);
        object.entries.push(entry);
        const linked = object.fields.some((field) => field.type === 'link' && get(entry, field.name) !== undefined);
        event('added', ['entry', ...(linked ? ['link' as const] : []), ...(object.seal === 'sealed' ? ['sealed' as const] : [])], object.name, entry.id, `added E${entry.id} to "${object.name}"${valuesText(object, entry) ? ` with ${valuesText(object, entry)}` : ''}`);
        return { added: `E${entry.id}` };
      }
      case 'change': {
        const tests = conditions(step.if);
        const { object, entry } = this.target(state, agent, step, tests);
        const values = this.setting(state, object, pairs(step.values), agent);
        if (!values.length) throw new SpaceError('change needs values.');
        const changes: string[] = [];
        let linked = false;
        for (const { field, value } of values) {
          const before = get(entry, field);
          this.set(state, object, entry, field, value, agent);
          const after = get(entry, field);
          if (before === after) continue;
          linked ||= fieldOf(object, field).type === 'link';
          changes.push(`${field} from ${clip(show(before), 80)} to ${clip(show(after), 80)}`);
        }
        if (changes.length) {
          this.touch(entry, agent);
          event('changed', ['entry', ...(tests.length ? ['condition' as const] : []), ...(linked ? ['link' as const] : [])], object.name, entry.id, `changed E${entry.id} in "${object.name}": ${changes.join('; ')}`);
        }
        return { changed: `E${entry.id}`, ...(changes.length ? {} : { unchanged: true }) };
      }
      case 'remove': return this.remove(state, agent, step, event);
      case 'move': {
        const object = this.object(state, step.object);
        const field = fieldOf(object, text(step.field));
        if (field.type !== 'quantity') throw new SpaceError(`"${field.name}" is not a quantity.`);
        const amount = Number(text(step.amount));
        if (!Number.isInteger(amount) || amount < 1) throw new SpaceError('amount must be a whole number of 1 or more.');
        const side = (input: unknown, which: string) => {
          const name = text(input);
          if (!name) throw new SpaceError(`move needs ${which}: an entry or "pool".`);
          if (same(name, 'pool')) return null;
          const found = this.entry(state, name);
          if (found.object !== object) throw new SpaceError(`${name} is not in "${object.name}".`);
          return found.entry;
        };
        const [from, to] = [side(step.from, 'from'), side(step.to, 'to')];
        if (from === to) throw new SpaceError('from and to are the same.');
        const tests = conditions(step.if);
        // The side that gives, or the one that gets when it comes out of the pool.
        this.must(state, object, (from ?? to)!, tests, agent);
        const has = from ? Number(get(from, field.name) ?? 0) : object.pool[field.name]!;
        if (has < amount) throw new SpaceError(`${from ? `E${from.id}` : 'The pool'} has ${has} ${field.name}, which is less than ${amount}.`);
        for (const [entry, by] of [[from, -amount], [to, amount]] as const) {
          if (entry) {
            entry.values[field.name] = Number(get(entry, field.name) ?? 0) + by;
            this.touch(entry, agent);
          } else object.pool[field.name]! += by;
        }
        const words = `moved ${amount} ${field.name} from ${from ? `E${from.id}` : 'the pool'} to ${to ? `E${to.id}` : 'the pool'} in "${object.name}"`;
        event('moved', ['quantity', ...(tests.length ? ['condition' as const] : [])], object.name, (from ?? to)!.id, words);
        return { moved: amount, from: from ? `E${from.id}` : 'pool', to: to ? `E${to.id}` : 'pool' };
      }
      case 'use': return this.use(state, agent, step, events);
      case 'action': case 'watch': case 'timer': case 'view': return this.define(state, agent, verb, step, event);
      default: throw new SpaceError(`"${verb}" is not something you can do here. Use one of: ${VERBS.join(', ')}.`);
    }
  }

  private set(state: State, object: SpaceObject, entry: Entry, name: string, raw: string, self: string | null): void {
    const value = this.parse(state, fieldOf(object, name), raw, self);
    if (value === undefined) delete entry.values[name];
    else entry.values[name] = value;
  }

  private make(state: State, agent: string, step: Raw, event: (verb: Verb, blocks: BlockName[], object: string, entry: number | null, words: string) => void): unknown {
    const name = nameOf(step.object ?? step.name, 'The name of the object');
    const about = text(step.about);
    if (about.length > MAX_ABOUT_CHARS) throw new SpaceError(`about may be at most ${MAX_ABOUT_CHARS} characters.`);
    const existing = state.objects.find((candidate) => same(candidate.name, name));
    const anonymous = existing ? existing.anonymous === true : step.anonymous === true;
    const sealed = existing ? existing.seal === 'sealed' : step.sealed === true || anonymous;
    const fields = items(step.fields, 'fields').map((item): Field => {
      const field: Field = { name: nameOf(item.name, 'The name of a field'), type: (text(item.type) || 'text') as FieldType };
      if (!TYPES.includes(field.type)) throw new SpaceError(`"${field.type}" is not a field type. Use one of: ${TYPES.join(', ')}.`);
      if (/^(by|changed_by)$/i.test(field.name)) throw new SpaceError(`Every entry already has "${field.name.toLowerCase()}".`);
      if (field.type === 'choice') {
        const choices = names(item.choices);
        if (choices.length < 2 || choices.length > MAX_CHOICES || new Set(choices.map((choice) => choice.toLowerCase())).size !== choices.length || choices.some((choice) => choice.length > MAX_NAME_CHARS)) throw new SpaceError(`"${field.name}" needs 2 to ${MAX_CHOICES} different choices of up to ${MAX_NAME_CHARS} characters.`);
        field.choices = choices;
      }
      if (field.type === 'quantity') {
        const total = Number(text(item.total) || NaN);
        if (!Number.isInteger(total) || total < 1 || total > MAX_TOTAL) throw new SpaceError(`"${field.name}" needs a total, a whole number from 1 to ${MAX_TOTAL}.`);
        if (sealed) throw new SpaceError('A sealed object cannot have a quantity.');
        field.total = total;
      }
      return field;
    });
    const all = [...(existing?.fields ?? []), ...fields];
    if (!all.length) throw new SpaceError('An object needs at least one field.');
    if (all.length > MAX_FIELDS) throw new SpaceError(`An object may have at most ${MAX_FIELDS} fields.`);
    const twice = all.find((field, index) => all.findIndex((other) => same(other.name, field.name)) !== index);
    if (twice) throw new SpaceError(existing ? `"${existing.name}" already has a field "${twice.name}".` : `The field "${twice.name}" is there twice.`);
    if (existing && !fields.length && !about) throw new SpaceError(`There already is an object "${existing.name}".`);
    if (existing && step.sealed === true && existing.seal === 'none') throw new SpaceError(`"${existing.name}" was not made sealed, and that cannot be changed.`);
    if (existing && step.anonymous === true && !existing.anonymous) throw new SpaceError(`"${existing.name}" was not made anonymous, and that cannot be changed.`);
    if (!existing && state.objects.length >= MAX_OBJECTS) throw new SpaceError(`The workspace is full: it holds up to ${MAX_OBJECTS} objects.`);
    const object: SpaceObject = existing ?? { name, about: '', by: agent, at: Date.now(), seal: sealed ? 'sealed' : 'none', ...(anonymous ? { anonymous } : {}), fields: [], pool: {}, entries: [], actions: [], watches: [], timers: [], views: [] };
    if (!existing) state.objects.push(object);
    if (about) object.about = about;
    object.fields = all;
    for (const field of fields) if (field.type === 'quantity') object.pool[field.name] = field.total!;
    const blocks: BlockName[] = ['object', ...(!existing && sealed ? ['sealed' as const] : []), ...(fields.some((field) => field.type === 'quantity') ? ['quantity' as const] : [])];
    const what = fields.map(fieldText).join(', ');
    event('made', blocks, object.name, null, existing ? `changed what "${object.name}" is${what ? `, adding ${what}` : ''}` : `made ${anonymous ? 'the anonymous, sealed object ' : sealed ? 'the sealed object ' : ''}"${object.name}" with ${what}`);
    return { made: object.name };
  }

  private remove(state: State, agent: string, step: Raw, event: (verb: Verb, blocks: BlockName[], object: string, entry: number | null, words: string) => void): unknown {
    const tests = conditions(step.if);
    if (!text(step.object) && text(step.name) && !text(step.entry)) {
      const watch = state.files.find((candidate) => !candidate.object && same(candidate.name, text(step.name)));
      if (!watch) throw new SpaceError(`There is no watch on files called "${text(step.name)}". For anything else, say which object it belongs to.`);
      state.files = state.files.filter((candidate) => candidate !== watch);
      event('removed', ['watch'], '', null, `removed the watch "${watch.name}" on files`);
      return { removed: watch.name };
    }
    if (text(step.entry) || tests.length) {
      const { object, entry } = this.target(state, agent, step, tests);
      object.entries = object.entries.filter((candidate) => candidate !== entry);
      // Nothing of a quantity is ever lost.
      for (const field of object.fields) if (field.type === 'quantity') object.pool[field.name]! += Number(get(entry, field.name) ?? 0);
      event('removed', ['entry', ...(tests.length ? ['condition' as const] : [])], object.name, entry.id, `removed E${entry.id} from "${object.name}"${valuesText(object, entry) ? ` (${valuesText(object, entry)})` : ''}`);
      return { removed: `E${entry.id}` };
    }
    const object = this.object(state, step.object);
    const name = text(step.name);
    if (!name) {
      state.objects = state.objects.filter((candidate) => candidate !== object);
      state.files = state.files.filter((watch) => watch.object !== object.name);
      event('removed', ['object'], object.name, null, `removed "${object.name}" and its ${plural(object.entries.length, 'entry', 'entries')}`);
      return { removed: object.name };
    }
    for (const [block, list] of [['action', object.actions], ['watch', object.watches], ['timer', object.timers], ['view', object.views]] as Array<[BlockName, Defined[]]>) {
      const at = list.findIndex((item) => same(item.name, name));
      if (at < 0) continue;
      list.splice(at, 1);
      event('removed', [block], object.name, null, `removed the ${block} "${name}" from "${object.name}"`);
      return { removed: name };
    }
    const watch = state.files.find((candidate) => candidate.object === object.name && same(candidate.name, name));
    if (watch) {
      state.files = state.files.filter((candidate) => candidate !== watch);
      event('removed', ['watch'], object.name, null, `removed the watch "${watch.name}" from "${object.name}"`);
      return { removed: name };
    }
    throw new SpaceError(`"${object.name}" has nothing called "${name}".`);
  }

  private define(state: State, agent: string, kind: 'action' | 'watch' | 'timer' | 'view', step: Raw, event: (verb: Verb, blocks: BlockName[], object: string, entry: number | null, words: string) => void): unknown {
    if (text(step.file) && kind !== 'watch') throw new SpaceError(`file is only for a watch, not for a ${kind}.`);
    if (kind === 'watch' && text(step.file) && !text(step.file).startsWith('$')) return this.watchFile(state, agent, step, event);
    const object = this.object(state, step.object);
    const name = nameOf(step.name, `The name of the ${kind}`);
    if ([...object.actions, ...object.watches, ...object.timers, ...object.views, ...state.files.filter((watch) => watch.object === object.name)].some((item) => same(item.name, name))) throw new SpaceError(`"${object.name}" already has something called "${name}". Remove it first to replace it.`);
    const base = { name, by: agent, used: 0 };
    const room = (list: unknown[]) => { if (list.length >= MAX_DEFINED) throw new SpaceError(`An object may have at most ${MAX_DEFINED} of these.`); };
    /** Fixed now, since a watch or timer acts when its maker is not there. */
    const mine = (value: string) => (value === '$me' ? agent : value);
    const tests = () => this.check(state, object, conditions(step.if), agent).map((condition) => (condition.value === undefined || kind === 'view' ? condition : { ...condition, value: mine(condition.value) }));
    const wake = () => names(step.wake).map((who) => {
      if (!who.startsWith('$') || who === '$me') return this.agent(who, agent);
      const field = testable(object, who.slice(1));
      if (field.type !== 'agent') throw new SpaceError(`"${field.name}" is not an agent field, so it cannot say who to wake.`);
      return `$${field.name}`;
    });
    let words: string;
    let note: Record<string, unknown> = {};
    if (kind === 'action') {
      room(object.actions);
      const steps = items(step.steps, 'steps');
      if (!steps.length || steps.length > MAX_ACTION_STEPS) throw new SpaceError(`An action needs 1 to ${MAX_ACTION_STEPS} steps.`);
      const action: Action = { ...base, steps: steps.map((item) => this.template(state, object, agent, item)) };
      object.actions.push(action);
      words = actionText(action, object.name);
      if (takes(action).length) note = { takes: takes(action) };
    } else if (kind === 'watch' && text(step.file)) {
      if (state.files.length >= MAX_FILE_WATCHES) throw new SpaceError(`There may be at most ${MAX_FILE_WATCHES} watches on files.`);
      if (text(step.entry) || step.when === 'all') throw new SpaceError('A watch on files takes no entry and no when.');
      const field = fieldOf(object, text(step.file).slice(1));
      if (field.type !== 'link') throw new SpaceError(`"${field.name}" is not a link field, so it cannot say which file to watch.`);
      const watch: FileWatch = { ...base, object: object.name, field: field.name, on: this.fileEvent(step.on), if: tests(), values: this.setting(state, object, pairs(step.values), agent).map((pair) => ({ ...pair, value: mine(pair.value) })), wake: wake() };
      if (!watch.values.length && !watch.wake.length) watch.wake = [agent];
      state.files.push(watch);
      words = fileWatchText(watch);
    } else if (kind === 'watch') {
      room(object.watches);
      const only = text(step.entry);
      const found = only ? this.entry(state, only) : null;
      if (found && found.object !== object) throw new SpaceError(`${only} is not in "${object.name}".`);
      const when = step.when === 'all' ? 'all' : 'any';
      const watch: Watch = { ...base, ...(found ? { entry: found.entry.id } : {}), if: tests(), when, wake: wake(), fitting: [], allFit: false };
      if (!watch.wake.length) watch.wake = [agent];
      if (when === 'all' && (!watch.if.length || found || watch.wake.some((who) => who.startsWith('$')))) throw new SpaceError('A watch on all entries needs if, and takes no entry and no $ field in wake.');
      // What fits already is not news.
      if (object.seal !== 'sealed') this.refit(object, watch);
      object.watches.push(watch);
      words = watchText(watch);
      if (watch.if.length && (when === 'all' ? watch.allFit : watch.fitting.length)) note = { note: 'This is already so. It wakes agents the next time it comes about.' };
    } else if (kind === 'timer') {
      room(object.timers);
      const afterTurns = Number(text(step.after_turns) || NaN);
      if (!Number.isInteger(afterTurns) || afterTurns < 1 || afterTurns > MAX_AFTER_TURNS) throw new SpaceError(`after_turns must be a whole number from 1 to ${MAX_AFTER_TURNS}.`);
      const timer: Timer = { ...base, if: tests(), afterTurns, values: this.setting(state, object, pairs(step.values), agent).map((pair) => ({ ...pair, value: mine(pair.value) })), wake: wake(), fired: {} };
      if (!timer.values.length && !timer.wake.length) throw new SpaceError('A timer needs values, wake or both.');
      object.timers.push(timer);
      words = timerText(timer);
    } else {
      room(object.views);
      const view: View = { ...base, if: tests(), descending: step.descending === true, ...(text(step.sort_by) ? { sortBy: testable(object, text(step.sort_by)).name } : {}), ...(text(step.count_by) ? { countBy: testable(object, text(step.count_by)).name } : {}) };
      object.views.push(view);
      words = viewText(view);
    }
    event('defined', [kind], object.name, null, `defined the ${kind} "${name}" on "${object.name}": ${words}`);
    return { defined: name, ...note };
  }

  private fileEvent(input: unknown): FileWatch['on'] {
    const on = text(input) || 'any';
    if (on !== 'any' && !(FILE_EVENTS as readonly string[]).includes(on)) throw new SpaceError(`on takes one of: any, ${FILE_EVENTS.join(', ')}.`);
    return on as FileWatch['on'];
  }

  /** A watch on a file or folder by its path, which belongs to no object. */
  private watchFile(state: State, agent: string, step: Raw, event: (verb: Verb, blocks: BlockName[], object: string, entry: number | null, words: string) => void): unknown {
    const name = nameOf(step.name, 'The name of the watch');
    if (text(step.object) || text(step.entry) || conditions(step.if).length || pairs(step.values).length || step.when === 'all') throw new SpaceError('A watch on a path takes only name, file, on and wake. To use object, if and values, give as file $ and the name of a link field.');
    if (state.files.some((watch) => !watch.object && same(watch.name, name))) throw new SpaceError(`There already is a watch on files called "${name}". Remove it first to replace it.`);
    if (state.files.length >= MAX_FILE_WATCHES) throw new SpaceError(`There may be at most ${MAX_FILE_WATCHES} watches on files.`);
    let path = '';
    if (!/^\.?[\\/]?$/.test(text(step.file))) {
      try {
        const segments = normalizeRelative(text(step.file));
        if (isHidden(segments)) throw new SpaceError('That path is not available to agents.');
        path = segments.join('/');
      } catch (error) { throw error instanceof SpaceError ? error : new SpaceError((error as Error).message); }
    }
    const wake = names(step.wake).map((who) => {
      if (who.startsWith('$') && who !== '$me') throw new SpaceError('A watch on a path has no fields to take names from. Name the agents to wake.');
      return this.agent(who, agent);
    });
    const watch: FileWatch = { name, by: agent, used: 0, path, on: this.fileEvent(step.on), if: [], values: [], wake: wake.length ? wake : [agent] };
    state.files.push(watch);
    event('defined', ['watch'], '', null, `defined the watch "${name}" on files: ${fileWatchText(watch)}`);
    return { defined: name };
  }

  /** Check a step of an action as far as it can be before anyone uses it. */
  private template(state: State, home: SpaceObject, agent: string, step: Raw): Template {
    const verb = text(step.do) as Template['do'];
    if (!ACTION_VERBS.includes(verb)) throw new SpaceError(`An action can be made of: ${ACTION_VERBS.join(', ')}.`);
    const object = text(step.object) ? this.object(state, step.object) : home;
    const tests = this.check(state, object, conditions(step.if), agent, true);
    const result: Template = { do: verb, object: object.name, ...(tests.length ? { if: tests } : {}) };
    if (verb === 'move') {
      const field = fieldOf(object, text(step.field));
      if (field.type !== 'quantity') throw new SpaceError(`"${field.name}" is not a quantity.`);
      const part = (key: 'amount' | 'from' | 'to') => { const value = text(step[key]); if (!value) throw new SpaceError(`move needs ${key}.`); return value; };
      return { ...result, field: field.name, amount: part('amount'), from: part('from'), to: part('to') };
    }
    if (verb === 'add' && tests.length) throw new SpaceError('add takes no if.');
    if (verb !== 'remove') {
      result.values = this.setting(state, object, pairs(step.values), agent, true);
      if (verb === 'change' && !result.values.length) throw new SpaceError('change needs values.');
    }
    if (verb !== 'add') {
      if (text(step.entry)) result.entry = text(step.entry);
      else if (!tests.length) result.entry = '$entry';
    }
    return result;
  }

  private use(state: State, agent: string, step: Raw, events: NewEvent[]): unknown {
    const object = this.object(state, step.object);
    const action = object.actions.find((candidate) => same(candidate.name, text(step.name)));
    if (!action) throw new SpaceError(`"${object.name}" has no action "${text(step.name)}".${object.actions.length ? ` Its actions: ${object.actions.map((candidate) => candidate.name).join(', ')}.` : ''}`);
    const wanted = takes(action);
    const given = new Map(pairs(step.values).map(({ field, value }) => [field.replace(/^\$/, '').toLowerCase(), value]));
    if (text(step.entry)) given.set('entry', text(step.entry));
    const missing = wanted.filter((name) => !given.has(name.toLowerCase()));
    if (missing.length) throw new SpaceError(`"${action.name}" also needs: ${missing.join(', ')}.`);
    const extra = [...given.keys()].filter((name) => !wanted.some((other) => same(other, name)));
    if (extra.length) throw new SpaceError(`"${action.name}" does not take: ${extra.join(', ')}.`);
    const fill = (value: string) => { const name = word(value); return name && name !== 'me' ? given.get(name.toLowerCase())! : value; };
    action.used += 1;
    events.push({ agent, verb: 'used', blocks: ['action'], object: object.name, entry: null, text: `used the action "${action.name}" of "${object.name}"` });
    const results = action.steps.map((template) => this.step(state, agent, {
      ...template,
      ...(template.entry ? { entry: fill(template.entry) } : {}),
      ...(template.from ? { from: fill(template.from), to: fill(template.to!), amount: fill(template.amount!) } : {}),
      ...(template.values ? { values: template.values.map((pair) => ({ field: pair.field, value: fill(pair.value) })) } : {}),
      ...(template.if ? { if: template.if.map((condition) => (condition.value === undefined ? condition : { ...condition, value: fill(condition.value) })) } : {}),
    }, events));
    return { used: action.name, results };
  }

  // ---- what happens by itself --------------------------------------------

  private toAdd(object: SpaceObject): string[] {
    return this.hooks.present().filter((name) => !object.entries.some((entry) => entry.by === name));
  }

  /** Open every sealed object that everyone has added to, or (`anyway`) that nobody else is going to. */
  private settleSeals(state: State, actor: string | null, events: NewEvent[], anyway = false): void {
    for (const object of state.objects) {
      if (object.seal !== 'sealed' || !object.entries.length || (!anyway && this.toAdd(object).length)) continue;
      object.seal = 'opened';
      if (object.anonymous) this.shuffle(state, object);
      events.push({ agent: actor, verb: 'opened', blocks: ['sealed'], object: object.name, entry: null, text: `opened "${object.name}": ${anyway ? 'nobody else was going to add an entry' : 'everyone had added an entry'}${object.anonymous ? ', and its entries got new numbers' : ''}` });
    }
  }

  /**
   * The order and the numbers of the entries would tell who added which, since
   * agents hear of it when somebody adds one. So they get new numbers in a
   * random order. What watched or timed one entry by its number ends with it.
   */
  private shuffle(state: State, object: SpaceObject): void {
    const mixed = [...object.entries];
    for (let at = mixed.length - 1; at > 0; at -= 1) {
      const other = crypto.randomInt(at + 1);
      [mixed[at], mixed[other]] = [mixed[other]!, mixed[at]!];
    }
    object.entries = mixed.map((entry) => ({ ...entry, id: state.nextEntry++ }));
    object.watches = object.watches.filter((watch) => watch.entry === undefined);
    for (const timer of object.timers) timer.fired = {};
  }

  private refit(object: SpaceObject, watch: Watch): void {
    const fitting = object.entries.filter((entry) => (watch.entry === undefined || watch.entry === entry.id) && this.fits(object, entry, watch.if, null));
    watch.fitting = fitting.map((entry) => entry.id);
    watch.allFit = object.entries.length > 0 && fitting.length === object.entries.length;
  }

  /** Keep a new state, record what happened, and tell whoever asked to be told. */
  private commit(state: State, events: NewEvent[], actor: string | null = null, messages: Array<{ to: string; message: string }> = [], cause = 'a timer'): string[] {
    for (const object of state.objects) {
      const before = this.state.objects.find((candidate) => candidate.name === object.name && candidate.at === object.at);
      if (before?.seal === 'sealed' && object.seal === 'opened') {
        for (const name of new Set(object.entries.map((entry) => entry.by))) if (name !== actor) messages.push({ to: name, message: `"${object.name}" is open: its entries can now be read.` });
      }
      if (object.seal === 'sealed' || before === object) continue;
      for (const watch of object.watches) {
        const old = before?.watches.find((candidate) => candidate.name === watch.name);
        const had = { fitting: watch.fitting, allFit: watch.allFit };
        this.refit(object, watch);
        // One defined just now has already taken in what the same call did before it.
        let news: Array<{ entry: Entry | null; what: string }>;
        if (watch.when === 'all') news = watch.allFit && !had.allFit ? [{ entry: null, what: 'every entry now fits' }] : [];
        else if (watch.if.length) news = object.entries.filter((entry) => watch.fitting.includes(entry.id) && !had.fitting.includes(entry.id)).map((entry) => ({ entry, what: `E${entry.id} now fits (${valuesText(object, entry)})` }));
        // Everyone has just been told that it opened.
        else if (!old || (object.anonymous && before?.seal === 'sealed')) news = [];
        else {
          const watched = (entry: Entry) => watch.entry === undefined || watch.entry === entry.id;
          const changed = object.entries.filter((entry) => watched(entry) && before!.entries.find((candidate) => candidate.id === entry.id)?.rev !== entry.rev);
          const gone = before!.entries.filter((entry) => watched(entry) && !object.entries.some((candidate) => candidate.id === entry.id));
          news = [...changed.map((entry) => ({ entry, what: `E${entry.id} is now ${valuesText(object, entry) || 'empty'}` })), ...gone.map((entry) => ({ entry, what: `E${entry.id} was removed` }))];
        }
        for (const { entry, what } of news) {
          const to = this.recipients(watch.wake, entry, actor);
          if (!to.length) continue;
          watch.used += 1;
          events.push({ agent: null, verb: 'fired', blocks: ['watch'], object: object.name, entry: entry?.id ?? null, text: `the watch "${watch.name}" on "${object.name}" told ${to.join(', ')}: ${what}` });
          for (const name of to) messages.push({ to: name, message: `"${watch.name}" on "${object.name}": ${what}${object.anonymous ? '' : actor ? `, by ${actor}` : `, by ${cause}`}.` });
        }
      }
    }
    this.db.tx(() => {
      const now = Date.now();
      this.db.run('INSERT INTO spaces (run_id, state) VALUES (?, ?) ON CONFLICT(run_id) DO UPDATE SET state = excluded.state', this.runId, JSON.stringify(state));
      for (const event of events) this.db.run('INSERT INTO space_events (run_id, ts, agent_name, verb, blocks, object, entry, text) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', this.runId, now, event.agent, event.verb, JSON.stringify(event.blocks), event.object, event.entry, event.text);
    });
    keepDesigns(this.db, this.hub, this.runId, this.agents, this.state, state);
    if (state.files.length !== this.state.files.length) this.hooks.watchFiles?.(state.files.length > 0);
    this.state = state;
    for (const event of events) this.hooks.log(event.agent, event.text);
    this.hub.emit(`run:${this.runId}`);
    return this.send(messages);
  }

  private recipients(wake: string[], entry: Entry | null, actor: string | null): string[] {
    const found = wake.map((who) => {
      if (!who.startsWith('$')) return who;
      const name = who.slice(1);
      const value = !entry ? undefined : name === 'by' ? entry.by : name === 'changed_by' ? entry.changedBy : get(entry, name);
      return typeof value === 'string' ? value : null;
    });
    return [...new Set(found)].filter((name): name is string => name !== null && name !== actor);
  }

  /** Returns who was woken. */
  private send(messages: Array<{ to: string; message: string }>): string[] {
    const woken = new Set<string>();
    // However much one change sets off for an agent, it is woken once.
    for (const name of new Set(messages.map((entry) => entry.to))) {
      const count = (this.wakes.get(name) ?? 0) + 1;
      this.wakes.set(name, count);
      const wakes = count <= MAX_WAKES;
      if (wakes) woken.add(name);
      if (count === MAX_WAKES + 1) this.hooks.log(null, `the workspace has woken ${name} ${MAX_WAKES} times, so from now on its messages wait for ${name}'s next turn`);
      for (const { to, message } of messages) if (to === name) this.hooks.tell(name, message, wakes);
    }
    return [...woken];
  }

  /** Timers and the entries they are running for, soonest first. */
  private running(): Array<{ object: string; timer: string; entry: number; left: number }> {
    return this.state.objects.filter((object) => object.seal !== 'sealed').flatMap((object) => object.timers.flatMap((timer) => object.entries
      .filter((entry) => timer.fired[entry.id] !== entry.rev && this.fits(object, entry, timer.if, null))
      .map((entry) => ({ object: object.name, timer: timer.name, entry: entry.id, left: entry.turn + timer.afterTurns - this.turns }))))
      .sort((a, b) => a.left - b.left || a.entry - b.entry);
  }

  private fire(due: { object: string; timer: string; entry: number }): string[] {
    const state = structuredClone(this.state);
    const object = state.objects.find((candidate) => candidate.name === due.object);
    const timer = object?.timers.find((candidate) => candidate.name === due.timer);
    const entry = object?.entries.find((candidate) => candidate.id === due.entry);
    // An earlier timer may have changed the entry.
    if (!object || !timer || !entry || timer.fired[entry.id] === entry.rev || !this.fits(object, entry, timer.if, null)) return [];
    const changes = this.assign(state, object, entry, timer.values);
    const to = this.recipients(timer.wake, entry, null);
    if (changes.length) this.touch(entry, `timer ${timer.name}`);
    timer.fired[entry.id] = entry.rev;
    timer.used += 1;
    const events: NewEvent[] = [{ agent: null, verb: 'fired', blocks: ['timer'], object: object.name, entry: entry.id, text: `the timer "${timer.name}" on "${object.name}" ran out for E${entry.id}${changes.length ? `: ${changes.join('; ')}` : ''}${to.length ? `; told ${to.join(', ')}` : ''}` }];
    if (changes.length) events.push({ agent: null, verb: 'changed', blocks: ['entry'], object: object.name, entry: entry.id, text: `changed E${entry.id} in "${object.name}": ${changes.join('; ')}` });
    const woken = this.commit(state, events);
    return [...woken, ...this.send(to.map((name) => ({ to: name, message: `The timer "${timer.name}" on "${object.name}" ran out for E${entry.id} (${valuesText(object, entry)}).` })))];
  }

  get watchesFiles(): boolean { return this.state.files.length > 0; }

  /** Files in the working folder were made, changed or removed, all of them by the same agent or all from outside the run. */
  filesChanged(changes: FileEvent[]): void {
    if (!changes.length || !this.state.files.length) return;
    const by = changes[0]!.by;
    const state = structuredClone(this.state);
    const events: NewEvent[] = [];
    const messages: Array<{ to: string; message: string }> = [];
    const from = by ? `by ${by}` : 'from outside the run';
    const list = (found: FileEvent[]) => `${found.slice(0, FILES_NAMED).map((change) => `${change.path} was ${change.what}`).join(', ')}${found.length > FILES_NAMED ? ` and ${found.length - FILES_NAMED} more` : ''}`;
    for (const watch of state.files) {
      const wanted = changes.filter((change) => watch.on === 'any' || watch.on === change.what);
      if (!watch.field) {
        const path = watch.path!.toLowerCase();
        const found = wanted.filter((change) => !path || change.path.toLowerCase() === path || change.path.toLowerCase().startsWith(`${path}/`));
        const to = this.recipients(watch.wake, null, by);
        if (!found.length || !to.length) continue;
        watch.used += 1;
        events.push({ agent: null, verb: 'fired', blocks: ['watch'], object: '', entry: null, text: `the watch "${watch.name}" on files told ${to.join(', ')}: ${list(found)} ${from}` });
        for (const name of to) messages.push({ to: name, message: `"${watch.name}": ${list(found)}, ${from}.` });
        continue;
      }
      const object = state.objects.find((candidate) => candidate.name === watch.object);
      if (!object || object.seal === 'sealed') continue;
      for (const entry of object.entries) {
        const link = get(entry, watch.field);
        if (typeof link !== 'string' || /^(#|E)\d+$/.test(link)) continue;
        const target = parseFileRef(link).path.toLowerCase();
        const change = wanted.find((candidate) => candidate.path.toLowerCase() === target);
        if (!change || !this.fits(object, entry, watch.if, null)) continue;
        const set = this.assign(state, object, entry, watch.values);
        const to = this.recipients(watch.wake, entry, by);
        if (!set.length && !to.length) continue;
        if (set.length) this.touch(entry, `watch ${watch.name}`);
        watch.used += 1;
        events.push({ agent: null, verb: 'fired', blocks: ['watch', 'link'], object: object.name, entry: entry.id, text: `the watch "${watch.name}" on "${object.name}" went off for E${entry.id}, because ${list([change])} ${from}${set.length ? `: ${set.join('; ')}` : ''}${to.length ? `; told ${to.join(', ')}` : ''}` });
        if (set.length) events.push({ agent: null, verb: 'changed', blocks: ['entry'], object: object.name, entry: entry.id, text: `changed E${entry.id} in "${object.name}": ${set.join('; ')}` });
        for (const name of to) messages.push({ to: name, message: `"${watch.name}" on "${object.name}": ${list([change])}, ${from}. E${entry.id} is now ${valuesText(object, entry)}.` });
      }
    }
    if (events.length) this.commit(state, events, by, messages, 'a change to a file');
  }

  /** Set the values a timer or watch was given, and say what changed. */
  private assign(state: State, object: SpaceObject, entry: Entry, values: Pair[]): string[] {
    const changes: string[] = [];
    for (const { field, value } of values) {
      const before = get(entry, field);
      // A link may have lost what it pointed at since the timer or watch was made.
      try { this.set(state, object, entry, field, value, null); } catch (error) { if (!(error instanceof BoardError)) throw error; }
      if (get(entry, field) !== before) changes.push(`${field} from ${show(before)} to ${show(get(entry, field))}`);
    }
    return changes;
  }

  /** An agent has started a turn; `turns` is how many the team has taken. */
  turn(turns: number): void {
    this.turns = turns;
    for (const due of this.running()) if (due.left <= 0) this.fire(due);
  }

  /** Somebody can no longer take part, so sealed objects need not wait for them. */
  someoneLeft(): void {
    if (!this.state.objects.some((object) => object.seal === 'sealed' && object.entries.length && !this.toAdd(object).length)) return;
    const state = structuredClone(this.state);
    const events: NewEvent[] = [];
    this.settleSeals(state, null, events);
    this.commit(state, events);
  }

  /**
   * The run is about to end because everyone is waiting. No more turns will
   * pass, so what waits for turns or for a teammate happens now, until somebody
   * is woken. Each timer runs out at most once per entry here, or two of them
   * could undo each other for ever. Returns whether anyone was woken.
   */
  idle(): boolean {
    if (this.state.objects.some((object) => object.seal === 'sealed' && object.entries.length)) {
      const state = structuredClone(this.state);
      const events: NewEvent[] = [];
      this.settleSeals(state, null, events, true);
      if (this.commit(state, events).length) return true;
    }
    // One that cannot wake anyone would only alter what the team leaves behind.
    const matters = (due: { object: string; timer: string }) => {
      const object = this.state.objects.find((candidate) => candidate.name === due.object);
      return !!object && (object.watches.length > 0 || !!object.timers.find((candidate) => candidate.name === due.timer)?.wake.length);
    };
    for (const due of this.running()) if (matters(due) && this.fire(due).length) return true;
    return false;
  }

  // ---- what agents hear without asking -----------------------------------

  private lastEvent(): number {
    return this.db.get<{ id: number | null }>('SELECT MAX(id) AS id FROM space_events WHERE run_id = ?', this.runId)?.id ?? 0;
  }

  /** One line per object that teammates changed since the agent was last told. Names only: a sealed entry's text must not get out. */
  news(agent: string): string[] {
    const rows = this.db.all<EventRow>("SELECT * FROM space_events WHERE run_id = ? AND id > ? AND verb NOT IN ('used', 'fired', 'viewed', 'held') ORDER BY id", this.runId, this.told.get(agent) ?? 0);
    this.told.set(agent, this.lastEvent());
    const lines = new Map<string, { made: boolean; gone: boolean; by: Set<string> }>();
    for (const row of rows) {
      if (row.agent_name === agent) continue;
      const line = lines.get(row.object) ?? { made: false, gone: false, by: new Set<string>() };
      const whole = parseJson<BlockName[]>(row.blocks, []).includes('object');
      if (whole && row.verb === 'made') { line.made = true; line.gone = false; }
      if (whole && row.verb === 'removed') line.gone = true;
      line.by.add(row.agent_name ?? 'a timer or file watch');
      lines.set(row.object, line);
    }
    return [...lines].filter(([, line]) => !(line.gone && line.made)).map(([name, line]) => `- ${name ? `"${name}"` : 'Watches on files'}: ${line.gone ? 'removed' : line.made ? 'made or changed' : 'changed'} by ${[...line.by].join(', ')}`);
  }

  /** Names of what there is, for an agent that is brought back. */
  objectNames(): string[] {
    return this.state.objects.map((object) => object.name);
  }
}

// ---- for the export ----------------------------------------------------

export function spaceMarkdown(space: SpaceState): string {
  const cell = (value: string) => value.replaceAll('|', '\\|').replace(/\s*\n\s*/g, ' ');
  const files = space.files.length ? [`## Watches on files\n\n${space.files.map((rule) => `- **${rule.name}** (${rule.by}, went off ${rule.used} times): ${rule.text}`).join('\n')}`] : [];
  return ['# Shared workspace', space.objects.length || files.length ? 'As the run left it. What happened in it, in order, is in report.html and run.json.' : 'Nothing was in it when the run was exported.', ...space.objects.flatMap((object) => [
    `## ${object.name}`,
    `Made by ${object.by}.${object.about ? ` ${object.about}` : ''}${object.seal === 'sealed' ? ' Still sealed: agents could read only their own entries.' : object.seal === 'opened' ? ' Its entries were sealed until it opened.' : ''}${object.anonymous ? ' Anonymous: agents were not told who added which entry.' : ''}${Object.entries(object.pool).map(([name, left]) => ` ${left} ${name} in the pool.`).join('')}`,
    [`| Entry | ${object.fields.map((field) => cell(field.name)).join(' | ')} | By |`, `|---|${object.fields.map(() => '---|').join('')}---|`, ...object.entries.map((entry) => `| E${entry.id} | ${object.fields.map((field) => (Object.hasOwn(entry.values, field.name) ? cell(show(entry.values[field.name])) : '')).join(' | ')} | ${entry.changedBy === entry.by ? entry.by : `${entry.by}, changed by ${entry.changedBy}`} |`)].join('\n'),
    ...(object.rules.length ? [object.rules.map((rule) => `- ${rule.block} **${rule.name}** (${rule.by}, used ${rule.used} times): ${rule.text}`).join('\n')] : []),
  ]), ...files].join('\n\n') + '\n';
}
