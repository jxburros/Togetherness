import { InputError } from '../providers.js';

/** Every bound on a run. All of them can be changed before the run starts and while it is going. */
export interface Limits {
  /** Model requests in total, including local calls and retries. */
  maxCalls: number;
  /** Active minutes; the clock stops while the run is paused. */
  maxMinutes: number;
  /** Once the run has cost this much, no new model call is sent. 0 for no limit. In the currency of each connection. */
  costSoft: number;
  /** At this much, calls in flight are canceled too. 0 for no limit. */
  costHard: number;
  /** Model requests one agent may make in a single turn. */
  turnSteps: number;
  /** Retries after a transient provider failure other than a rate limit. Each one is a model call. */
  retries: number;
  /** How many recent board posts a briefing may include besides the agent's notifications. */
  boardWindow: number;
  /** How long an unaddressed post may wait before a waiting agent is woken to read it. 0 wakes at once. */
  digestSeconds: number;
  /** How long each agent has for its first post when its place in the opening order comes up. */
  openingSeconds: number;
  /** How long an agent that missed its place has when it is asked again. */
  secondChanceSeconds: number;
  /** Largest file an agent may read or write, in kilobytes. */
  maxFileKb: number;
  maxReadChars: number;
  /** Longest board post, in characters. */
  maxPostChars: number;
  /** Most files list_files will return. */
  maxListEntries: number;
  /** Most pages the team may read on the internet, on runs that allow it. */
  maxWebPages: number;
}

export type RunOptions = Omit<Limits, 'maxCalls' | 'maxMinutes' | 'turnSteps'>;

/** Defaults for new runs. */
export interface RunDefaults extends RunOptions {
  calls: number;
  minutes: number;
  turnSteps: number;
}

export const FACTORY_DEFAULTS: RunDefaults = {
  calls: 500,
  minutes: 45,
  costSoft: 0,
  costHard: 0,
  turnSteps: 20,
  retries: 2,
  boardWindow: 12,
  digestSeconds: 90,
  openingSeconds: 90,
  secondChanceSeconds: 60,
  maxFileKb: 512,
  maxReadChars: 40_000,
  maxPostChars: 8000,
  maxListEntries: 500,
  maxWebPages: 100,
};

interface Rule {
  label: string;
  integer: boolean;
  min: number;
  max: number;
}

// The ranges only rule out values that cannot work (zero calls, a negative
// wait); they are not policy.
export const RULES: Record<keyof Limits | 'calls' | 'minutes', Rule> = {
  maxCalls: { label: 'Model calls', integer: true, min: 1, max: 1_000_000 },
  calls: { label: 'Model calls', integer: true, min: 1, max: 1_000_000 },
  maxMinutes: { label: 'Minutes', integer: false, min: 0.1, max: 100_000 },
  minutes: { label: 'Minutes', integer: false, min: 0.1, max: 100_000 },
  costSoft: { label: 'Soft cost limit', integer: false, min: 0, max: 1_000_000 },
  costHard: { label: 'Hard cost limit', integer: false, min: 0, max: 1_000_000 },
  turnSteps: { label: 'Calls per turn', integer: true, min: 1, max: 10_000 },
  retries: { label: 'Retries', integer: true, min: 0, max: 100 },
  boardWindow: { label: 'Board posts per briefing', integer: true, min: 0, max: 1000 },
  digestSeconds: { label: 'Time before general posts are read', integer: false, min: 0, max: 86_400 },
  openingSeconds: { label: 'First-post time', integer: false, min: 1, max: 86_400 },
  secondChanceSeconds: { label: 'Second-chance time', integer: false, min: 1, max: 86_400 },
  maxReadChars: { label: 'Longest read', integer: true, min: 0, max: 104_857_600 },
  maxFileKb: { label: 'Largest file (KB)', integer: true, min: 1, max: 102_400 },
  maxPostChars: { label: 'Longest post', integer: true, min: 100, max: 1_000_000 },
  maxListEntries: { label: 'Files listed', integer: true, min: 1, max: 100_000 },
  maxWebPages: { label: 'Internet pages', integer: true, min: 0, max: 100_000 },
};

export function readLimit(key: keyof typeof RULES, value: unknown): number {
  const rule = RULES[key];
  const number = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN;
  if (!Number.isFinite(number)) throw new InputError(`${rule.label} must be a number.`);
  if (rule.integer && !Number.isInteger(number)) throw new InputError(`${rule.label} must be a whole number.`);
  if (number < rule.min || number > rule.max) throw new InputError(`${rule.label} must be between ${rule.min} and ${rule.max}.`);
  return number;
}

/** The hard limit is the later of the two. */
function inOrder<T extends { costSoft: number; costHard: number }>(limits: T): T {
  if (limits.costHard > 0 && limits.costHard < limits.costSoft) throw new InputError(`The hard cost limit (${limits.costHard}) may not be lower than the soft one (${limits.costSoft}). Change both, or set one to 0 for none.`);
  return limits;
}

const given = (value: unknown) => value !== undefined && value !== null && value !== '';

/** Apply whichever limits are present in `input` on top of `base`. */
export function mergeLimits(base: Limits, input: Partial<Record<keyof Limits, unknown>>): Limits {
  const next = { ...base };
  for (const key of Object.keys(base) as Array<keyof Limits>) {
    if (given(input[key])) next[key] = readLimit(key, input[key]);
  }
  return inOrder(next);
}

export function mergeDefaults(base: RunDefaults, input: Partial<Record<keyof RunDefaults, unknown>>): RunDefaults {
  const next = { ...base };
  for (const key of Object.keys(base) as Array<keyof RunDefaults>) {
    if (given(input[key])) next[key] = readLimit(key, input[key]);
  }
  return inOrder(next);
}

export function limitsFromDefaults(defaults: RunDefaults): Limits {
  const { calls, minutes, ...rest } = defaults;
  return { ...rest, maxCalls: calls, maxMinutes: minutes };
}
