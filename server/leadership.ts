import { parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { findName } from './names.js';
import { BoundaryError, normalizeRelative } from './workspace.js';

/**
 * A team may give some of its agents powers that the app enforces. Nothing
 * asks it to: the tool is there, and what it can do is explained to whoever
 * opens it.
 *
 * All power starts with a vote of the team. A power has a reach (everything,
 * or one folder or file), a source (the vote, or the holder it was passed on
 * from) and a yes or no to passing it on. Those the team voted in are equals:
 * a rule under a power they share applies to none of them, and any of them can
 * lift it. A power that was passed on ranks below its source: its holder is
 * held by the source's rules and cannot lift them. Taking a power back takes
 * back what was passed on from it and ends the rules made with it.
 *
 * The team can also vote for a single rule, with no leader. Only a vote can
 * lift such a rule.
 *
 * Two things no leader can take away: talking to the others and to the user,
 * and voting.
 */

export const POWERS = ['files', 'reading', 'tools', 'handoff', 'standby'] as const;
export type Power = (typeof POWERS)[number];
export const RESTRICTIONS = ['change', 'read', 'tool', 'handoff', 'activate'] as const;
export type Restriction = (typeof RESTRICTIONS)[number];
export const LEADER_VERBS = ['propose_leader', 'propose_removal', 'propose_rule', 'propose_lift', 'propose_approval', 'vote', 'restrict', 'lift', 'except', 'pass_on', 'take_back', 'give_approval', 'take_approval', 'step_down'] as const;

const NEEDS: Record<Restriction, Power> = { change: 'files', read: 'reading', tool: 'tools', handoff: 'handoff', activate: 'standby' };
/** Talking, voting, ending a turn, and what belongs to one agent alone. */
const ALWAYS_ALLOWED = new Set(['finish_turn', 'post_message', 'respond_to_post', 'read_board', 'mark_post', 'send_private_message', 'post_to_global_board', 'read_global_board', 'diary', 'check_clock', 'team_leader', 'pass_work', 'teammate_profile']);
/** What a reviewer needs to see what it is asked to approve. A tool rule waits while an agent reviews. */
export const FOR_REVIEWING = new Set(['list_files', 'read_file', 'search_files', 'compare_versions', 'read_media', 'look_at_page', 'watch_page', 'inspect_dom', 'check_code', 'run_code', 'run_command']);
const MAX_RULES = 50;
const MAX_TITLE_CHARS = 40;
const TEAM = 'the team';

/** What an agent gets when it opens the tool. It says what is possible and not what to do with it. */
export function leaderGuide(standby: boolean): string[] {
  return [
    'A team works without a leader unless it votes for one. Nobody has to use this.',
    'There can be one leader or several, each with powers of its own. Leaders the team voted in who have the same power share it: a rule under that power applies to none of them, and any of them can lift it.',
    'propose_leader (agent, powers): starts a vote, and is your own yes. It passes when more than half the team agrees. To propose several at once with the same powers, give agents instead of agent. With path, the powers "files" and "reading" reach only that file or folder. With can_pass, the leader can pass its powers on. title is free text and changes nothing. Whoever leads already goes on leading. Proposing a present leader again changes its powers.',
    `Powers: "files" decides who can change files; "reading" can block files from being read; "tools" can restrict tools; "handoff" decides who can propose the handoff${standby ? '; "standby" decides who can activate standby agents and what those can do' : ''}. The app enforces them.`,
    'vote (vote): yes or no to the vote that is open. A vote ends as soon as its outcome is certain; a vote given after that is put on record.',
    'propose_removal (agent): starts a vote to take all powers from an agent. It passes when more than half of the others agree. What it restricted and what it passed on end with it. agent can be left out when there is only one leader.',
    `propose_rule (what, path or tool, agents): starts a vote for a single rule, with no leader. propose_lift (rule): starts a vote to end a rule. A rule the team voted for can only be ended by a vote.`,
    `For whoever holds a power: restrict (what, path or tool, agents) with what "change", "read", "tool"${standby ? ', "handoff" or "activate"' : ' or "handoff"'}. A path can be a file, a folder, or "." for everything. Without agents it applies to everyone who does not have that power, also to those who join later. lift (rule) ends one. except (rule, agent) frees one agent from a rule you made or could lift.${standby ? ' except (agent, what, path) lets a standby agent change or read there whoever activates it.' : ''} step_down ends your powers, the restrictions you made and what you passed on.`,
    'pass_on (agent, power, path, can_pass): gives another agent a power you hold and may pass on, the same or narrower. It ranks below you: your rules hold for it, and it cannot lift them or restrict you. take_back (agent, power) ends it, with everything that came from it.',
    ...(standby ? ['A standby agent that was activated reviews handoffs only if it is given approval: give_approval (agent) by whoever holds "handoff", or propose_approval (agent) for a vote. take_approval (agent) ends it. It counts from the next handoff on.'] : []),
    'An agent that cannot read a file cannot change it either. What it has already read stays in its memory. If files are blocked from being read when a handoff is proposed, the leaders the team gave the power "reading" see the handoff first: if they approve it, the files are unblocked and the handoff goes on to everyone else for review. If one objects, it is sent back and the files stay blocked.',
    'No leader can restrict posting, private messages, voting or reviewing.',
  ];
}
/** As it is without standby agents; kept for those who read it by name. */
export const LEADER_GUIDE = leaderGuide(false);

export interface Grant {
  id: number;
  holder: string;
  power: Power;
  /** A file or folder, or '' for everything. Only "files" and "reading" can have a narrower one. */
  reach: string;
  /** 'team' for a vote, or the id of the grant it was passed on from. */
  from: 'team' | number;
  /** Whether the holder may pass it on. */
  pass: boolean;
  title?: string;
}

export interface Rule {
  id: number;
  what: Restriction;
  /** A path, '' for the whole folder, or a tool's name. */
  target: string;
  agents: string[];
  /** For everyone who does not have the power it falls under, whenever they joined. */
  everyone?: boolean;
  /** Who made it: a name, or "the team". */
  by: string;
  /** The grant it was made with. Null for a rule the team voted for; left out in rules from before powers had sources. */
  grant?: number | null;
  /** Agents freed from it alone. */
  except?: string[];
  /** Agents it reaches because the agent that activated them was held by it. */
  carried?: Array<{ agent: string; via: string }>;
}

/** A standby agent may do this whoever activates it. The access comes from leadership, not from the one activating. */
export interface Exception { id: number; agent: string; what: 'change' | 'read' | 'tool'; target: string; by: string; grant: number | null }

export interface Vote {
  id: number;
  about: 'lead' | 'remove' | 'rule' | 'lift' | 'approval';
  agents: string[];
  powers: Power[];
  by: string;
  yes: string[];
  no: string[];
  reach?: string;
  pass?: boolean;
  title?: string;
  rule?: Pick<Rule, 'what' | 'target' | 'agents' | 'everyone'>;
  lifts?: number;
  /** For "approval": give it or take it back. */
  give?: boolean;
  /** Those who joined the team after it opened. They have a say from the next vote on. */
  late?: string[];
}

/** A vote that has been decided. Later votes in it are written down and change nothing. */
export interface Decided { about: Vote['about']; question: string; outcome: 'passed' | 'failed'; yes: string[]; no: string[]; /** Everyone who had a say in it. */ voters: string[]; /** Those who voted after it was decided. */ after: string[] }

export interface LeadershipState { /** The latest vote that was decided. Left out before there was one. */ decided?: Decided; grants: Grant[]; rules: Rule[]; exceptions: Exception[]; /** Activated agents that review handoffs. */ approvers: string[]; vote: Vote | null; /** The next number for a vote, a rule or an exception, which agents name them by. */ next: number; /** The next id for a grant, which nobody sees. */ nextGrant: number; /** How often the tool was used to do something. */ calls: number }

/** Up to 0.20.0 a team had at most one leader; up to 0.21.1 leaders had powers without a reach or a source. */
interface OneLeader { leader: string | null; powers: Power[]; rules: Array<Omit<Rule, 'by'>>; vote: (Omit<Vote, 'agents'> & { agent: string }) | null; next: number }
interface PlainLeaders { leaders: Array<{ name: string; powers: Power[] }>; rules: Rule[]; vote: Vote | null; next: number }

const EMPTY: LeadershipState = { grants: [], rules: [], exceptions: [], approvers: [], vote: null, next: 1, nextGrant: 1, calls: 0 };

export function leadershipOf(db: Db, runId: string): LeadershipState {
  const stored = parseJson<LeadershipState | PlainLeaders | OneLeader | null>(db.get<{ state: string }>('SELECT state FROM leadership WHERE run_id = ?', runId)?.state, null);
  if (!stored) return structuredClone(EMPTY);
  if ('grants' in stored) return { ...structuredClone(EMPTY), ...stored };
  const plain: PlainLeaders = 'leaders' in stored ? stored : {
    leaders: stored.leader ? [{ name: stored.leader, powers: stored.powers }] : [],
    rules: stored.leader ? stored.rules.map((rule) => ({ ...rule, by: stored.leader! })) : [],
    vote: stored.vote && { id: stored.vote.id, about: stored.vote.about, agents: [stored.vote.agent], powers: stored.vote.powers, by: stored.vote.by, yes: stored.vote.yes, no: stored.vote.no },
    next: stored.next,
  };
  // Read as they are: every leader was voted in, with powers that reach everything and cannot be passed on.
  let nextGrant = 1;
  const grants: Grant[] = plain.leaders.flatMap(({ name, powers }) => powers.map((power) => ({ id: nextGrant++, holder: name, power, reach: '', from: 'team' as const, pass: false })));
  const rules = plain.rules.map((rule) => ({ ...rule, grant: grants.find((grant) => grant.holder === rule.by && grant.power === NEEDS[rule.what])?.id ?? -1 }));
  return { ...structuredClone(EMPTY), grants, rules, vote: plain.vote, next: plain.next, nextGrant };
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
/** Whether a path lies in a reach: the same file or folder, or anything inside it. */
const within = (target: string, reach: string) => reach === '' || same(target, reach) || target.toLowerCase().startsWith(`${reach.toLowerCase()}/`);
const pathed = (what: Restriction | Power) => what === 'change' || what === 'read' || what === 'files' || what === 'reading';

/** Whether one grant was passed on, directly or through others, from another. */
function below(state: LeadershipState, grant: Grant, other: number): boolean {
  const seen = new Set<number>();
  for (let from = grant.from; from !== 'team' && !seen.has(from);) {
    if (from === other) return true;
    seen.add(from);
    const source = state.grants.find((candidate) => candidate.id === from);
    if (!source) return false;
    from = source.from;
  }
  return false;
}

/** The grants that give this agent this power over a target. */
const holding = (state: LeadershipState, name: string, power: Power, target = '') => state.grants.filter((grant) => grant.holder === name && grant.power === power && (!pathed(power) || within(target, grant.reach)));

/** Whether this agent is not held by a rule because it has the power the rule falls under, as an equal of its maker or above. */
function outranks(state: LeadershipState, name: string, rule: Rule, target: string): boolean {
  const power = NEEDS[rule.what];
  const own = holding(state, name, power, pathed(rule.what) ? target : '');
  // A rule the team voted for with names holds for them whatever they hold. One for everyone means everyone without the power.
  if (rule.grant === null) return !!rule.everyone && own.length > 0;
  const made = rule.grant;
  return own.some((grant) => made === undefined || made === null || !below(state, grant, made));
}

/** Whether a rule holds for an agent asking about a target. A path rule also holds for what lies inside it. */
function holds(state: LeadershipState, rule: Rule, agent: string, what: Restriction, target: string): boolean {
  if (rule.what !== what) return false;
  const own = rule.target.toLowerCase();
  const wanted = target.toLowerCase();
  const matches = what === 'handoff' || what === 'activate' || own === wanted || (pathed(what) && (own === '' || wanted.startsWith(`${own}/`)));
  if (!matches) return false;
  const carried = rule.carried?.some((entry) => entry.agent === agent) ?? false;
  if (!rule.everyone && !rule.agents.includes(agent) && !carried) return false;
  if (rule.except?.includes(agent)) return false;
  if (outranks(state, agent, rule, pathed(what) ? target : '')) return false;
  // Leadership can let a standby agent in beforehand, whoever activates it.
  if (carried && !rule.agents.includes(agent) && !rule.everyone && excepted(state, agent, what, target)) return false;
  return true;
}

function excepted(state: LeadershipState, agent: string, what: Restriction, target: string): boolean {
  return state.exceptions.some((one) => one.agent === agent && one.what === what && (what === 'tool' ? same(one.target, target) : within(target, one.target)));
}

/**
 * The rules as they hold now, each with the agents of `names` it holds for. A
 * rule that holds for nobody here is left out, unless it is for everyone and
 * somebody may still join (`mayJoin`: there are agents on standby).
 */
export function rulesOf(state: LeadershipState, names: string[] = [...new Set([...state.rules.flatMap((rule) => [...rule.agents, ...(rule.carried ?? []).map((entry) => entry.agent)]), ...state.grants.map((grant) => grant.holder)])], mayJoin = false): Rule[] {
  return state.rules.map((rule) => ({ ...rule, agents: names.filter((name) => holds(state, rule, name, rule.what, rule.target)), everyone: rule.everyone === true && mayJoin })).filter((rule) => rule.agents.length || rule.everyone);
}

/** "Ada", "Ada and Bo", "Ada, Bo and Cy". */
export const listed = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

/** A rule in words, after the names of those it applies to. */
export function ruleText(rule: Rule): string {
  const where = rule.target === '' ? 'any file' : rule.target;
  const who = rule.everyone && !rule.agents.length ? 'Whoever joins the team' : `${rule.agents.join(', ')}${rule.everyone ? ', and whoever joins the team later,' : ''}`;
  const through = (rule.carried ?? []).filter((entry) => rule.agents.includes(entry.agent)).map((entry) => `${entry.agent} through ${entry.via}`);
  return `${who} cannot ${rule.what === 'change' ? `change ${where}` : rule.what === 'read' ? `read ${where}` : rule.what === 'tool' ? `use ${rule.target}` : rule.what === 'activate' ? 'activate standby agents' : 'propose a handoff'}${through.length ? ` (${through.join(', ')})` : ''}`;
}

const POWER_WORDS: Record<Power, string> = { files: 'who can change files', reading: 'which files can be read', tools: 'who can use which tools', handoff: 'who can propose the handoff', standby: 'who can activate standby agents, and what those can do' };

/** Who holds what, for the user: every power with its reach, where it comes from and whether it can be passed on. */
export function leadershipView(state: LeadershipState, names?: string[], mayJoin = false) {
  const holders = [...new Set(state.grants.map((grant) => grant.holder))];
  const source = (grant: Grant) => (grant.from === 'team' ? 'a team vote' : state.grants.find((other) => other.id === grant.from)?.holder ?? 'a power that has ended');
  return {
    leaders: holders.map((name) => {
      const own = state.grants.filter((grant) => grant.holder === name);
      return {
        name, powers: [...new Set(own.map((grant) => grant.power))], title: own.find((grant) => grant.title)?.title ?? null,
        /** Voted in by the team, and so an equal of the others who were. */
        voted: own.some((grant) => grant.from === 'team'),
        grants: own.map((grant) => ({ id: grant.id, power: grant.power, words: POWER_WORDS[grant.power], reach: grant.reach, from: source(grant), pass: grant.pass })),
      };
    }),
    rules: rulesOf(state, names, mayJoin).map((rule) => ({ id: rule.id, by: rule.by, text: ruleText(rule), team: rule.grant === null })),
    exceptions: state.exceptions.map((one) => ({ id: one.id, by: one.by, text: exceptionText(one) })),
    approvers: state.approvers,
    vote: state.vote,
    decided: state.decided ?? null,
    calls: state.calls,
  };
}

const exceptionText = (one: Exception) => `${one.agent} can ${one.what === 'change' ? `change ${one.target || 'any file'}` : one.what === 'read' ? `read ${one.target || 'any file'}` : `use ${one.target}`}, whoever activates it`;

/** What New run reserved for leadership. Each one requires a hierarchy instead of allowing one. */
export interface Reserved { /** Only holders of "standby" activate standby agents. */ activate: boolean; /** Only holders of "handoff" propose one. */ handoff: boolean; /** No single rules by vote: only holders of a power restrict. */ rules: boolean }
export const NOTHING_RESERVED: Reserved = { activate: false, handoff: false, rules: false };
export const storedReserved = (text: unknown): Reserved => { const stored = parseJson<Partial<Reserved> | null>(text, null); return { activate: stored?.activate === true, handoff: stored?.handoff === true, rules: stored?.rules === true }; };

export interface LeadershipHooks {
  /** Agents that can take part now. */
  present: () => string[];
  /** Puts it on the board. `wake` names those who should act on it. */
  announce: (text: string, wake: string[]) => void;
  /** This agent no longer decides which files can be read, and its rules about them are gone. */
  leaderGone: (name: string) => void;
  /** Tools of this run. */
  tools: string[];
  /** Standby agents nobody has activated yet. Rules can name them. */
  standby?: () => string[];
  /** Whether this agent joined the team by being activated. */
  activated?: (name: string) => boolean;
  /** Files the run changed that this agent may not read, which keeps it from being given approval. */
  unreadable?: (name: string) => string[];
  reserved?: Reserved;
  /** A vote was opened. For a teammate that does not take turns. It must not answer before this returns. */
  voteOpened?: (question: string) => void;
  /** Teammates that only answer what posts ask. They cannot lead, and nothing can be restricted that they could do. */
  mute?: () => string[];
}

class Refusal extends Error {}

export class Leadership {
  private state: LeadershipState;

  constructor(private db: Db, private hub: EventHub, private runId: string, private names: string[], private hooks: LeadershipHooks) {
    this.state = leadershipOf(db, runId);
  }

  /** Everyone who holds a power, in the order they first got one. */
  get leaders(): string[] { return [...new Set(this.state.grants.map((grant) => grant.holder))]; }
  /** Those the team gave the say over which files can be read. A deputy's block is decided by its leader. */
  get readingLeaders(): string[] { return [...new Set(this.state.grants.filter((grant) => grant.power === 'reading' && grant.from === 'team').map((grant) => grant.holder))]; }
  /** Activated agents that review handoffs. */
  get approvers(): string[] { return [...this.state.approvers]; }
  get calls(): number { return this.state.calls; }

  private get reserved(): Reserved { return this.hooks.reserved ?? NOTHING_RESERVED; }
  /** One rule, or all of them, as they hold now for the team. */
  private shown(rules: Rule[] = this.state.rules): Rule[] { return rulesOf({ ...this.state, rules }, this.names, this.standby().length > 0); }
  private standby(): string[] { return this.hooks.standby?.() ?? []; }

  /** The first rule that keeps this agent from it, or null. */
  private rule(agent: string, what: Restriction, target: string): Rule | null {
    return this.state.rules.find((rule) => holds(this.state, rule, agent, what, target)) ?? null;
  }

  canRead(agent: string, path: string): boolean { return !this.rule(agent, 'read', path); }

  /** Whether this agent has this power, over this path if it is one over files. */
  has(agent: string, power: Power, target = ''): boolean { return holding(this.state, agent, power, target).length > 0; }

  /** Whether leadership has said beforehand that this standby agent may do it whoever activates it. */
  excepted(agent: string, what: 'change' | 'read' | 'tool', target: string): boolean { return excepted(this.state, agent, what, target); }

  /** Why this agent may not do it, or null when it may. */
  refusal(agent: string, what: Restriction, target = ''): string | null {
    if (what === 'handoff' && this.reserved.handoff && !this.has(agent, 'handoff')) return 'On this run only an agent the team gave the power "handoff" can propose the handoff.';
    if (what === 'activate' && this.reserved.activate && !this.has(agent, 'standby')) return 'On this run only an agent the team gave the power "standby" can activate a standby agent.';
    const read = what === 'change' ? this.rule(agent, 'read', target) : null;
    const rule = read ?? this.rule(agent, what, target);
    if (!rule) return null;
    const through = rule.carried?.find((entry) => entry.agent === agent && !rule.agents.includes(agent) && !rule.everyone);
    const why = through ? ` This reaches you because ${through.via}, who activated you, is held by it.` : '';
    const does = rule.what === 'tool' ? `use ${target}` : rule.what === 'handoff' ? 'propose the handoff' : rule.what === 'activate' ? 'activate standby agents' : `${rule.what === 'read' ? 'read' : 'change'} ${rule.target || 'the files'}`;
    if (rule.grant === null) return `The team voted for rule ${rule.id}, so you cannot ${does}.${why}`;
    if (rule.what === 'tool') return `${rule.by} leads the team and has restricted ${target}, so you cannot use it.${why}`;
    if (rule.what === 'handoff') return `${rule.by} leads the team and has decided that you cannot propose the handoff.${why}`;
    if (rule.what === 'activate') return `${rule.by} leads the team and has decided that you cannot activate standby agents.${why}`;
    return `${rule.by} leads the team and has blocked you from ${rule.what === 'read' ? 'reading' : 'changing'} ${rule.target || 'the files'}.${why}`;
  }

  readingRules(): Rule[] { return this.shown().filter((rule) => rule.what === 'read' && rule.agents.length); }

  /** End every block on reading. */
  unblock(): void {
    this.state.rules = this.state.rules.filter((rule) => rule.what !== 'read');
    this.save();
  }

  /** A file got another name: what applied to it still does, and also to its records under the old one. */
  moved(from: string, to: string): void {
    const own = this.state.rules.filter((rule) => pathed(rule.what) && rule.target !== '' && same(rule.target, from));
    for (const rule of own) this.state.rules.push({ ...rule, id: this.number(), target: to });
    if (own.length) this.save();
  }

  /**
   * A standby agent was activated and is on the team from now on. It has a say
   * from the next vote on. What blocks the agent that activated it reaches it
   * too, tied to those rules: lifting one frees both, and a later rule about
   * the activating agent alone does not reach it.
   */
  joined(name: string, via: string | null): void {
    if (!this.names.includes(name)) this.names.push(name);
    if (this.state.vote) this.state.vote.late = [...(this.state.vote.late ?? []), name];
    if (via !== null) {
      for (const rule of this.state.rules) {
        if (rule.everyone || rule.agents.includes(name) || rule.what === 'activate' || rule.what === 'handoff') continue;
        const held = (rule.agents.includes(via) || rule.carried?.some((entry) => entry.agent === via)) && !rule.except?.includes(via) && !outranks(this.state, via, rule, rule.target);
        if (held) rule.carried = [...(rule.carried ?? []), { agent: name, via }];
      }
    }
    this.save();
  }

  /** How things stand, in lines for an agent. Empty when there is nothing to say. */
  lines(): string[] {
    const { vote, grants } = this.state;
    const detail = (grant: Grant) => { const parts = [...(grant.reach ? [`in ${grant.reach}`] : []), ...(grant.pass ? ['can pass it on'] : [])]; return `${grant.power}${parts.length ? ` (${parts.join(', ')})` : ''}`; };
    const lines: string[] = [];
    for (const name of this.leaders) {
      const own = grants.filter((grant) => grant.holder === name);
      const title = own.find((grant) => grant.title)?.title;
      const voted = own.filter((grant) => grant.from === 'team');
      if (voted.length) lines.push(`${name}${title ? ` (${title})` : ''} leads the team, with these powers: ${voted.map(detail).join(', ')}.`);
      for (const grant of own.filter((candidate) => candidate.from !== 'team')) {
        const source = grants.find((other) => other.id === grant.from)?.holder ?? 'somebody';
        lines.push(`${name}${title && !voted.length ? ` (${title})` : ''} has this power from ${source}, and ranks below ${source} in it: ${detail(grant)}.`);
      }
    }
    const several = this.leaders.length > 1;
    return [
      ...lines,
      ...this.shown().map((rule) => `Rule ${rule.id}${rule.grant === null ? ', by a vote of the team' : several ? `, by ${rule.by}` : ''}: ${ruleText(rule)}.`),
      ...this.state.exceptions.map((one) => `Exception ${one.id}, by ${one.by}: ${exceptionText(one)}.`),
      ...(this.state.approvers.length ? [`Activated agents that review handoffs: ${this.state.approvers.join(', ')}.`] : []),
      ...(this.state.decided?.after.length ? [`The last vote ${this.state.decided.outcome}: ${this.state.decided.question} Yes: ${this.state.decided.yes.join(', ') || 'nobody'}. No: ${this.state.decided.no.join(', ') || 'nobody'}. Voted after it was decided: ${this.state.decided.after.join(', ')}.`] : []),
      ...(vote ? [`Open vote: ${this.question(vote)} Yes: ${vote.yes.join(', ') || 'nobody'}. No: ${vote.no.join(', ') || 'nobody'}.`] : []),
    ];
  }

  call(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    if (args.do === undefined) return { ok: true, now: this.lines().length ? this.lines() : ['The team has no leader.'], guide: leaderGuide(this.standby().length > 0 || this.names.some((name) => this.hooks.activated?.(name))) };
    this.state.calls += 1;
    try {
      switch (args.do) {
        case 'propose_leader': return this.proposeLeader(agent, args);
        case 'propose_removal': return this.proposeRemoval(agent, args);
        case 'propose_rule': return this.proposeRule(agent, args);
        case 'propose_lift': return this.proposeLift(agent, args);
        case 'propose_approval': return this.proposeApproval(agent, args);
        case 'vote': return this.cast(agent, args);
        case 'restrict': return this.restrict(agent, args);
        case 'lift': return this.lift(agent, args);
        case 'except': return this.except(agent, args);
        case 'pass_on': return this.passOn(agent, args);
        case 'take_back': return this.takeBack(agent, args);
        case 'give_approval': case 'take_approval': {
          if (!this.has(agent, 'handoff')) throw new Refusal(`Only an agent with the power "handoff" can do that${this.leaders.length ? '' : ', and the team has no leader'}. A vote can too: propose_approval.`);
          this.setApproval(this.named(args.agent, true), args.do === 'give_approval', `${agent}, who decides about the handoff,`);
          return { ok: true };
        }
        case 'step_down':
          this.mustLead(agent);
          this.end(agent, `${agent} no longer leads the team.`);
          return { ok: true };
        default: throw new Refusal(`do must be one of: ${LEADER_VERBS.join(', ')}.`);
      }
    } catch (error) {
      // Counted or not, what was refused changed nothing else.
      this.save();
      if (error instanceof Refusal || error instanceof BoundaryError) return { ok: false, error: error.message };
      throw error;
    }
  }

  /** The user takes an agent's powers away, or without a name everyone's. */
  removeByUser(name?: string): boolean {
    const gone = this.leaders.filter((leader) => name === undefined || leader === name);
    for (const leader of gone) this.end(leader, `Jeffrey decided that ${leader} no longer leads the team.`);
    return gone.length > 0;
  }

  /** Somebody can no longer take part, so fewer votes may be enough. */
  someoneLeft(): void { if (this.state.vote) this.count(); }

  /** A teammate that only answers gives its vote through the run. */
  voteFor(agent: string, vote: 'yes' | 'no'): void {
    if (this.state.vote && this.voters(this.state.vote).includes(agent)) this.cast(agent, { vote });
  }

  // ---- votes -------------------------------------------------------------

  private reach(args: Record<string, unknown>, powers: Power[]): string {
    if (args.path === undefined || /^\s*\.?[\\/]?\s*$/.test(String(args.path))) return '';
    if (!powers.every((power) => pathed(power))) throw new Refusal('A path narrows only the powers "files" and "reading". Propose the others without one.');
    return normalizeRelative(args.path).join('/');
  }

  private title(args: Record<string, unknown>): string | undefined {
    const title = typeof args.title === 'string' ? args.title.replace(/\s+/g, ' ').trim().slice(0, MAX_TITLE_CHARS) : '';
    return title || undefined;
  }

  private proposeLeader(by: string, args: Record<string, unknown>): Record<string, unknown> {
    this.noVoteOpen();
    const wanted = [...(args.agent === undefined ? [] : [args.agent]), ...(Array.isArray(args.agents) ? args.agents : [])];
    const agents = [...new Set((wanted.length ? wanted : [undefined]).map((name) => this.named(name)))];
    this.canLead(agents);
    const powers = POWERS.filter((power) => Array.isArray(args.powers) && args.powers.includes(power));
    if (!powers.length) throw new Refusal(`Name at least one power: ${POWERS.join(', ')}.`);
    return this.open({ id: this.number(), about: 'lead', agents, powers, by, yes: [by], no: [], reach: this.reach(args, powers), pass: args.can_pass === true, title: this.title(args) });
  }

  private proposeRemoval(by: string, args: Record<string, unknown>): Record<string, unknown> {
    this.noVoteOpen();
    const { leaders } = this;
    if (!leaders.length) throw new Refusal('The team has no leader.');
    if (args.agent === undefined && leaders.length > 1) throw new Refusal(`Say which leader, as agent: ${leaders.join(', ')}.`);
    const agent = args.agent === undefined ? leaders[0]! : this.named(args.agent);
    if (!leaders.includes(agent)) throw new Refusal(`${agent} does not lead the team. Leading now: ${leaders.join(', ')}.`);
    if (agent === by) throw new Refusal('You lead the team. Use step_down.');
    return this.open({ id: this.number(), about: 'remove', agents: [agent], powers: [], by, yes: [by], no: [] });
  }

  private proposeRule(by: string, args: Record<string, unknown>): Record<string, unknown> {
    this.noVoteOpen();
    if (this.reserved.rules) throw new Refusal('On this run only an agent that holds a power can restrict others. propose_leader starts a vote for one.');
    const rule = this.readRule(args, null);
    return this.open({ id: this.number(), about: 'rule', agents: rule.agents, powers: [], by, yes: [by], no: [], rule });
  }

  private proposeLift(by: string, args: Record<string, unknown>): Record<string, unknown> {
    this.noVoteOpen();
    const rule = this.ruleNumbered(args.rule);
    return this.open({ id: this.number(), about: 'lift', agents: [], powers: [], by, yes: [by], no: [], lifts: rule.id });
  }

  private proposeApproval(by: string, args: Record<string, unknown>): Record<string, unknown> {
    this.noVoteOpen();
    const agent = this.named(args.agent, true);
    const give = args.give !== false;
    this.checkApproval(agent, give);
    return this.open({ id: this.number(), about: 'approval', agents: [agent], powers: [], by, yes: [by], no: [], give });
  }

  private noVoteOpen(): void {
    if (this.state.vote) throw new Refusal(`A vote is still open: ${this.question(this.state.vote)}`);
  }

  private open(vote: Vote): Record<string, unknown> {
    this.state.vote = vote;
    this.save();
    const others = this.voters(vote).filter((name) => name !== vote.by);
    // When one voice is enough there is nothing to ask.
    if (!this.settled(vote)) {
      this.hooks.announce(`${vote.by} asks for a vote: ${this.question(vote)} Vote with team_leader (do: vote, vote: yes or no).`, others);
      this.hooks.voteOpened?.(this.question(vote));
    }
    return { ok: true, vote: this.state.vote === vote ? this.count() ?? 'open' : 'open' };
  }

  private question(vote: Vote): string {
    if (vote.about === 'remove') return `should ${vote.agents[0]} stop leading the team?`;
    if (vote.about === 'rule') return `should there be this rule, by the team: ${ruleText({ ...vote.rule!, id: 0, by: TEAM, agents: vote.rule!.everyone ? this.names.filter((name) => !this.has(name, NEEDS[vote.rule!.what], vote.rule!.target)) : vote.rule!.agents })}?`;
    if (vote.about === 'lift') { const rule = this.state.rules.find((candidate) => candidate.id === vote.lifts); return `should rule ${vote.lifts}${rule ? ` (${ruleText(this.shown([rule])[0] ?? rule)})` : ''} end?`; }
    if (vote.about === 'approval') return vote.give ? `should ${vote.agents[0]}, who was activated, review handoffs like everyone else?` : `should ${vote.agents[0]} stop reviewing handoffs?`;
    const others = this.leaders.filter((name) => !vote.agents.includes(name));
    return `should ${listed(vote.agents)} lead the team, ${vote.agents.length > 1 ? 'each ' : ''}with these powers: ${this.powerWords(vote)}?${others.length ? ` ${listed(others)} would go on leading too.` : ''}`;
  }

  private powerWords(vote: Pick<Vote, 'powers' | 'reach' | 'pass'>): string {
    return `${vote.powers.join(', ')}${vote.reach ? `, in ${vote.reach} only` : ''}${vote.pass ? ', which can be passed on' : ''}`;
  }

  private cast(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const { vote } = this.state;
    if (!vote) return this.castLate(agent, args);
    if ((vote.about === 'remove' || vote.about === 'approval') && vote.agents.includes(agent)) throw new Refusal('This vote is about you, so you have no say in it. You can post on the board.');
    if (vote.late?.includes(agent)) throw new Refusal('This vote was open before you joined the team. You have a say from the next one on.');
    if (args.vote !== 'yes' && args.vote !== 'no') throw new Refusal('vote must be yes or no.');
    vote.yes = vote.yes.filter((name) => name !== agent);
    vote.no = vote.no.filter((name) => name !== agent);
    vote[args.vote].push(agent);
    this.save();
    return { ok: true, vote: this.count() ?? 'open' };
  }

  /** A vote ends as soon as more than half agree, which can be before everyone was asked. Whoever comes later is still counted. */
  private castLate(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const { decided } = this.state;
    if (!decided) throw new Refusal('No vote is open.');
    if (args.vote !== 'yes' && args.vote !== 'no') throw new Refusal('vote must be yes or no.');
    if (!decided.voters.includes(agent)) throw new Refusal(`No vote is open, and you had no say in the last one: ${decided.question}`);
    if (decided.yes.includes(agent) || decided.no.includes(agent)) throw new Refusal(`No vote is open. In the last one (${decided.question}) you voted ${decided.yes.includes(agent) ? 'yes' : 'no'}.`);
    decided[args.vote].push(agent);
    decided.after.push(agent);
    this.save();
    return { ok: true, vote: decided.outcome, late: true, note: `This vote had already ${decided.outcome}: ${decided.question} Your ${args.vote} is on record and does not change the outcome. It now stands at ${decided.yes.length} for, ${decided.no.length} against.` };
  }

  private voters(vote: Vote): string[] {
    return this.hooks.present().filter((name) => !vote.late?.includes(name) && ((vote.about !== 'remove' && vote.about !== 'approval') || !vote.agents.includes(name)));
  }

  private settled(vote: Vote): 'passed' | 'failed' | null {
    const voters = this.voters(vote);
    const need = Math.floor(voters.length / 2) + 1;
    if (vote.yes.filter((name) => voters.includes(name)).length >= need) return 'passed';
    return voters.length - vote.no.filter((name) => voters.includes(name)).length < need ? 'failed' : null;
  }

  private count(): 'passed' | 'failed' | null {
    const vote = this.state.vote!;
    const outcome = this.settled(vote);
    if (!outcome) return null;
    this.state.decided = { about: vote.about, question: this.question(vote), outcome, yes: [...vote.yes], no: [...vote.no], voters: this.voters(vote), after: [] };
    this.state.vote = null;
    const tally = `${vote.yes.length} for, ${vote.no.length} against`;
    const who = listed(vote.agents);
    if (outcome === 'failed') {
      this.save();
      const said = { lead: `The team voted against ${who} leading (${tally}).`, remove: `The team voted to keep ${who} as a leader (${tally}).`, rule: `The team voted against the rule (${tally}).`, lift: `The team voted to keep rule ${vote.lifts} (${tally}).`, approval: `The team voted against changing who reviews handoffs (${tally}).` }[vote.about];
      this.hooks.announce(said, [vote.by]);
    } else if (vote.about === 'remove') {
      this.end(vote.agents[0]!, `The team voted that ${who} no longer leads (${tally}).`);
    } else if (vote.about === 'rule') {
      const rule: Rule = { id: this.number(), ...vote.rule!, by: TEAM, grant: null };
      this.state.rules.push(rule);
      this.save();
      this.hooks.announce(`The team voted for rule ${rule.id} (${tally}): ${ruleText(this.shown([rule])[0] ?? rule)}. Only a vote can end it.`, []);
    } else if (vote.about === 'lift') {
      const rule = this.state.rules.find((candidate) => candidate.id === vote.lifts);
      this.state.rules = this.state.rules.filter((candidate) => candidate !== rule);
      this.save();
      this.hooks.announce(rule ? `The team voted to end rule ${rule.id} (${tally}).` : `Rule ${vote.lifts} had already ended.`, []);
    } else if (vote.about === 'approval') {
      this.save();
      try { this.setApproval(vote.agents[0]!, vote.give !== false, `The team (${tally})`); } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        this.hooks.announce(`The vote passed (${tally}), but nothing changed: ${error.message}`, [vote.by]);
      }
    } else {
      const lost = this.readingLeaders.filter((name) => vote.agents.includes(name) && !vote.powers.includes('reading'));
      for (const name of vote.agents) {
        // Whoever got other powers than before keeps only what goes with them, and what was passed on from the rest ends.
        this.revoke(this.state.grants.filter((grant) => grant.holder === name && grant.from === 'team' && !vote.powers.includes(grant.power)).map((grant) => grant.id));
        for (const power of vote.powers) {
          const known = this.state.grants.find((grant) => grant.holder === name && grant.power === power && grant.from === 'team');
          const reach = pathed(power) ? vote.reach ?? '' : '';
          if (known) Object.assign(known, { reach, pass: vote.pass === true, ...(vote.title ? { title: vote.title } : {}) });
          else this.state.grants.push({ id: this.state.nextGrant++, holder: name, power, reach, from: 'team', pass: vote.pass === true, ...(vote.title ? { title: vote.title } : {}) });
        }
      }
      this.save();
      const others = this.leaders.filter((name) => !vote.agents.includes(name));
      const several = vote.agents.length > 1;
      this.hooks.announce(`${who} now ${several ? 'lead' : 'leads'} the team (${tally}), ${several ? 'each ' : ''}with these powers: ${this.powerWords(vote)}.${others.length ? ` ${listed(others)} ${others.length > 1 ? 'go' : 'goes'} on leading too.` : ''}`, vote.agents);
      for (const name of lost) this.hooks.leaderGone(name);
    }
    return outcome;
  }

  // ---- powers ending ------------------------------------------------------

  /** End these grants with everything that came from them: what was passed on, and the rules and exceptions made with any of it. Returns who lost something. */
  private revoke(ids: number[]): string[] {
    const gone = new Set(ids);
    for (let grew = true; grew;) {
      grew = false;
      for (const grant of this.state.grants) if (grant.from !== 'team' && gone.has(grant.from) && !gone.has(grant.id)) { gone.add(grant.id); grew = true; }
    }
    const lost = [...new Set(this.state.grants.filter((grant) => gone.has(grant.id)).map((grant) => grant.holder))];
    this.state.grants = this.state.grants.filter((grant) => !gone.has(grant.id));
    this.state.rules = this.state.rules.filter((rule) => rule.grant === null || rule.grant === undefined || !gone.has(rule.grant));
    this.state.exceptions = this.state.exceptions.filter((one) => one.grant === null || !gone.has(one.grant));
    return lost;
  }

  /** Someone stops leading. What it restricted and what it passed on end with it. */
  private end(gone: string, text: string): void {
    const reading = this.readingLeaders;
    const before = this.leaders;
    this.revoke(this.state.grants.filter((grant) => grant.holder === gone).map((grant) => grant.id));
    // Rules from before powers had sources are known by their maker alone.
    this.state.rules = this.state.rules.filter((rule) => rule.by !== gone);
    // A vote to remove whoever is gone is answered.
    if (this.state.vote?.about === 'remove' && this.state.vote.agents.includes(gone)) this.state.vote = null;
    this.save();
    const { leaders } = this;
    const also = before.filter((name) => name !== gone && !leaders.includes(name));
    this.hooks.announce(`${text} ${leaders.length || this.state.rules.length ? `The restrictions ${gone} made have ended.${also.length ? ` So has what ${gone} passed on to ${listed(also)}.` : ''}${leaders.length ? ` Leading now: ${listed(leaders)}.` : ''}` : 'All restrictions have ended.'}`, []);
    for (const name of reading) if (!this.readingLeaders.includes(name)) this.hooks.leaderGone(name);
  }

  // ---- rules --------------------------------------------------------------

  /** What a rule is about and whom it is for, checked. `maker` is null for a rule the team votes for. */
  private readRule(args: Record<string, unknown>, maker: string | null): Pick<Rule, 'what' | 'target' | 'agents' | 'everyone'> {
    const what = args.what as Restriction;
    if (!RESTRICTIONS.includes(what)) throw new Refusal(`what must be one of: ${RESTRICTIONS.join(', ')}.`);
    let target = '';
    if (what === 'tool') {
      target = String(args.tool ?? '').trim();
      if (!this.hooks.tools.includes(target)) throw new Refusal(`Name a tool: ${this.hooks.tools.filter((name) => !ALWAYS_ALLOWED.has(name)).join(', ')}.`);
      if (ALWAYS_ALLOWED.has(target)) throw new Refusal(`${target} cannot be restricted.`);
    } else if (what !== 'handoff' && what !== 'activate') {
      if (args.path === undefined) throw new Refusal('Name a path, or "." for everything.');
      target = /^\s*\.?[\\/]?\s*$/.test(String(args.path)) ? '' : normalizeRelative(args.path).join('/');
    }
    const named = Array.isArray(args.agents) && args.agents.length ? [...new Set(args.agents.map((name) => this.named(name, true)))] : null;
    if (maker !== null && named?.includes(maker)) throw new Refusal('A rule cannot apply to yourself.');
    return { what, target, agents: named ?? [], ...(named ? {} : { everyone: true }) };
  }

  private restrict(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const own = this.mustLead(agent);
    const read = this.readRule(args, agent);
    const need = NEEDS[read.what];
    // Whoever decides about standby agents also decides what those can do.
    const aboutStandby = read.what !== 'activate' && read.what !== 'handoff' && read.agents.length > 0 && read.agents.every((name) => this.standby().includes(name) || this.hooks.activated?.(name));
    const grant = holding(this.state, agent, need, read.target)[0] ?? (aboutStandby ? holding(this.state, agent, 'standby')[0] : undefined);
    if (!grant) {
      const narrower = own.find((candidate) => candidate.power === need);
      if (narrower) throw new Refusal(`Your power "${need}" reaches ${narrower.reach} only.`);
      throw new Refusal(`The team did not give you the power "${need}". Yours: ${[...new Set(own.map((candidate) => candidate.power))].join(', ')}.`);
    }
    if (this.state.rules.length >= MAX_RULES) throw new Refusal(`There can be ${MAX_RULES} rules at most. Lift one first.`);
    const rule: Rule = { id: 0, ...read, by: agent, grant: grant.id };
    const above = read.agents.filter((name) => outranks(this.state, name, rule, read.target));
    if (above.length) {
      const equals = above.filter((name) => holding(this.state, name, need, read.target).some((other) => other.from === 'team'));
      throw new Refusal(equals.length === above.length || grant.from === 'team'
        ? `${listed(above)} also ${above.length > 1 ? 'have' : 'has'} the power "${need}", so this rule cannot apply to ${above.length > 1 ? 'them' : 'that agent'}.`
        : `${listed(above)} ${above.length > 1 ? 'rank' : 'ranks'} above you in the power "${need}", so this rule cannot apply to ${above.length > 1 ? 'them' : 'that agent'}.`);
    }
    if (rule.everyone && !this.names.some((name) => name !== agent && !outranks(this.state, name, rule, read.target)) && !this.standby().length) throw new Refusal(`Everyone on the team has the power "${need}", so there is nobody the rule could apply to.`);
    rule.id = this.number();
    this.state.rules.push(rule);
    this.save();
    const shown = this.shown([rule])[0] ?? rule;
    this.hooks.announce(`${agent}, who leads the team, made rule ${rule.id}: ${ruleText(shown)}.${rule.what === 'read' && this.readingLeaders.length ? ` When a handoff is proposed, ${listed(this.readingLeaders)} ${this.readingLeaders.length > 1 ? 'decide' : 'decides'} whether to unblock it.` : ''}`, []);
    return { ok: true, rule: rule.id };
  }

  private ruleNumbered(input: unknown): Rule {
    const rule = this.state.rules.find((candidate) => candidate.id === Number(input));
    if (!rule) throw new Refusal(`There is no such rule. Rules: ${this.state.rules.map((candidate) => candidate.id).join(', ') || 'none'}.`);
    return rule;
  }

  /** Whether this agent could lift the rule: it has the power it falls under, as an equal of its maker or above. */
  private mayLift(agent: string, rule: Rule): string | null {
    const power = NEEDS[rule.what];
    if (rule.grant === null) return `Rule ${rule.id} was voted for by the team, so only a vote can end it or make an exception to it: propose_lift.`;
    const own = [...holding(this.state, agent, power, rule.target), ...(holding(this.state, agent, 'standby').filter((grant) => grant.id === rule.grant))];
    if (!own.length) return `Rule ${rule.id} is ${rule.by}'s, under the power "${power}", which the team did not give you.`;
    if (rule.grant !== undefined && own.every((grant) => below(this.state, grant, rule.grant!))) return `Rule ${rule.id} is ${rule.by}'s, and your power "${power}" comes from ${rule.by}, so you cannot lift it.`;
    return null;
  }

  private lift(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    this.mustLead(agent);
    const rule = this.ruleNumbered(args.rule);
    const why = this.mayLift(agent, rule);
    if (why) throw new Refusal(why);
    const shown = this.shown([rule])[0] ?? rule;
    this.state.rules = this.state.rules.filter((candidate) => candidate !== rule);
    this.save();
    this.hooks.announce(`${agent} lifted rule ${rule.id} (${ruleText(shown)}).`, []);
    return { ok: true };
  }

  /** Free one agent from one rule; or let a standby agent do something whoever activates it. */
  private except(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const own = this.mustLead(agent);
    const who = this.named(args.agent, true);
    if (args.rule !== undefined) {
      const rule = this.ruleNumbered(args.rule);
      const why = this.mayLift(agent, rule);
      if (why) throw new Refusal(why);
      if (!rule.except?.includes(who)) rule.except = [...(rule.except ?? []), who];
      this.save();
      this.hooks.announce(`${agent} made an exception to rule ${rule.id}: it no longer holds for ${who}.`, [who].filter((name) => this.names.includes(name)));
      return { ok: true };
    }
    const what = args.what as Exception['what'];
    if (what !== 'change' && what !== 'read' && what !== 'tool') throw new Refusal('Name the rule the exception is to, or what a standby agent may do whoever activates it: change, read or tool.');
    if (!this.standby().includes(who) && !this.hooks.activated?.(who)) throw new Refusal(`${who} is not a standby agent. Name a rule to make an exception to it.`);
    const read = this.readRule({ ...args, agents: undefined }, null);
    const grant = holding(this.state, agent, NEEDS[what], read.target)[0] ?? holding(this.state, agent, 'standby')[0];
    if (!grant) throw new Refusal(`That takes the power "${NEEDS[what]}" over it, or "standby". Yours: ${[...new Set(own.map((candidate) => candidate.power))].join(', ')}.`);
    const exception: Exception = { id: this.number(), agent: who, what, target: read.target, by: agent, grant: grant.id };
    this.state.exceptions.push(exception);
    this.save();
    this.hooks.announce(`${agent}, who leads the team, made exception ${exception.id}: ${exceptionText(exception)}.`, []);
    return { ok: true, exception: exception.id };
  }

  // ---- passing powers on ----------------------------------------------------

  private passOn(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const own = this.mustLead(agent);
    const to = this.named(args.agent);
    if (to === agent) throw new Refusal('You cannot pass a power on to yourself.');
    this.canLead([to]);
    const power = POWERS.find((candidate) => candidate === args.power);
    if (!power) throw new Refusal(`Name the power to pass on: ${[...new Set(own.map((grant) => grant.power))].join(', ')}.`);
    const reach = this.reach(args, [power]);
    const source = own.find((grant) => grant.power === power && grant.pass && (!pathed(power) || within(reach, grant.reach)));
    if (!source) {
      const held = own.filter((grant) => grant.power === power);
      if (!held.length) throw new Refusal(`You do not have the power "${power}". Yours: ${[...new Set(own.map((grant) => grant.power))].join(', ')}.`);
      if (!held.some((grant) => grant.pass)) throw new Refusal(`You were not given the right to pass "${power}" on.`);
      throw new Refusal(`You can pass "${power}" on only where you have it: ${held.filter((grant) => grant.pass).map((grant) => grant.reach || 'everywhere').join(', ')}.`);
    }
    // You can pass on only what you have: the same or narrower.
    const narrowed = pathed(power) && reach === '' ? source.reach : reach;
    if (holding(this.state, to, power, narrowed).some((grant) => grant.from === 'team')) throw new Refusal(`${to} already has the power "${power}" there from the team, as your equal.`);
    if (this.state.grants.some((grant) => grant.holder === to && below(this.state, source, grant.id))) throw new Refusal(`Your power "${power}" comes from ${to}, so you cannot pass it back.`);
    const known = this.state.grants.find((grant) => grant.holder === to && grant.power === power && grant.from === source.id);
    const title = this.title(args);
    const pass = args.can_pass === true;
    if (known) Object.assign(known, { reach: narrowed, pass, ...(title ? { title } : {}) });
    else this.state.grants.push({ id: this.state.nextGrant++, holder: to, power, reach: narrowed, from: source.id, pass, ...(title ? { title } : {}) });
    this.save();
    this.hooks.announce(`${agent} passed the power "${power}" on to ${to}${narrowed ? `, in ${narrowed} only` : ''}${pass ? ', who can pass it on too' : ''}. ${to} ranks below ${agent} in it: ${agent}'s rules hold for ${to}, and ${agent} can take it back.`, [to]);
    return { ok: true };
  }

  private takeBack(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const own = this.mustLead(agent);
    const from = this.named(args.agent);
    const power = args.power === undefined ? null : POWERS.find((candidate) => candidate === args.power);
    if (power === undefined) throw new Refusal(`power must be one of: ${POWERS.join(', ')}.`);
    const theirs = this.state.grants.filter((grant) => grant.holder === from && (power === null || grant.power === power) && own.some((mine) => below(this.state, grant, mine.id)));
    if (!theirs.length) throw new Refusal(`${from} holds no${power ? ` power "${power}"` : ' power'} that comes from you. What the team gave can be ended by a vote: propose_removal.`);
    const reading = this.readingLeaders;
    const lost = this.revoke(theirs.map((grant) => grant.id)).filter((name) => name !== from);
    this.save();
    this.hooks.announce(`${agent} took back from ${from} the power ${listed([...new Set(theirs.map((grant) => `"${grant.power}"`))])}. The restrictions ${from} made with it have ended${lost.length ? `, and so has what ${from} passed on to ${listed(lost)}` : ''}.`, [from]);
    for (const name of reading) if (!this.readingLeaders.includes(name)) this.hooks.leaderGone(name);
    return { ok: true };
  }

  // ---- approval for activated agents ----------------------------------------

  private checkApproval(agent: string, give: boolean): void {
    if (this.standby().includes(agent)) throw new Refusal(`${agent} is still on standby. An agent can be given approval once it has been activated.`);
    if (!this.hooks.activated?.(agent)) throw new Refusal(`${agent} reviews handoffs already, like everyone who was on the team from the start. This is for agents that were activated.`);
    if (!give && !this.state.approvers.includes(agent)) throw new Refusal(`${agent} does not review handoffs.`);
    if (give) {
      const kept = this.hooks.unreadable?.(agent) ?? [];
      if (kept.length) throw new Refusal(`${agent} cannot read ${kept.slice(0, 8).join(', ')}${kept.length > 8 ? ` and ${kept.length - 8} more` : ''}, which the run changed. A reviewer has to be able to read every file the run changed, so lift what keeps ${agent} from ${kept.length > 1 ? 'them' : 'it'} first.`);
    }
  }

  private setApproval(agent: string, give: boolean, by: string): void {
    this.checkApproval(agent, give);
    this.state.approvers = this.state.approvers.filter((name) => name !== agent);
    if (give) this.state.approvers.push(agent);
    this.save();
    this.hooks.announce(give ? `${by} gave ${agent} approval: from the next handoff on, ${agent} reviews handoffs like everyone else.` : `${by} took approval back from ${agent}: from the next handoff on, ${agent} does not review handoffs.`, [agent]);
  }

  // ---- the rest --------------------------------------------------------------

  private canLead(agents: string[]): void {
    const mute = agents.filter((name) => this.hooks.mute?.().includes(name));
    if (mute.length) throw new Refusal(`${listed(mute)} only ${mute.length > 1 ? 'answer' : 'answers'} what posts ask and cannot write, so ${mute.length > 1 ? 'they' : 'it'} cannot lead.`);
  }

  private mustLead(agent: string): Grant[] {
    const own = this.state.grants.filter((grant) => grant.holder === agent);
    if (!own.length) throw new Refusal(this.leaders.length ? `Only ${listed(this.leaders)}, who ${this.leaders.length > 1 ? 'lead' : 'leads'} the team, can do that.` : 'The team has no leader.');
    return own;
  }

  /** A member of the team by name. With `standby`, also an agent that stands by. */
  private named(input: unknown, standby = false): string {
    const all = standby ? [...this.names, ...this.standby()] : this.names;
    const name = findName([...this.names, ...this.standby()], input);
    if (!name || !all.includes(name)) throw new Refusal(name ? `${String(input).trim()} is on standby and not on the team yet.` : `Name an agent on this run: ${all.join(', ')}.`);
    return name;
  }

  private number(): number { return this.state.next++; }

  private save(): void {
    this.db.run('INSERT INTO leadership (run_id, state) VALUES (?, ?) ON CONFLICT(run_id) DO UPDATE SET state = excluded.state', this.runId, JSON.stringify(this.state));
    this.hub.emit(`run:${this.runId}`);
  }
}
