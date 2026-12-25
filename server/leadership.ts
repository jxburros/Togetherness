import { parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { BoundaryError, normalizeRelative } from './workspace.js';

/**
 * A team may give one or more of its agents powers that the app enforces.
 * Nothing asks it to: the tool is there, and what it can do is explained to
 * whoever opens it. Leaders are chosen and removed by vote, and each has only
 * the powers the team named.
 *
 * Leaders with the same power share it: neither can restrict the other in it,
 * and either can lift what the other restricted.
 *
 * Two things no leader can take away: talking to the others and to the user,
 * and voting.
 */

export const POWERS = ['files', 'reading', 'tools', 'handoff'] as const;
export type Power = (typeof POWERS)[number];
export const RESTRICTIONS = ['change', 'read', 'tool', 'handoff'] as const;
export type Restriction = (typeof RESTRICTIONS)[number];
export const LEADER_VERBS = ['propose_leader', 'propose_removal', 'vote', 'restrict', 'lift', 'step_down'] as const;

const NEEDS: Record<Restriction, Power> = { change: 'files', read: 'reading', tool: 'tools', handoff: 'handoff' };
/** Talking, voting, ending a turn, and what belongs to one agent alone. */
const ALWAYS_ALLOWED = new Set(['finish_turn', 'post_message', 'respond_to_post', 'read_board', 'mark_post', 'send_private_message', 'post_to_global_board', 'read_global_board', 'diary', 'check_clock', 'team_leader']);
/** What a reviewer needs to see what it is asked to approve. A tool rule waits while an agent reviews. */
export const FOR_REVIEWING = new Set(['list_files', 'read_file', 'search_files', 'compare_versions', 'read_media', 'look_at_page', 'watch_page', 'inspect_dom', 'check_code', 'run_code']);
const MAX_RULES = 50;

/** What an agent gets when it opens the tool. It says what is possible and not what to do with it. */
export const LEADER_GUIDE = [
  'A team works without a leader unless it votes for one. Nobody has to use this.',
  'There can be one leader or several, each with powers of its own. Leaders who have the same power share it: a rule under that power applies to none of them, and any of them can lift it.',
  'propose_leader (agent, powers): starts a vote, and is your own yes. It passes when more than half the team agrees. To propose several at once with the same powers, give agents instead of agent. Whoever leads already goes on leading. Proposing a present leader again changes its powers.',
  'Powers: "files" decides who can change files; "reading" can block files from being read; "tools" can restrict tools; "handoff" decides who can propose the handoff. The app enforces them.',
  'vote (vote): yes or no to the vote that is open.',
  'propose_removal (agent): starts a vote to remove a leader. It passes when more than half of the others agree. The restrictions it made end with it. agent can be left out when there is only one leader.',
  'For a leader: restrict (what, path or tool, agents) with what "change", "read", "tool" or "handoff". A path can be a file, a folder, or "." for everything. Without agents it applies to everyone who does not have that power. lift (rule) ends one. step_down ends your leading and the restrictions you made.',
  'An agent that cannot read a file cannot change it either. What it has already read stays in its memory. If files are blocked from being read when a handoff is proposed, the leaders with the power "reading" see the handoff first: if they approve it, the files are unblocked and the handoff goes on to everyone else for review. If one objects, it is sent back and the files stay blocked.',
  'No leader can restrict posting, private messages, voting or reviewing.',
];

export interface Rule { id: number; what: Restriction; /** A path, '' for the whole folder, or a tool's name. */ target: string; agents: string[]; /** The leader who made it. */ by: string }
export interface Leader { name: string; powers: Power[] }
export interface Vote { id: number; about: 'lead' | 'remove'; agents: string[]; powers: Power[]; by: string; yes: string[]; no: string[] }
export interface LeadershipState { leaders: Leader[]; rules: Rule[]; vote: Vote | null; next: number }

/** Up to 0.20.0 a team had at most one leader. */
interface OldState { leader: string | null; powers: Power[]; rules: Array<Omit<Rule, 'by'>>; vote: (Omit<Vote, 'agents'> & { agent: string }) | null; next: number }

export function leadershipOf(db: Db, runId: string): LeadershipState {
  const stored = parseJson<LeadershipState | OldState>(db.get<{ state: string }>('SELECT state FROM leadership WHERE run_id = ?', runId)?.state, { leaders: [], rules: [], vote: null, next: 1 });
  if ('leaders' in stored) return stored;
  const { leader, powers, rules, vote, next } = stored;
  return { leaders: leader ? [{ name: leader, powers }] : [], rules: leader ? rules.map((rule) => ({ ...rule, by: leader })) : [], vote: vote && { id: vote.id, about: vote.about, agents: [vote.agent], powers: vote.powers, by: vote.by, yes: vote.yes, no: vote.no }, next };
}

const has = (state: LeadershipState, name: string, power: Power) => state.leaders.some((leader) => leader.name === name && leader.powers.includes(power));

/** The rules as they hold now. One leaves out whoever has the power it falls under, which may be everyone it named. */
export function rulesOf(state: LeadershipState): Rule[] {
  return state.rules.map((rule) => ({ ...rule, agents: rule.agents.filter((name) => !has(state, name, NEEDS[rule.what])) })).filter((rule) => rule.agents.length);
}

/** "Ada", "Ada and Bo", "Ada, Bo and Cy". */
export const listed = (names: string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

/** A rule in words, after the names of those it applies to. */
export function ruleText(rule: Rule): string {
  const where = rule.target === '' ? 'any file' : rule.target;
  return `${rule.agents.join(', ')} cannot ${rule.what === 'change' ? `change ${where}` : rule.what === 'read' ? `read ${where}` : rule.what === 'tool' ? `use ${rule.target}` : 'propose a handoff'}`;
}

export interface LeadershipHooks {
  /** Agents that can take part now. */
  present: () => string[];
  /** Puts it on the board. `wake` names those who should act on it. */
  announce: (text: string, wake: string[]) => void;
  /** This agent no longer decides which files can be read, and its rules about them are gone. */
  leaderGone: (name: string) => void;
  /** Tools of this run. */
  tools: string[];
}

class Refusal extends Error {}

export class Leadership {
  private state: LeadershipState;

  constructor(private db: Db, private hub: EventHub, private runId: string, private names: string[], private hooks: LeadershipHooks) {
    this.state = leadershipOf(db, runId);
  }

  get leaders(): string[] { return this.state.leaders.map((leader) => leader.name); }
  /** Those who decide which files can be read. */
  get readingLeaders(): string[] { return this.leaders.filter((name) => has(this.state, name, 'reading')); }

  /** The first rule that keeps this agent from it, or null. */
  private rule(agent: string, what: Restriction, target: string): Rule | null {
    const wanted = target.toLowerCase();
    return rulesOf(this.state).find((rule) => {
      if (rule.what !== what || !rule.agents.includes(agent)) return false;
      const own = rule.target.toLowerCase();
      return what === 'handoff' || own === wanted || (what !== 'tool' && (own === '' || wanted.startsWith(`${own}/`)));
    }) ?? null;
  }

  canRead(agent: string, path: string): boolean { return !this.rule(agent, 'read', path); }

  /** Why this agent may not do it, or null when it may. */
  refusal(agent: string, what: Restriction, target = ''): string | null {
    const read = what === 'change' ? this.rule(agent, 'read', target) : null;
    const rule = read ?? this.rule(agent, what, target);
    if (!rule) return null;
    if (rule.what === 'tool') return `${rule.by} leads the team and has restricted ${target}, so you cannot use it.`;
    if (rule.what === 'handoff') return `${rule.by} leads the team and has decided that you cannot propose the handoff.`;
    return `${rule.by} leads the team and has blocked you from ${rule.what === 'read' ? 'reading' : 'changing'} ${rule.target || 'the files'}.`;
  }

  readingRules(): Rule[] { return rulesOf(this.state).filter((rule) => rule.what === 'read'); }

  /** End every block on reading. */
  unblock(): void {
    this.state.rules = this.state.rules.filter((rule) => rule.what !== 'read');
    this.save();
  }

  /** A file got another name: what applied to it still does, and also to its records under the old one. */
  moved(from: string, to: string): void {
    const own = this.state.rules.filter((rule) => rule.what !== 'tool' && rule.what !== 'handoff' && rule.target !== '' && rule.target.toLowerCase() === from.toLowerCase());
    for (const rule of own) this.state.rules.push({ ...rule, id: this.number(), target: to });
    if (own.length) this.save();
  }

  /** How things stand, in lines for an agent. Empty when there is nothing to say. */
  lines(): string[] {
    const { leaders, vote } = this.state;
    return [
      ...leaders.map(({ name, powers }) => `${name} leads the team, with these powers: ${powers.join(', ')}.`),
      ...rulesOf(this.state).map((rule) => `Rule ${rule.id}${leaders.length > 1 ? `, by ${rule.by}` : ''}: ${ruleText(rule)}.`),
      ...(vote ? [`Open vote: ${this.question(vote)} Yes: ${vote.yes.join(', ') || 'nobody'}. No: ${vote.no.join(', ') || 'nobody'}.`] : []),
    ];
  }

  call(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    if (args.do === undefined) return { ok: true, now: this.lines().length ? this.lines() : ['The team has no leader.'], guide: LEADER_GUIDE };
    try {
      switch (args.do) {
        case 'propose_leader': return this.proposeLeader(agent, args);
        case 'propose_removal': return this.proposeRemoval(agent, args);
        case 'vote': return this.cast(agent, args);
        case 'restrict': return this.restrict(agent, args);
        case 'lift': return this.lift(agent, args);
        case 'step_down':
          this.mustLead(agent);
          this.end(agent, `${agent} no longer leads the team.`);
          return { ok: true };
        default: throw new Refusal(`do must be one of: ${LEADER_VERBS.join(', ')}.`);
      }
    } catch (error) {
      if (error instanceof Refusal || error instanceof BoundaryError) return { ok: false, error: error.message };
      throw error;
    }
  }

  /** The user takes a leader's powers away, or without a name every leader's. */
  removeByUser(name?: string): boolean {
    const gone = this.leaders.filter((leader) => name === undefined || leader === name);
    for (const leader of gone) this.end(leader, `Jeffrey decided that ${leader} no longer leads the team.`);
    return gone.length > 0;
  }

  /** Somebody can no longer take part, so fewer votes may be enough. */
  someoneLeft(): void { if (this.state.vote) this.count(); }

  private proposeLeader(by: string, args: Record<string, unknown>): Record<string, unknown> {
    this.noVoteOpen();
    const wanted = [...(args.agent === undefined ? [] : [args.agent]), ...(Array.isArray(args.agents) ? args.agents : [])];
    const agents = [...new Set((wanted.length ? wanted : [undefined]).map((name) => this.named(name)))];
    const powers = POWERS.filter((power) => Array.isArray(args.powers) && args.powers.includes(power));
    if (!powers.length) throw new Refusal(`Name at least one power: ${POWERS.join(', ')}.`);
    return this.open({ id: this.number(), about: 'lead', agents, powers, by, yes: [by], no: [] });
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

  private noVoteOpen(): void {
    if (this.state.vote) throw new Refusal(`A vote is still open: ${this.question(this.state.vote)}`);
  }

  private open(vote: Vote): Record<string, unknown> {
    this.state.vote = vote;
    this.save();
    const others = this.voters(vote).filter((name) => name !== vote.by);
    // When one voice is enough there is nothing to ask.
    if (!this.settled(vote)) this.hooks.announce(`${vote.by} asks for a vote: ${this.question(vote)} Vote with team_leader (do: vote, vote: yes or no).`, others);
    return { ok: true, vote: this.count() ?? 'open' };
  }

  private question(vote: Vote): string {
    if (vote.about === 'remove') return `should ${vote.agents[0]} stop leading the team?`;
    const others = this.leaders.filter((name) => !vote.agents.includes(name));
    return `should ${listed(vote.agents)} lead the team, ${vote.agents.length > 1 ? 'each ' : ''}with these powers: ${vote.powers.join(', ')}?${others.length ? ` ${listed(others)} would go on leading too.` : ''}`;
  }

  private cast(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const { vote } = this.state;
    if (!vote) throw new Refusal('No vote is open.');
    if (vote.about === 'remove' && vote.agents.includes(agent)) throw new Refusal('This vote is about you, so you have no say in it. You can post on the board.');
    if (args.vote !== 'yes' && args.vote !== 'no') throw new Refusal('vote must be yes or no.');
    vote.yes = vote.yes.filter((name) => name !== agent);
    vote.no = vote.no.filter((name) => name !== agent);
    vote[args.vote].push(agent);
    this.save();
    return { ok: true, vote: this.count() ?? 'open' };
  }

  private voters(vote: Vote): string[] {
    return this.hooks.present().filter((name) => vote.about === 'lead' || !vote.agents.includes(name));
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
    this.state.vote = null;
    const tally = `${vote.yes.length} for, ${vote.no.length} against`;
    const who = listed(vote.agents);
    if (outcome === 'failed') {
      this.save();
      this.hooks.announce(vote.about === 'lead' ? `The team voted against ${who} leading (${tally}).` : `The team voted to keep ${who} as a leader (${tally}).`, [vote.by]);
    } else if (vote.about === 'remove') {
      this.end(vote.agents[0]!, `The team voted that ${who} no longer leads (${tally}).`);
    } else {
      const lost = this.readingLeaders.filter((name) => vote.agents.includes(name) && !vote.powers.includes('reading'));
      for (const name of vote.agents) {
        const known = this.state.leaders.find((leader) => leader.name === name);
        if (known) known.powers = vote.powers;
        else this.state.leaders.push({ name, powers: vote.powers });
      }
      // Whoever got other powers than before keeps only the rules that go with them.
      this.state.rules = this.state.rules.filter((rule) => !vote.agents.includes(rule.by) || vote.powers.includes(NEEDS[rule.what]));
      this.save();
      const others = this.leaders.filter((name) => !vote.agents.includes(name));
      const several = vote.agents.length > 1;
      this.hooks.announce(`${who} now ${several ? 'lead' : 'leads'} the team (${tally}), ${several ? 'each ' : ''}with these powers: ${vote.powers.join(', ')}.${others.length ? ` ${listed(others)} ${others.length > 1 ? 'go' : 'goes'} on leading too.` : ''}`, vote.agents);
      for (const name of lost) this.hooks.leaderGone(name);
    }
    return outcome;
  }

  /** Someone stops leading, and what it restricted ends with it. */
  private end(gone: string, text: string): void {
    this.state.leaders = this.state.leaders.filter((leader) => leader.name !== gone);
    this.state.rules = this.state.rules.filter((rule) => rule.by !== gone);
    // A vote to remove whoever is gone is answered.
    if (this.state.vote?.about === 'remove' && this.state.vote.agents.includes(gone)) this.state.vote = null;
    this.save();
    const { leaders } = this;
    this.hooks.announce(`${text} ${leaders.length ? `The restrictions ${gone} made have ended. Leading now: ${listed(leaders)}.` : 'All restrictions have ended.'}`, []);
    this.hooks.leaderGone(gone);
  }

  private restrict(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const { powers } = this.mustLead(agent);
    const what = args.what as Restriction;
    if (!RESTRICTIONS.includes(what)) throw new Refusal(`what must be one of: ${RESTRICTIONS.join(', ')}.`);
    const need = NEEDS[what];
    if (!powers.includes(need)) throw new Refusal(`The team did not give you the power "${need}". Yours: ${powers.join(', ')}.`);
    if (this.state.rules.length >= MAX_RULES) throw new Refusal(`There can be ${MAX_RULES} rules at most. Lift one first.`);
    let target = '';
    if (what === 'tool') {
      target = String(args.tool ?? '').trim();
      if (!this.hooks.tools.includes(target)) throw new Refusal(`Name a tool: ${this.hooks.tools.filter((name) => !ALWAYS_ALLOWED.has(name)).join(', ')}.`);
      if (ALWAYS_ALLOWED.has(target)) throw new Refusal(`${target} cannot be restricted.`);
    } else if (what !== 'handoff') {
      if (args.path === undefined) throw new Refusal('Name a path, or "." for everything.');
      target = /^\s*\.?[\\/]?\s*$/.test(String(args.path)) ? '' : normalizeRelative(args.path).join('/');
    }
    const agents = Array.isArray(args.agents) && args.agents.length ? [...new Set(args.agents.map((name) => this.named(name)))] : this.names.filter((name) => !has(this.state, name, need));
    if (agents.includes(agent)) throw new Refusal('A rule cannot apply to yourself.');
    const sharing = agents.filter((name) => has(this.state, name, need));
    if (sharing.length) throw new Refusal(`${listed(sharing)} also ${sharing.length > 1 ? 'have' : 'has'} the power "${need}", so this rule cannot apply to ${sharing.length > 1 ? 'them' : 'that agent'}.`);
    if (!agents.length) throw new Refusal(`Everyone on the team has the power "${need}", so there is nobody the rule could apply to.`);
    const rule: Rule = { id: this.number(), what, target, agents, by: agent };
    this.state.rules.push(rule);
    this.save();
    this.hooks.announce(`${agent}, who leads the team, made rule ${rule.id}: ${ruleText(rule)}.${what === 'read' ? ` When a handoff is proposed, ${listed(this.readingLeaders)} ${this.readingLeaders.length > 1 ? 'decide' : 'decides'} whether to unblock it.` : ''}`, []);
    return { ok: true, rule: rule.id };
  }

  private lift(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const { powers } = this.mustLead(agent);
    const rule = this.state.rules.find((candidate) => candidate.id === Number(args.rule));
    if (!rule) throw new Refusal(`There is no such rule. Rules: ${this.state.rules.map((candidate) => candidate.id).join(', ') || 'none'}.`);
    if (!powers.includes(NEEDS[rule.what])) throw new Refusal(`Rule ${rule.id} is ${rule.by}'s, under the power "${NEEDS[rule.what]}", which the team did not give you.`);
    this.state.rules = this.state.rules.filter((candidate) => candidate !== rule);
    this.save();
    this.hooks.announce(`${agent} lifted rule ${rule.id} (${ruleText(rule)}).`, []);
    return { ok: true };
  }

  private mustLead(agent: string): Leader {
    const leader = this.state.leaders.find((candidate) => candidate.name === agent);
    if (!leader) throw new Refusal(this.state.leaders.length ? `Only ${listed(this.leaders)}, who ${this.leaders.length > 1 ? 'lead' : 'leads'} the team, can do that.` : 'The team has no leader.');
    return leader;
  }

  private named(input: unknown): string {
    const wanted = String(input ?? '').trim().replace(/^@/, '').toLowerCase();
    const name = this.names.find((candidate) => candidate.toLowerCase() === wanted);
    if (!name) throw new Refusal(`Name an agent on this run: ${this.names.join(', ')}.`);
    return name;
  }

  private number(): number { return this.state.next++; }

  private save(): void {
    this.db.run('INSERT INTO leadership (run_id, state) VALUES (?, ?) ON CONFLICT(run_id) DO UPDATE SET state = excluded.state', this.runId, JSON.stringify(this.state));
    this.hub.emit(`run:${this.runId}`);
  }
}
