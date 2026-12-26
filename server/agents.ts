import { awards, badgeCounts } from './badges.js';
import { cleanCapabilities, storedCapabilities } from './capabilities.js';
import { newId, parseJson, type Db } from './db.js';
import type { EventHub } from './events.js';
import { agentTotals } from './history.js';
import { nextLook, prunePictures, savePicture } from './pictures.js';
import { InputError, type Providers } from './providers.js';
import { setTags, tagsByAgent } from './tags.js';
import { readSettings, settingsWords, storedSettings } from './model-settings.js';

/**
 * Agents as the user keeps them. One agent is meant to be one steady
 * individual: once it has made a model call in a run, its name, model,
 * instructions and corrected capabilities are locked, so that a change in what
 * it does can be traced to a change in the app, the run or the team. Changing
 * any of them takes a deliberate step, which is marked in its timeline.
 *
 * A profile (a description and skills) is what the user has seen the agent do.
 * Only the user writes it. A run may show it to agents; nothing else here is
 * ever given to a model.
 */

export const LEVELS = ['weak', 'capable', 'strong', 'excellent'] as const;
export type Level = (typeof LEVELS)[number];
export const LEVEL_WORDS: Record<Level, string> = { weak: 'Weak', capable: 'Capable', strong: 'Strong', excellent: 'Excellent' };

export interface Skill { name: string; level: Level | null; remark: string; /** Copied from the agent this one succeeds, and not confirmed. */ inherited: boolean }

/** What a run may show of an agent: only what the user has confirmed, and only skills with a level. */
export interface ShownProfile { description: string; skills: Array<{ name: string; level: Level; remark: string }> }
export const NO_PROFILE: ShownProfile = { description: '', skills: [] };

export const storedProfile = (text: unknown): ShownProfile => {
  const stored = parseJson<Partial<ShownProfile> | null>(text, null);
  return { description: typeof stored?.description === 'string' ? stored.description : '', skills: Array.isArray(stored?.skills) ? stored.skills.filter((skill) => LEVELS.includes(skill?.level)) : [] };
};

/** A profile in the words agents are given: no source, and nothing for a part that is empty. */
export function profileLines(profile: ShownProfile, show: { description: boolean; skills: boolean }): string[] {
  return [
    ...(show.description && profile.description.trim() ? [`Description: ${profile.description.trim()}`] : []),
    ...(show.skills && profile.skills.length ? [`Skills: ${profile.skills.map((skill) => `${skill.name}: ${LEVEL_WORDS[skill.level]}${skill.remark ? ` (${skill.remark})` : ''}`).join('. ')}.`] : []),
  ];
}

const MAX_DESCRIPTION_CHARS = 2000;
const MAX_SKILLS = 30;
const MAX_SKILL_CHARS = 60;
const MAX_REMARK_CHARS = 200;
const MAX_REASON_CHARS = 1000;
const MAX_MARK_CHARS = 300;

export type ChangeKind = 'change' | 'correction' | 'profile' | 'moved' | 'sunset' | 'successor' | 'note';
export interface Change { field: string; before: string; after: string }
export interface Mark { id: number; at: number; kind: ChangeKind; heavy: boolean; what: Change[]; reason: string; version: number | null; runId: string | null }

interface AgentRow {
  id: string; name: string; connection_id: string; model: string; instructions: string; look: number; picture: string | null; capabilities: string | null; created_at: number; deleted_at: number | null;
  starred: number; archived_at: number | null; description: string; description_inherited: number; locked_at: number | null; version: number; sunset_at: number | null; succeeds: string | null; may_move: number;
  lead_connection_id: string | null; lead_model: string | null; settings: string | null; kind: string | null;
}

interface SkillRow { name: string; level: Level | null; remark: string; inherited: number }

/** The fields that make an agent who it is. They are what a lock holds. */
const LOCKED: Record<string, string> = { name: 'Name', model: 'Model', instructions: 'Instructions', capabilities: 'Corrections to its capabilities', lead: 'The decision model that leads it', settings: 'Options of its model', kind: 'What it is for' };

const ROMAN = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII', 'XIII', 'XIV', 'XV', 'XVI', 'XVII', 'XVIII', 'XIX', 'XX'];

export class Agents {
  constructor(private db: Db, private hub: EventHub, private providers: Providers) {}

