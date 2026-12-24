import { parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { BoundaryError, normalizeRelative } from './workspace.js';

/**
 * A team may give one of its agents powers that the app enforces. Nothing asks
 * it to: the tool is there, and what it can do is explained to whoever opens
 * it. A leader is chosen and removed by vote, and has only the powers the team
 * named.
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
  'propose_leader (agent, powers): starts a vote, and is your own yes. It passes when more than half the team agrees. Proposing the present leader again changes its powers.',
  'Powers: "files" decides who can change files; "reading" can block files from being read; "tools" can restrict tools; "handoff" decides who can propose the handoff. The app enforces them.',
  'vote (vote): yes or no to the vote that is open.',
  'propose_removal: starts a vote to remove the leader. It passes when more than half of the others agree. The restrictions end with it.',
  'For the leader: restrict (what, path or tool, agents) with what "change", "read", "tool" or "handoff". A path can be a file, a folder, or "." for everything. Without agents it applies to everyone but the leader. lift (rule) ends one. step_down ends them all.',
  'An agent that cannot read a file cannot change it either. What it has already read stays in its memory. If files are blocked from being read when a handoff is proposed, the leader sees the handoff first: approving it unblocks the files and passes the handoff on to everyone else for review, objecting sends it back and keeps them blocked.',
  'No leader can restrict posting, private messages, voting or reviewing.',
];

export interface Rule { id: number; what: Restriction; /** A path, '' for the whole folder, or a tool's name. */ target: string; agents: string[] }
export interface Vote { id: number; about: 'lead' | 'remove'; agent: string; powers: Power[]; by: string; yes: string[]; no: string[] }
export interface LeadershipState { leader: string | null; powers: Power[]; rules: Rule[]; vote: Vote | null; next: number }

const NOTHING: LeadershipState = { leader: null, powers: [], rules: [], vote: null, next: 1 };

