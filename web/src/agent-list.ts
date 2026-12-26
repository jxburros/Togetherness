import type { AgentView } from './Agents';
import type { Badge } from './Badges';
import { freeOf, type FreeView } from './Free';
import type { ConnectionView } from './Providers';

/** Finding, ordering and grouping agents, for the Agents page and for choosing a team. */

export interface Listed { agent: AgentView; connection: ConnectionView | undefined; free: FreeView | null; /** Per million tokens, at the speed it is set to. Null when it is not known. */ rates: { input: number; output: number } | null; /** For one picture, minute or page. */ unit: { rate: number; per: string } | null; /** Both together, for ordering. */ price: number | null }

export const listed = (agents: AgentView[], connections: ConnectionView[]): Listed[] => {
  const byId = new Map(connections.map((connection) => [connection.id, connection]));
  return agents.map((agent) => {
    const connection = byId.get(agent.connectionId);
    const model = connection?.models.find((candidate) => candidate.model === agent.model);
    const rates = !model ? null : agent.settings.fast && model.fastRates ? model.fastRates : model.inputRate !== null && model.outputRate !== null ? { input: model.inputRate, output: model.outputRate } : null;
    return { agent, connection, free: freeOf(connection, agent.model), rates, unit: model?.unitRate != null && model.unit ? { rate: model.unitRate, per: model.unit } : null, price: model?.unitRate ?? (rates && rates.input + rates.output) };
  });
};

/** What an agent is: one that reads, writes and uses tools, or one that does a single thing. */
export type AgentKind = 'full' | 'decision' | 'image' | 'speech' | 'transcribe' | 'document';
export const KIND_WORDS: Record<AgentKind, string> = { full: 'Full', decision: 'Decision', image: 'Image', speech: 'Speech', transcribe: 'Transcription', document: 'Documents' };

/** What each kind does, for the one choosing. As in server/makers.ts. */
export const KIND_DOES: Record<Exclude<AgentKind, 'full'>, string> = {
  decision: 'answers questions from fixed options and votes, and cannot write', image: 'makes pictures from a description, or changes pictures it is pointed at', speech: 'speaks a text and gives back a sound file',
  transcribe: 'writes down what is said in a recording', document: 'reads a PDF or a picture of a page and gives back its text',
};

const paid = (agent: AgentView) => agent.spent.reduce((sum, one) => sum + one.cost, 0);

export type Sort = 'recent' | 'name' | 'runs' | 'added' | 'model' | 'connection' | 'price' | 'paid' | 'badges' | 'free';
export const SORTS: Array<[Sort, string]> = [['recent', 'Used last'], ['name', 'Name'], ['runs', 'Runs'], ['added', 'Added last'], ['model', 'Model'], ['connection', 'Connection'], ['price', 'Price'], ['paid', 'Paid so far'], ['free', 'Free usage left'], ['badges', 'Badges']];
export type Group = '' | 'tag' | 'connection' | 'model' | 'free' | 'used';
export const GROUPS: Array<[Group, string]> = [['', 'Nothing'], ['tag', 'Tag'], ['connection', 'Connection'], ['model', 'Model'], ['free', 'Free usage'], ['used', 'When used']];
export type FreeFilter = '' | 'now' | 'out' | 'none';
export const FREE_FILTERS: Array<[FreeFilter, string]> = [['', 'Any'], ['now', 'Free now'], ['out', 'Free used up'], ['none', 'Always paid']];
export type UsedFilter = '' | 'used' | 'never' | 'month';
export const USED_FILTERS: Array<[UsedFilter, string]> = [['', 'Any'], ['used', 'Used'], ['never', 'Never used'], ['month', 'Not for a month']];

export interface Filters { search: string; tags: string[]; connection: string; model: string; free: FreeFilter; used: UsedFilter; badge: string; starred: boolean; kind: '' | AgentKind }
export const NO_FILTERS: Filters = { search: '', tags: [], connection: '', model: '', free: '', used: '', badge: '', starred: false, kind: '' };

const MONTH = 30 * 24 * 3_600_000;
const freeRank = (free: FreeView | null) => (!free ? 0 : free.kind === 'out' ? 1 : free.kind === 'left' ? 2 + (free.left ?? 1) : 4);
const compare = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' });