  private row(id: string, deleted = false): AgentRow {
    const row = this.db.get<AgentRow>('SELECT * FROM agents WHERE id = ?', id);
    if (!row || (row.deleted_at !== null && !deleted)) throw new InputError('Unknown agent.');
    return row;
  }

  skills(id: string): Skill[] {
    return this.db.all<SkillRow>('SELECT name, level, remark, inherited FROM agent_skills WHERE agent_id = ? ORDER BY position, id', id)
      .map((row) => ({ name: row.name, level: LEVELS.includes(row.level as Level) ? row.level : null, remark: row.remark, inherited: row.inherited === 1 }));
  }

  /** What a run would show of this agent, as it is now. */
  shown(id: string): ShownProfile {
    const row = this.db.get<Pick<AgentRow, 'description' | 'description_inherited'>>('SELECT description, description_inherited FROM agents WHERE id = ?', id);
    if (!row) return NO_PROFILE;
    return {
      description: row.description_inherited ? '' : row.description,
      skills: this.skills(id).filter((skill): skill is Skill & { level: Level } => skill.level !== null && !skill.inherited).map(({ name, level, remark }) => ({ name, level, remark })),
    };
  }

  private isDecision(connectionId: string | null, model: string | null): boolean {
    return !!connectionId && !!model && !!this.db.get('SELECT 1 FROM models WHERE connection_id = ? AND model = ? AND decision = 1', connectionId, model);
  }

  private answersOnly(row: Pick<AgentRow, 'connection_id' | 'model' | 'kind'>): boolean {
    return this.providers.answersOnly(row.connection_id, row.model, row.kind);
  }

  private view(row: AgentRow) {
    return {
      createdAt: row.created_at, starred: row.starred === 1, archived: row.archived_at !== null, id: row.id, name: row.name, connectionId: row.connection_id, model: row.model, instructions: row.instructions,
      look: row.look, picture: row.picture, capabilitiesByHand: storedCapabilities(row.capabilities),
      description: row.description, descriptionInherited: row.description_inherited === 1,
      locked: row.locked_at !== null, lockedAt: row.locked_at, version: row.version, sunsetAt: row.sunset_at, succeeds: row.succeeds, mayMove: row.may_move === 1,
      /** Its model answers from fixed options and writes nothing. */
      decider: this.answersOnly(row), kind: this.providers.limitedKind(row.connection_id, row.model, row.kind),
      settings: storedSettings(row.settings),
      lead: row.lead_connection_id && row.lead_model ? { connectionId: row.lead_connection_id, model: row.lead_model } : null,
    };
  }

  list() {
    const totals = agentTotals(this.db);
    const tags = tagsByAgent(this.db);
    const badges = badgeCounts(this.db);
    const skills = new Map<string, number>();
    for (const row of this.db.all<{ agent_id: string; n: number }>('SELECT agent_id, COUNT(*) AS n FROM agent_skills WHERE level IS NOT NULL GROUP BY agent_id')) skills.set(row.agent_id, row.n);
    return this.db.all<AgentRow>('SELECT * FROM agents WHERE deleted_at IS NULL ORDER BY created_at')
      .map((row) => ({ ...this.view(row), skills: skills.get(row.id) ?? 0, tags: tags.get(row.id) ?? [], badges: badges.get(row.id) ?? [], ...(totals.get(row.id) ?? { runs: 0, lastRunAt: null, diaryEntries: 0, spent: [] }) }));
  }

  /** Names of skills the user has used before, most used first. */
  skillNames(): string[] {
    return this.db.all<{ name: string }>('SELECT name FROM agent_skills GROUP BY name ORDER BY COUNT(*) DESC, name').map((row) => row.name);
  }

  marks(id: string): Mark[] {
    return this.db.all<{ id: number; at: number; kind: ChangeKind; heavy: number; what: string; reason: string; version: number | null; run_id: string | null }>('SELECT * FROM agent_changes WHERE agent_id = ? ORDER BY at DESC, id DESC', id)
      .map((row) => ({ id: row.id, at: row.at, kind: row.kind, heavy: row.heavy === 1, what: parseJson<Change[]>(row.what, []), reason: row.reason, version: row.version, runId: row.run_id }));
  }