export function leadershipOf(db: Db, runId: string): LeadershipState {
  return parseJson<LeadershipState>(db.get<{ state: string }>('SELECT state FROM leadership WHERE run_id = ?', runId)?.state, structuredClone(NOTHING));
}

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
  /** This agent no longer leads, and its rules are gone. */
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

  get leader(): string | null { return this.state.leader; }

  /** The first rule that keeps this agent from it, or null. */
  private rule(agent: string, what: Restriction, target: string): Rule | null {
    const wanted = target.toLowerCase();
    return this.state.rules.find((rule) => {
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
    const { leader } = this.state;
    if (rule.what === 'tool') return `${leader} leads the team and has restricted ${target}, so you cannot use it.`;
    if (rule.what === 'handoff') return `${leader} leads the team and has decided that you cannot propose the handoff.`;
    return `${leader} leads the team and has blocked you from ${rule.what === 'read' ? 'reading' : 'changing'} ${rule.target || 'the files'}.`;
  }

  readingRules(): Rule[] { return this.state.rules.filter((rule) => rule.what === 'read'); }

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
    const { leader, powers, rules, vote } = this.state;
    return [
      ...(leader ? [`${leader} leads the team, with these powers: ${powers.join(', ')}.`] : []),
      ...rules.map((rule) => `Rule ${rule.id}: ${ruleText(rule)}.`),
      ...(vote ? [`Open vote: ${this.question(vote)} Yes: ${vote.yes.join(', ') || 'nobody'}. No: ${vote.no.join(', ') || 'nobody'}.`] : []),
    ];
  }

  call(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    if (args.do === undefined) return { ok: true, now: this.lines().length ? this.lines() : ['The team has no leader.'], guide: LEADER_GUIDE };
    try {
      switch (args.do) {
        case 'propose_leader': return this.proposeLeader(agent, args);
        case 'propose_removal': return this.proposeRemoval(agent);
        case 'vote': return this.cast(agent, args);
        case 'restrict': return this.restrict(agent, args);
        case 'lift': return this.lift(agent, args);
        case 'step_down':
          this.mustLead(agent);
          this.end(`${agent} no longer leads the team. All restrictions have ended.`);
          return { ok: true };
        default: throw new Refusal(`do must be one of: ${LEADER_VERBS.join(', ')}.`);
      }
    } catch (error) {
      if (error instanceof Refusal || error instanceof BoundaryError) return { ok: false, error: error.message };
      throw error;
    }
  }

  /** The user takes the leader's powers away. */
  removeByUser(): boolean {
    if (!this.state.leader) return false;
    this.end(`Jeffrey decided that ${this.state.leader} no longer leads the team. All restrictions have ended.`);
    return true;
  }

  /** Somebody can no longer take part, so fewer votes may be enough. */
  someoneLeft(): void { if (this.state.vote) this.count(); }

  private proposeLeader(by: string, args: Record<string, unknown>): Record<string, unknown> {
    this.noVoteOpen();
    const agent = this.named(args.agent);
    const powers = POWERS.filter((power) => Array.isArray(args.powers) && args.powers.includes(power));
    if (!powers.length) throw new Refusal(`Name at least one power: ${POWERS.join(', ')}.`);
    return this.open({ id: this.number(), about: 'lead', agent, powers, by, yes: [by], no: [] });
  }

  private proposeRemoval(by: string): Record<string, unknown> {
    this.noVoteOpen();
    const { leader } = this.state;
    if (!leader) throw new Refusal('The team has no leader.');
    if (leader === by) throw new Refusal('You lead the team. Use step_down.');
    return this.open({ id: this.number(), about: 'remove', agent: leader, powers: [], by, yes: [by], no: [] });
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
    return vote.about === 'lead' ? `should ${vote.agent} lead the team, with these powers: ${vote.powers.join(', ')}?` : `should ${vote.agent} stop leading the team?`;
  }

  private cast(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    const { vote } = this.state;
    if (!vote) throw new Refusal('No vote is open.');
    if (vote.about === 'remove' && vote.agent === agent) throw new Refusal('This vote is about you, so you have no say in it. You can post on the board.');
    if (args.vote !== 'yes' && args.vote !== 'no') throw new Refusal('vote must be yes or no.');
    vote.yes = vote.yes.filter((name) => name !== agent);
    vote.no = vote.no.filter((name) => name !== agent);
    vote[args.vote].push(agent);
    this.save();
    return { ok: true, vote: this.count() ?? 'open' };
  }

  private voters(vote: Vote): string[] {
    return this.hooks.present().filter((name) => vote.about === 'lead' || name !== vote.agent);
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
    if (outcome === 'failed') {
      this.save();
      this.hooks.announce(vote.about === 'lead' ? `The team voted against ${vote.agent} leading (${tally}).` : `The team voted to keep ${vote.agent} as its leader (${tally}).`, [vote.by]);
    } else if (vote.about === 'remove') {
      this.end(`The team voted that ${vote.agent} no longer leads (${tally}). All restrictions have ended.`);
    } else {
      const before = this.state.leader;
      const same = before === vote.agent;
      this.state.leader = vote.agent;
      this.state.powers = vote.powers;
      this.state.rules = same ? this.state.rules.filter((rule) => vote.powers.includes(NEEDS[rule.what])) : [];
      this.save();
      this.hooks.announce(`${vote.agent} now leads the team (${tally}), with these powers: ${vote.powers.join(', ')}.${before && !same ? ` ${before}'s restrictions have ended.` : ''}`, [vote.agent]);
      if (before && !same) this.hooks.leaderGone(before);
    }
    return outcome;
  }

  private end(text: string): void {
    const gone = this.state.leader!;
    Object.assign(this.state, { leader: null, powers: [], rules: [] });
    // A vote to remove whoever is gone is answered.
    if (this.state.vote?.about === 'remove') this.state.vote = null;
    this.save();
    this.hooks.announce(text, []);
    this.hooks.leaderGone(gone);
  }

  private restrict(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    this.mustLead(agent);
    const what = args.what as Restriction;
    if (!RESTRICTIONS.includes(what)) throw new Refusal(`what must be one of: ${RESTRICTIONS.join(', ')}.`);
    if (!this.state.powers.includes(NEEDS[what])) throw new Refusal(`The team did not give you the power "${NEEDS[what]}". Yours: ${this.state.powers.join(', ')}.`);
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
    const agents = Array.isArray(args.agents) && args.agents.length ? [...new Set(args.agents.map((name) => this.named(name)))] : this.names.filter((name) => name !== agent);
    if (agents.includes(agent)) throw new Refusal('A rule cannot apply to yourself.');
    const rule: Rule = { id: this.number(), what, target, agents };
    this.state.rules.push(rule);
    this.save();
    this.hooks.announce(`${agent}, who leads the team, made rule ${rule.id}: ${ruleText(rule)}.${what === 'read' ? ` When a handoff is proposed, ${agent} decides whether to unblock it.` : ''}`, []);
    return { ok: true, rule: rule.id };
  }

  private lift(agent: string, args: Record<string, unknown>): Record<string, unknown> {
    this.mustLead(agent);
    const rule = this.state.rules.find((candidate) => candidate.id === Number(args.rule));
    if (!rule) throw new Refusal(`There is no such rule. Rules: ${this.state.rules.map((candidate) => candidate.id).join(', ') || 'none'}.`);
    this.state.rules = this.state.rules.filter((candidate) => candidate !== rule);
    this.save();
    this.hooks.announce(`${agent} lifted rule ${rule.id} (${ruleText(rule)}).`, []);
    return { ok: true };
  }

  private mustLead(agent: string): void {
    if (this.state.leader !== agent) throw new Refusal(this.state.leader ? `Only ${this.state.leader}, who leads the team, can do that.` : 'The team has no leader.');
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