export function matches({ agent, connection, free }: Listed, filters: Filters): boolean {
  const text = `${agent.name} ${agent.model} ${connection?.name ?? ''} ${agent.tags.join(' ')} ${agent.description} ${agent.instructions}`.toLowerCase();
  return filters.search.toLowerCase().split(/\s+/).every((word) => text.includes(word))
    && filters.tags.every((tag) => agent.tags.includes(tag))
    && (!filters.connection || agent.connectionId === filters.connection)
    && (!filters.model || agent.model === filters.model)
    && (!filters.free || (filters.free === 'none' ? !free : filters.free === 'out' ? free?.kind === 'out' : !!free && free.kind !== 'out'))
    && (!filters.used || (filters.used === 'used' ? agent.runs > 0 : filters.used === 'never' ? agent.runs === 0 : agent.runs > 0 && Date.now() - agent.lastRunAt! > MONTH))
    && (!filters.badge || agent.badges.some((entry) => entry.badge === filters.badge))
    && (!filters.starred || agent.starred)
    && (!filters.kind || (agent.kind ?? 'full') === filters.kind);
}

/** Each in the order that is useful first: names from A, dates from the latest, prices from the lowest. `back` turns it around. Starred agents stay on top. */
export function sorted(list: Listed[], sort: Sort, back: boolean): Listed[] {
  const badges = (one: Listed) => one.agent.badges.reduce((sum, entry) => sum + entry.count, 0);
  const orders: Record<Sort, (a: Listed, b: Listed) => number> = {
    recent: (a, b) => (b.agent.lastRunAt ?? 0) - (a.agent.lastRunAt ?? 0),
    name: () => 0,
    runs: (a, b) => b.agent.runs - a.agent.runs,
    added: (a, b) => b.agent.createdAt - a.agent.createdAt,
    model: (a, b) => compare(a.agent.model, b.agent.model),
    connection: (a, b) => compare(a.connection?.name ?? '', b.connection?.name ?? ''),
    price: (a, b) => (a.price ?? Infinity) === (b.price ?? Infinity) ? 0 : (a.price ?? Infinity) - (b.price ?? Infinity),
    paid: (a, b) => paid(b.agent) - paid(a.agent),
    free: (a, b) => freeRank(b.free) - freeRank(a.free),
    badges: (a, b) => badges(b) - badges(a),
  };
  const name = (a: Listed, b: Listed) => compare(a.agent.name, b.agent.name);
  return [...list].sort((a, b) => Number(b.agent.starred) - Number(a.agent.starred) || (sort === 'name' ? (back ? -1 : 1) * name(a, b) : (back ? -1 : 1) * orders[sort](a, b) || name(a, b)));
}

/** An agent with several tags is in the group of each. */
export function groupsOf(list: Listed[], group: Group): Array<[title: string | null, members: Listed[]]> {
  if (!group) return [[null, list]];
  const titles = (one: Listed): string[] => {
    if (group === 'tag') return one.agent.tags.length ? one.agent.tags : ['No tag'];
    if (group === 'connection') return [one.connection?.name ?? 'Missing connection'];
    if (group === 'model') return [one.agent.model];
    if (group === 'free') return [!one.free ? 'Always paid' : one.free.kind === 'out' ? 'Free usage used up' : one.free.kind === 'left' ? 'Free usage left' : one.free.kind === 'local' ? 'Local' : 'Always free'];
    const last = one.agent.lastRunAt;
    return [!last ? 'Never used' : Date.now() - last < MONTH / 4 ? 'In the last week' : Date.now() - last < MONTH ? 'In the last month' : 'Longer ago'];
  };
  const groups = new Map<string, Listed[]>();
  for (const one of list) for (const title of titles(one)) groups.set(title, [...(groups.get(title) ?? []), one]);
  const fixed = ['Free usage left', 'Always free', 'Local', 'Free usage used up', 'Always paid', 'In the last week', 'In the last month', 'Longer ago', 'Never used'];
  const last = (title: string) => Number(title === 'No tag' || title === 'Missing connection');
  return [...groups].sort(([a], [b]) => (group === 'free' || group === 'used' ? fixed.indexOf(a) - fixed.indexOf(b) : last(a) - last(b) || compare(a, b)));
}

/** Badges somebody in the list has. */
export const badgesIn = (agents: AgentView[], badges: Badge[]) => badges.filter((badge) => agents.some((agent) => agent.badges.some((entry) => entry.badge === badge.key)));