  private mark(agentId: string, kind: ChangeKind, heavy: boolean, what: Change[], reason = '', version: number | null = null, runId: string | null = null): void {
    this.db.run('INSERT INTO agent_changes (agent_id, at, kind, heavy, what, reason, version, run_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', agentId, Date.now(), kind, heavy ? 1 : 0, JSON.stringify(what), reason, version, runId);
  }

  /** The agents this one carries on from, nearest first. */
  private ancestors(row: AgentRow): AgentRow[] {
    const found: AgentRow[] = [];
    let next = row.succeeds;
    while (next && !found.some((one) => one.id === next) && next !== row.id) {
      const earlier = this.db.get<AgentRow>('SELECT * FROM agents WHERE id = ?', next);
      if (!earlier) break;
      found.push(earlier);
      next = earlier.succeeds;
    }
    return found;
  }

  /** Everything the agent's own page shows besides its runs. */
  get(id: string) {
    const row = this.row(id, true);
    const short = (other: AgentRow) => ({ id: other.id, name: other.name, model: other.model, look: other.look, picture: other.picture, sunsetAt: other.sunset_at, deletedAt: other.deleted_at });
    const ancestors = this.ancestors(row);
    return {
      ...this.view(row), skills: this.skills(id), tags: tagsByAgent(this.db).get(id) ?? [], connectionName: this.providers.row(row.connection_id)?.name ?? null, deletedAt: row.deleted_at,
      badges: badgeCounts(this.db).get(id) ?? [], awards: awards(this.db, { agent: id }), marks: this.marks(id),
      /** Whether its own description or skills were ever in its prompt, which makes a change to them reach it too. */
      sawOwn: !!this.db.get('SELECT 1 FROM run_agents WHERE agent_id = ? AND saw_own = 1 LIMIT 1', id),
      predecessors: ancestors.map(short),
      successors: this.db.all<AgentRow>('SELECT * FROM agents WHERE succeeds = ? ORDER BY created_at', id).map(short),
      leadName: row.lead_connection_id ? this.providers.row(row.lead_connection_id)?.name ?? null : null,
    };
  }

  /** Ids of the agents an agent carries on from, nearest first. */
  ancestorIds(id: string): string[] {
    return this.ancestors(this.row(id, true)).map((row) => row.id);
  }

  private input(body: Record<string, unknown>) {
    const name = String(body.name ?? '').trim();
    if (!name) throw new InputError('Give the agent a name.');
    if (name.length > 40 || /[\n@,]/.test(name)) throw new InputError('Agent names are at most 40 characters, without commas, @ or line breaks.');
    const connectionId = String(body.connectionId ?? '');
    if (!this.providers.row(connectionId)) throw new InputError('Choose a provider connection.');
    const model = String(body.model ?? '').trim();
    if (!this.providers.models(connectionId).some((candidate) => candidate.model === model)) throw new InputError('Choose one of the models added to that connection.');
    // Only what the user set by hand. Left out, an agent keeps its own unless its model changes.
    const capabilities = body.capabilitiesByHand === undefined ? undefined : cleanCapabilities(body.capabilitiesByHand);
    if (capabilities === null) throw new InputError('Capabilities must be a yes or no for each.');
    let lead: { connectionId: string; model: string } | null | undefined;
    if (body.lead !== undefined) {
      const given = body.lead as { connectionId?: unknown; model?: unknown } | null;
      lead = given && given.model ? { connectionId: String(given.connectionId ?? ''), model: String(given.model) } : null;
      if (lead && !this.isDecision(lead.connectionId, lead.model)) throw new InputError('Only a decision model can lead an agent. Mark the model as one on its connection first.');
      if (lead && this.providers.answersOnly(connectionId, model, body.kind === 'decision' ? 'decision' : null)) throw new InputError('An agent that is led by a decision model needs an ordinary model to write with.');
    }
    return { name, connectionId, model, instructions: String(body.instructions ?? ''), capabilities: capabilities && (Object.keys(capabilities).length ? JSON.stringify(capabilities) : null), lead,
      settings: body.settings === undefined ? undefined : readSettings(body.settings), kind: body.kind === undefined ? undefined : body.kind === 'decision' ? 'decision' : null };
  }

  create(body: Record<string, unknown>): { id: string } {
    const fields = this.input(body);
    const id = newId('agent');
    this.db.tx(() => {
      const picture = body.picture ? savePicture(this.db, body.picture) : null;
      this.db.run('INSERT INTO agents (id, name, connection_id, model, instructions, look, picture, capabilities, created_at, may_move, lead_connection_id, lead_model, settings, kind) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        id, fields.name, fields.connectionId, fields.model, fields.instructions, nextLook(this.db), picture, fields.capabilities ?? null, Date.now(), body.mayMove === false ? 0 : 1, fields.lead?.connectionId ?? null, fields.lead?.model ?? null, fields.settings && Object.keys(fields.settings).length ? JSON.stringify(fields.settings) : null, fields.kind ?? null);
      if (body.tags !== undefined) setTags(this.db, id, body.tags);
      if (body.description !== undefined || body.skills !== undefined) this.writeProfile(id, body, false);
    });
    this.hub.emit('agents');
    return { id };
  }

  private modelWords(connectionId: string, model: string): string {
    return `${model} on ${this.providers.row(connectionId)?.name ?? this.db.get<{ name: string }>('SELECT name FROM connections WHERE id = ?', connectionId)?.name ?? 'a connection that is gone'}`;
  }

  /**
   * Change an agent. What is locked only changes with `unlock`, which says
   * whether this is a correction or a real change and why; either is marked in
   * the agent's timeline, and the agent is locked again as soon as it is saved.
   */
  change(id: string, body: Record<string, unknown>): void {
    const fields = this.input(body);
    this.db.tx(() => {
      const before = this.row(id);
      const sameModel = before.connection_id === fields.connectionId && before.model === fields.model;
      // Corrections made by hand were about the old model.
      const capabilities = fields.capabilities !== undefined ? fields.capabilities : sameModel ? before.capabilities : null;
      const lead = fields.lead === undefined ? (before.lead_connection_id && before.lead_model ? { connectionId: before.lead_connection_id, model: before.lead_model } : null) : fields.lead;
      // Options are for one model, like corrections.
      const settings = fields.settings ?? (sameModel ? storedSettings(before.settings) : {});
      const kind = fields.kind === undefined ? (sameModel ? before.kind : null) : fields.kind;
      const role = (only: boolean) => (only ? 'Only answers, as a decision model' : 'Reads, writes and uses tools');
      const [wasOnly, isOnly] = [this.answersOnly(before), this.providers.answersOnly(fields.connectionId, fields.model, kind)];
      const leadWords = (one: { connectionId: string; model: string } | null) => (one ? this.modelWords(one.connectionId, one.model) : 'None');
      const canWords = (text: string | null) => Object.entries(storedCapabilities(text)).map(([key, value]) => `${key}: ${value ? 'yes' : 'no'}`).join(', ') || 'None';
      const changes: Change[] = [
        ...(before.name !== fields.name ? [{ field: 'name', before: before.name, after: fields.name }] : []),
        ...(!sameModel ? [{ field: 'model', before: this.modelWords(before.connection_id, before.model), after: this.modelWords(fields.connectionId, fields.model) }] : []),
        ...(before.instructions !== fields.instructions ? [{ field: 'instructions', before: before.instructions, after: fields.instructions }] : []),
        ...(canWords(before.capabilities) !== canWords(capabilities) ? [{ field: 'capabilities', before: canWords(before.capabilities), after: canWords(capabilities) }] : []),
        ...(settingsWords(storedSettings(before.settings)) !== settingsWords(settings) ? [{ field: 'settings', before: settingsWords(storedSettings(before.settings)), after: settingsWords(settings) }] : []),
        ...(sameModel && wasOnly !== isOnly ? [{ field: 'kind', before: role(wasOnly), after: role(isOnly) }] : []),
        ...(leadWords(lead) !== leadWords(before.lead_connection_id && before.lead_model ? { connectionId: before.lead_connection_id, model: before.lead_model } : null)
          ? [{ field: 'lead', before: leadWords(before.lead_connection_id && before.lead_model ? { connectionId: before.lead_connection_id, model: before.lead_model } : null), after: leadWords(lead) }] : []),
      ];
      let version = before.version;
      if (before.locked_at !== null && changes.length) {
        const unlock = body.unlock as { kind?: unknown; reason?: unknown } | undefined;
        const kind = unlock?.kind === 'correction' ? 'correction' : unlock?.kind === 'change' ? 'change' : null;
        if (!kind) {
          const runs = this.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM run_agents WHERE agent_id = ? AND (standby = 0 OR activated_at IS NOT NULL)', id)!.n;
          throw new InputError(`${before.name} is locked: it has been on ${runs === 1 ? '1 run' : `${runs} runs`}, and what makes it who it is stays as it was. To change its ${changes.map((change) => LOCKED[change.field]!.toLowerCase()).join(', ')}, unlock it and say whether this is a correction or a real change. Either is marked in its timeline.`);
        }
        const reason = typeof unlock?.reason === 'string' ? unlock.reason.trim() : '';
        if (reason.length > MAX_REASON_CHARS) throw new InputError(`A reason may be at most ${MAX_REASON_CHARS.toLocaleString('en-US')} characters.`);
        version += 1;
        this.mark(id, kind, true, changes, reason, version);
      }
      this.db.run('UPDATE agents SET name = ?, connection_id = ?, model = ?, instructions = ?, capabilities = ?, lead_connection_id = ?, lead_model = ?, version = ?, settings = ?, kind = ? WHERE id = ?',
        fields.name, fields.connectionId, fields.model, fields.instructions, capabilities, lead?.connectionId ?? null, lead?.model ?? null, version, Object.keys(settings).length ? JSON.stringify(settings) : null, kind, id);
      if (typeof body.mayMove === 'boolean') this.db.run('UPDATE agents SET may_move = ? WHERE id = ?', body.mayMove ? 1 : 0, id);
      if (body.tags !== undefined) setTags(this.db, id, body.tags);
      // Leaving `picture` out keeps the current one; null goes back to the default block.
      if (body.picture !== undefined) {
        this.db.run('UPDATE agents SET picture = ? WHERE id = ?', body.picture === null ? null : savePicture(this.db, body.picture), id);
        prunePictures(this.db);
      }
    });
    this.hub.emit('agents');
  }

  private readProfile(body: Record<string, unknown>): { description: string; skills: Skill[] } {
    const description = typeof body.description === 'string' ? body.description.trim() : '';
    if (description.length > MAX_DESCRIPTION_CHARS) throw new InputError(`A description may be at most ${MAX_DESCRIPTION_CHARS.toLocaleString('en-US')} characters.`);
    const given = Array.isArray(body.skills) ? body.skills as Array<Record<string, unknown> | null> : [];
    if (given.length > MAX_SKILLS) throw new InputError(`An agent can have ${MAX_SKILLS} skills at most.`);
    const skills: Skill[] = [];
    for (const entry of given) {
      const name = String(entry?.name ?? '').replace(/\s+/g, ' ').trim();
      if (!name) continue;
      if (name.length > MAX_SKILL_CHARS || /[:\n]/.test(name)) throw new InputError(`The name of a skill is at most ${MAX_SKILL_CHARS} characters, without colons or line breaks.`);
      if (skills.some((skill) => skill.name.toLowerCase() === name.toLowerCase())) throw new InputError(`${name} is there twice.`);
      const level = entry?.level === null || entry?.level === undefined || entry.level === '' ? null : LEVELS.find((one) => one === entry.level);
      if (level === undefined) throw new InputError(`A level is one of: ${LEVELS.map((one) => LEVEL_WORDS[one]).join(', ')}.`);
      const remark = String(entry?.remark ?? '').replace(/\s+/g, ' ').trim();
      if (remark.length > MAX_REMARK_CHARS) throw new InputError(`A remark may be at most ${MAX_REMARK_CHARS} characters.`);
      skills.push({ name, level, remark, inherited: entry?.inherited === true });
    }
    return { description, skills };
  }

  /** Returns what changed, in words. An inherited part stays inherited only while it is exactly as it was copied. */
  private writeProfile(id: string, body: Record<string, unknown>, existing: boolean): Change[] {
    const next = this.readProfile(body);
    const row = this.row(id);
    const before = existing ? this.skills(id) : [];
    const skillWords = (skill: Skill | undefined) => (skill ? `${skill.level ? LEVEL_WORDS[skill.level] : 'No level'}${skill.remark ? ` (${skill.remark})` : ''}` : 'None');
    const changes: Change[] = [];
    if (existing && row.description !== next.description) changes.push({ field: 'description', before: row.description, after: next.description });
    for (const skill of next.skills) {
      const was = before.find((one) => one.name.toLowerCase() === skill.name.toLowerCase());
      const same = !!was && was.level === skill.level && was.remark === skill.remark;
      skill.inherited = skill.inherited && same && was.inherited;
      if (existing && !same) changes.push({ field: `skill: ${skill.name}`, before: skillWords(was), after: skillWords(skill) });
    }
    for (const was of before) if (!next.skills.some((skill) => skill.name.toLowerCase() === was.name.toLowerCase())) changes.push({ field: `skill: ${was.name}`, before: skillWords(was), after: 'None' });
    const inherited = row.description_inherited === 1 && body.descriptionInherited === true && row.description === next.description ? 1 : 0;
    this.db.run('UPDATE agents SET description = ?, description_inherited = ? WHERE id = ?', next.description, inherited, id);
    this.db.run('DELETE FROM agent_skills WHERE agent_id = ?', id);
    next.skills.forEach((skill, position) => this.db.run('INSERT INTO agent_skills (agent_id, name, level, remark, inherited, position) VALUES (?, ?, ?, ?, ?, ?)', id, skill.name, skill.level, skill.remark, skill.inherited ? 1 : 0, position));
    return changes;
  }

  /**
   * The description and skills can be changed at any time. After the agent's
   * first run each change is marked: lightly, since it reaches those around the
   * agent, and heavily once the agent has been shown its own.
   */
  setProfile(id: string, body: Record<string, unknown>): void {
    this.db.tx(() => {
      const row = this.row(id);
      const changes = this.writeProfile(id, body, true);
      if (row.locked_at !== null && changes.length) this.mark(id, 'profile', !!this.db.get('SELECT 1 FROM run_agents WHERE agent_id = ? AND saw_own = 1 LIMIT 1', id), changes);
    });
    this.hub.emit('agents');
  }

  /** What was copied from the agent this one succeeds now counts as the user's own word about this one. */
  confirmProfile(id: string): void {
    this.row(id);
    this.db.run('UPDATE agents SET description_inherited = 0 WHERE id = ?', id);
    this.db.run('UPDATE agent_skills SET inherited = 0 WHERE agent_id = ?', id);
    this.hub.emit('agents');
  }

  /** A sunset agent joins no new run. Its page stays complete and in its place. */
  sunset(id: string): void {
    const row = this.row(id);
    if (row.sunset_at !== null) throw new InputError(`${row.name} is already sunset.`);
    if (this.db.get("SELECT 1 FROM run_agents ra JOIN runs r ON r.id = ra.run_id WHERE ra.agent_id = ? AND r.status != 'ended' LIMIT 1", id)) throw new InputError(`${row.name} is on a run that is going. Sunset it when that has ended.`);
    this.db.tx(() => {
      this.db.run('UPDATE agents SET sunset_at = ? WHERE id = ?', Date.now(), id);
      this.mark(id, 'sunset', true, []);
    });
    this.hub.emit('agents');
  }

  private nextName(name: string): string {
    const taken = new Set(this.db.all<{ name: string }>('SELECT name FROM agents WHERE deleted_at IS NULL').map((row) => row.name.toLowerCase()));
    const numbered = /^(.*?)\s+([IVX]+)$/.exec(name);
    const base = numbered && ROMAN.includes(numbered[2]!) ? numbered[1]! : name;
    for (let at = numbered && ROMAN.includes(numbered[2]!) ? ROMAN.indexOf(numbered[2]!) + 1 : 1; at < ROMAN.length; at += 1) {
      const candidate = `${base.slice(0, 40 - ROMAN[at]!.length - 1)} ${ROMAN[at]}`;
      if (!taken.has(candidate.toLowerCase())) return candidate;
    }
    return `${base.slice(0, 30)} ${Date.now() % 100000}`;
  }

  /**
   * A new agent that carries on from this one with another model. Instructions,
   * look and tags are copied. Its history is linked, not copied: it still
   * belongs to the earlier agent. The description and skills come along marked
   * as inherited, and no agent is shown them until the user confirms them.
   */
  successor(id: string, body: Record<string, unknown>): { id: string } {
    const from = this.row(id);
    const connectionId = String(body.connectionId ?? '');
    const model = String(body.model ?? '').trim();
    if (!this.providers.row(connectionId) || !this.providers.models(connectionId).some((candidate) => candidate.model === model)) throw new InputError('Choose the model the successor should use: one of those added to a connection.');
    if (connectionId === from.connection_id && model === from.model) throw new InputError(`That is the model ${from.name} has. A successor carries on with another one.`);
    const only = this.answersOnly(from);
    const [was, is] = [this.providers.limitedKind(from.connection_id, from.model, from.kind), this.providers.limitedKind(connectionId, model, only ? 'decision' : null)];
    if (was !== is && was !== 'decision' && is !== 'decision') throw new InputError(`A successor carries on with the same kind of work, and ${model} is for something else.`);
    if (only ? !this.isDecision(connectionId, model) : this.providers.answersOnly(connectionId, model, null)) throw new InputError(only ? `${from.name} is a decision model, so its successor has to be one too.` : 'A decision model cannot carry on from an agent that writes.');
    const given = typeof body.name === 'string' ? body.name.trim() : '';
    const name = given || this.nextName(from.name);
    if (name.length > 40 || /[\n@,]/.test(name)) throw new InputError('Agent names are at most 40 characters, without commas, @ or line breaks.');
    if (name.toLowerCase() === from.name.toLowerCase()) throw new InputError(`Give the successor another name than ${from.name}: both can have posts on the same global board, where only the name tells them apart.`);
    const next = newId('agent');
    this.db.tx(() => {
      this.db.run('INSERT INTO agents (id, name, connection_id, model, instructions, look, picture, capabilities, created_at, description, description_inherited, succeeds, may_move, lead_connection_id, lead_model, kind) VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?)',
        next, name, connectionId, model, from.instructions, from.look, from.picture, Date.now(), from.description, from.description ? 1 : 0, id, from.may_move, from.lead_connection_id, from.lead_model, only ? 'decision' : null);
      this.db.run('INSERT INTO agent_tags (agent_id, tag) SELECT ?, tag FROM agent_tags WHERE agent_id = ?', next, id);
      this.db.run('INSERT INTO agent_skills (agent_id, name, level, remark, inherited, position) SELECT ?, name, level, remark, 1, position FROM agent_skills WHERE agent_id = ?', next, id);
      this.mark(id, 'successor', false, [{ field: 'successor', before: '', after: name }]);
    });
    this.hub.emit('agents');
    return { id: next };
  }

  /** A dated mark by hand, for what the app cannot see: "seems different since the provider's update". */
  addMark(id: string, input: unknown): void {
    this.row(id, true);
    const text = typeof input === 'string' ? input.replace(/\s+/g, ' ').trim() : '';
    if (!text) throw new InputError('Say what the mark is for.');
    if (text.length > MAX_MARK_CHARS) throw new InputError(`A mark may be at most ${MAX_MARK_CHARS} characters.`);
    this.mark(id, 'note', false, [], text);
    this.hub.emit('agents');
  }

  /** Only marks made by hand can be taken away. What the app marked stays. */
  removeMark(markId: number): void {
    if (!this.db.run("DELETE FROM agent_changes WHERE id = ? AND kind = 'note'", markId).changes) throw new InputError('Only a mark you made by hand can be removed.');
    this.hub.emit('agents');
  }

  remove(id: string): void {
    this.db.run('UPDATE agents SET deleted_at = ? WHERE id = ?', Date.now(), id);
    this.db.run('DELETE FROM agent_tags WHERE agent_id = ?', id);
  }
}

/** An agent locks when it makes its first model call in a run. Standing by without being called does not lock it. */
export function lockAgent(db: Db, agentId: string): void {
  db.run('UPDATE agents SET locked_at = ? WHERE id = ? AND locked_at IS NULL', Date.now(), agentId);
}

/** A run in which an agent went on with another model is a mark of its own, because bringing the team back clears the run's own note of it. */
export function markMoved(db: Db, agentId: string, runId: string, before: string, after: string): void {
  db.run("INSERT INTO agent_changes (agent_id, at, kind, heavy, what, reason, run_id) VALUES (?, ?, 'moved', 1, ?, '', ?)", agentId, Date.now(), JSON.stringify([{ field: 'model', before, after }]), runId);
}
