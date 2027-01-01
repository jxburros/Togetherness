import { useState } from 'react';
import { KIND_DOES, KIND_WORDS, type AgentKind, FREE_FILTERS, GROUPS, NO_FILTERS, SORTS, USED_FILTERS, badgesIn, groupsOf, listed, matches, sorted, type Filters, type Group, type Listed, type Sort } from './agent-list';
import { api, count, day, spending, useAction, useLive, type Spent } from './api';
import { SettingsFields, cleaned, settingsLine, type ModelSettings } from './ModelSettings';
import { Dialog, Hint, Segments } from './ui';
import { modelLink } from './Models';
import { BadgeCounts, useBadges, type Badge, type BadgeCount } from './Badges';
import { AgentIcon, type Look } from './Blocks';
import { CapabilityFields, type Capabilities } from './Capabilities';
import { FreeChip } from './Free';
import { Retiring, factsLine } from './ModelFacts';
import { squarePicture } from './picture';
import { EditTags, TagField, TagFilter, TagSelected, tagCounts } from './Tags';
import type { ConnectionView } from './Providers';
import { UnlockPanel, type Unlock } from './Profile';
import { SkillFields, namedSkills, type Skill } from './Skills';
import { decisionModels } from './Team';

export interface AgentView extends Look {
  id: string;
  name: string;
  connectionId: string;
  model: string;
  instructions: string;
  /** Only what the user set; the rest follows from the model. */
  capabilitiesByHand: Capabilities;
  /** The user's own labels. All agents with one are a group. */
  tags: string[];
  /** The user's own record of what it did on runs. */
  badges: BadgeCount[];
  createdAt: number;
  /** Kept on top of lists. */
  starred: boolean;
  /** Out of the way: not offered on New run. */
  archived: boolean;
  /** What it does, for one that does a single thing. */
  kind: Exclude<AgentKind, 'full'> | null;
  settings: ModelSettings;
  /** Everything it ever cost, by currency. */
  spent: Spent[];
  runs: number;
  lastRunAt: number | null;
  diaryEntries: number;
  /** What you have said about it. Agents see it only where New run shows it. */
  description: string;
  descriptionInherited: boolean;
  /** In lists, how many skills and languages it has a score for. On its own page, all of them. */
  skills: number | Skill[];
  /** It has made a call on a run, so what makes it who it is can only be changed by unlocking it. */
  locked: boolean;
  lockedAt: number | null;
  version: number;
  /** It joins no new run. */
  sunsetAt: number | null;
  /** The agent it carries on from. */
  succeeds: string | null;
  /** Whether a run may let it go on with another model. */
  mayMove: boolean;
  /** Its model answers from fixed options and writes nothing. */
  decider: boolean;
  /** A decision model that chooses each of its steps. */
  lead: { connectionId: string; model: string } | null;
}

/** What is known about an agent's model, for the user. */
export function ModelLine({ connection, model }: { connection: ConnectionView | undefined; model: string }) {
  const known = connection?.models.find((candidate) => candidate.model === model);
  if (!known) return null;
  return <>{factsLine(known.facts, { ...known, currency: connection!.currency }) || 'Nothing more is known about this model.'} <Retiring facts={known.facts} /></>;
}

export function capabilitiesOf(agent: AgentView, connection: ConnectionView | undefined): Capabilities {
  return { ...connection?.models.find((model) => model.model === agent.model)?.capabilities, ...agent.capabilitiesByHand };
}

type Show = 'rows' | 'table' | 'cards';
const SHOWS: Array<[Show, string]> = [['rows', 'Rows'], ['table', 'Table'], ['cards', 'Cards']];
interface ListLook { show: Show; sort: Sort; back: boolean; group: Group; more: boolean; filters: Filters }
const FIRST: ListLook = { show: 'rows', sort: 'recent', back: false, group: '', more: false, filters: NO_FILTERS };
const VIEW_KEY = 'togetherness.agentList';

/** How the list was last shown in this browser. What was typed into the search is not kept. */
function remembered(): ListLook {
  try {
    const kept = JSON.parse(window.localStorage.getItem(VIEW_KEY) ?? 'null') as ListLook | null;
    if (kept) return { ...FIRST, ...kept, filters: { ...NO_FILTERS, ...kept.filters, search: '' } };
  } catch { /* As if there were none. */ }
  // As the page remembered it up to 0.20.0.
  return { ...FIRST, sort: SORTS.find(([key]) => key === window.localStorage.getItem('togetherness.agentSort'))?.[0] ?? 'recent', group: window.localStorage.getItem('togetherness.agentGroups') === '1' ? 'tag' : '' };
}

/** Every agent, as short rows, a table or cards. The rest is on the agent's own page. */
export function Agents({ go }: { go: (route: string) => void }) {
  const agents = useLive<AgentView[]>('/agents', ['agents', 'runs', 'history']);
  const badges = useBadges();
  const connections = useLive<ConnectionView[]>('/connections', ['providers', 'usage']);
  const deleted = useLive<Array<Look & { id: string; name: string; model: string; runs: number }>>('/agents/deleted', ['agents', 'history']);
  const [adding, setAdding] = useState(false);
  const [archive, setArchive] = useState(false);
  const [view, setView] = useState(remembered);
  /** Agents ticked to do something with, or null when nothing is being ticked. */
  const [ticked, setTicked] = useState<string[] | null>(null);
  const action = useAction();
  const change = (next: Partial<ListLook>) => {
    const now = { ...view, ...next };
    setView(now);
    try { window.localStorage.setItem(VIEW_KEY, JSON.stringify(now)); } catch { /* It then lasts as long as the page. */ }
  };
  const filter = (next: Partial<Filters>) => change({ filters: { ...view.filters, ...next } });
  const ready = connections.data?.some((connection) => connection.models.length);
  const everyone = agents.data ?? [];
  const archived = everyone.filter((agent) => agent.archived);
  const mine = archive && archived.length ? archived : everyone.filter((agent) => !agent.archived);
  const known = tagCounts(everyone).map(([tag]) => tag);
  const models = [...new Set(mine.map((agent) => agent.model))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
  const used = (connections.data ?? []).filter((connection) => mine.some((agent) => agent.connectionId === connection.id));
  const had = badgesIn(mine, badges);
  const kinds = (Object.keys(KIND_WORDS) as AgentKind[]).filter((kind) => mine.some((agent) => (agent.kind ?? 'full') === kind));
  // What is no longer there narrows nothing.
  const filters: Filters = {
    ...view.filters, kind: view.filters.kind && kinds.includes(view.filters.kind) ? view.filters.kind : '', tags: view.filters.tags.filter((tag) => mine.some((agent) => agent.tags.includes(tag))), model: models.includes(view.filters.model) ? view.filters.model : '',
    connection: used.some((connection) => connection.id === view.filters.connection) ? view.filters.connection : '', badge: had.some((badge) => badge.key === view.filters.badge) ? view.filters.badge : '',
  };
  const narrowed = [filters.connection, filters.model, filters.free, filters.used, filters.badge, filters.kind].filter(Boolean).length + filters.tags.length + Number(filters.starred);
  const list = listed(mine, connections.data ?? []);
  const shown = sorted(list.filter((one) => matches(one, filters)), view.sort, view.back);
  const groups = groupsOf(shown, view.group);
  const chosen = (ticked ?? []).filter((id) => shown.some((one) => one.agent.id === id));
  const several = (what: string, ids: string[]) => action.run(() => api('POST', '/agents/several', { do: what, agentIds: ids }));
  const tick = ticked === null ? null : { has: (id: string) => chosen.includes(id), set: (id: string, on: boolean) => setTicked(on ? [...ticked, id] : ticked.filter((other) => other !== id)) };
  const star = (agent: AgentView) => void several(agent.starred ? 'unstar' : 'star', [agent.id]);
  const select = (label: string, value: string, options: Array<[string, string]>, onChange: (value: any) => void) => (
    <label className="inline">{label}<select value={value} onChange={(event) => onChange(event.target.value)}>{options.map(([key, title]) => <option key={key} value={key}>{title}</option>)}</select></label>
  );
  const props = { badges, tick, onStar: star };

  return (
    <section className="fit">
      <div className="page-top">
      <div className="row between wrap">
        <h1>Agents</h1>
        <div className="row wrap">
          {mine.length > 1 ? <button className="btn" aria-pressed={ticked !== null} onClick={() => setTicked(ticked === null ? [] : null)}>{ticked === null ? 'Select several' : 'Done selecting'}</button> : null}
          <button className="btn primary" disabled={!ready} onClick={() => setAdding(true)}>Add agent</button>
        </div>
      </div>
      {connections.data && !ready ? <div className="empty">Add a provider connection with at least one model first.</div> : null}
      {adding && connections.data ? <Dialog wide title="New agent" onClose={() => setAdding(false)}><AgentForm agent={null} agents={everyone} connections={connections.data} onDone={(id) => { setAdding(false); if (id) go(`/agents/${id}`); }} /></Dialog> : null}
      {agents.data?.length === 0 && !adding ? <div className="empty">No agents yet. An agent is a name, a model and instructions.</div> : null}
      {everyone.length > 1 ? (
        <>
          <div className="row wrap list-tools">
            <input type="search" className="grow" aria-label="Find an agent" placeholder="Find by name, tag, model, connection or description" value={filters.search} onChange={(event) => filter({ search: event.target.value })} />
            {select('Sort by', view.sort, SORTS, (sort: Sort) => change({ sort, back: false }))}
            <button className="btn icon-btn" aria-label={view.back ? 'Usual order' : 'Reverse the order'} title={view.back ? 'Usual order' : 'Reverse the order'} aria-pressed={view.back} onClick={() => change({ back: !view.back })}>{view.back ? '↑' : '↓'}</button>
            {select('Group by', view.group, GROUPS, (group: Group) => change({ group }))}
            <div className="row segments" role="group" aria-label="Show as">{SHOWS.map(([key, title]) => <button key={key} className={`btn chipbtn ${view.show === key ? 'on' : ''}`} aria-pressed={view.show === key} onClick={() => change({ show: key })}>{title}</button>)}</div>
          </div>
          <div className="row wrap list-tools">
            {kinds.length > 1 ? <Segments label="Kind of agent" at={filters.kind} onPick={(kind) => filter({ kind })} items={[['', 'All'], ...kinds.map((kind): [AgentKind, string] => [kind, `${KIND_WORDS[kind]} ${mine.filter((agent) => (agent.kind ?? 'full') === kind).length}`])]} /> : null}
            <button className={`btn chipbtn ${filters.starred ? 'on' : ''}`} aria-pressed={filters.starred} onClick={() => filter({ starred: !filters.starred })}>★ Starred</button>
            <button className={`btn chipbtn ${filters.free === 'now' ? 'on' : ''}`} aria-pressed={filters.free === 'now'} onClick={() => filter({ free: filters.free === 'now' ? '' : 'now' })}>Free now</button>
            <TagFilter agents={mine} chosen={filters.tags} onChange={(tags) => filter({ tags })} />
            <button className="btn chipbtn" aria-expanded={view.more} onClick={() => change({ more: !view.more })}>{view.more ? 'Fewer filters' : 'More filters'}</button>
            {archived.length ? <button className={`btn chipbtn ${archive ? 'on' : ''}`} aria-pressed={archive} onClick={() => { setArchive(!archive); setTicked(null); }}>Archived {archived.length}</button> : null}
            <span className="small muted" role="status">{shown.length === mine.length ? count(mine.length, 'agent') : `${shown.length} of ${count(mine.length, 'agent')}`}</span>
            {narrowed || filters.search ? <button className="btn link small" onClick={() => change({ filters: NO_FILTERS })}>Clear filters</button> : null}
          </div>
          {view.more ? (
            <div className="row wrap list-tools">
              {select('Connection', filters.connection, [['', 'Any'], ...used.map((connection): [string, string] => [connection.id, connection.name])], (connection) => filter({ connection }))}
              {select('Model', filters.model, [['', 'Any'], ...models.map((model): [string, string] => [model, model])], (model) => filter({ model }))}
              {select('Free usage', filters.free, FREE_FILTERS, (free) => filter({ free }))}
              {select('Use', filters.used, USED_FILTERS, (use) => filter({ used: use }))}
              {had.length ? select('Badge', filters.badge, [['', 'Any'], ...had.map((badge): [string, string] => [badge.key, `${badge.icon} ${badge.name}`])], (badge) => filter({ badge })) : null}
            </div>
          ) : null}
        </>
      ) : null}
      {ticked !== null ? (
        <div className="notice selection">
          <strong>{count(chosen.length, 'agent')} selected</strong>
          <button className="btn link small" onClick={() => setTicked(chosen.length === shown.length ? [] : shown.map((one) => one.agent.id))}>{chosen.length === shown.length ? 'Select none' : `Select all ${shown.length}`}</button>
          <TagSelected ids={chosen} known={known} />
          <button className="btn" disabled={!chosen.length || action.busy} onClick={() => several('star', chosen)}>Star</button>
          <button className="btn" disabled={!chosen.length || action.busy} onClick={() => several('unstar', chosen)}>Unstar</button>
          <button className="btn" disabled={!chosen.length || action.busy} onClick={() => several(archive ? 'unarchive' : 'archive', chosen)}>{archive ? 'Take out of the archive' : 'Archive'}</button>
          <button className="btn danger" disabled={!chosen.length || action.busy} onClick={() => { if (window.confirm(`Delete ${count(chosen.length, 'agent')}? Their past runs, diaries, badges and your notes are kept.`)) void several('delete', chosen); }}>Delete</button>
        </div>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      {archive && archived.length ? <p className="small muted">Archived agents are not offered on New run. Everything else about them stays.</p> : null}
      </div>
      <div className="pane">
      {shown.length ? groups.map(([title, members]) => {
        const body = view.show === 'table' ? <AgentTable list={members} sort={view.sort} back={view.back} onSort={(sort) => change({ sort, back: sort === view.sort ? !view.back : false })} {...props} /> : view.show === 'cards' ? <AgentCards list={members} {...props} /> : <AgentRows list={members} {...props} />;
        return title === null ? <div key="">{body}</div> : <details key={`${view.group} ${title}`} open className="agent-group"><summary><h2>{title}</h2> <span className="muted small">{members.length}</span></summary>{body}</details>;
      }) : null}
      {everyone.length && !shown.length ? <p className="muted">No agent matches.</p> : null}
      <EditTags agents={everyone} />
      {deleted.data?.length ? (
        <details className="page-foot">
          <summary className="muted">Deleted agents ({deleted.data.length})</summary>
          <ul className="plain">{deleted.data.map((agent) => <li key={agent.id}><a className="face" href={`#/agents/${agent.id}`}><AgentIcon agent={agent} size={26} /> {agent.name}</a><span className="small muted">{count(agent.runs, 'run')}</span></li>)}</ul>
        </details>
      ) : null}
      </div>
    </section>
  );
}

const dollars = (value: number) => (value === 0 ? 'free' : `$${value < 1 && Number(value.toFixed(2)) === value ? value.toFixed(2) : value}`);
/** What its model costs, in and out, for a million tokens. */
function Price({ one }: { one: Listed }) {
  if (one.connection?.kind === 'local') return <>Local</>;
  if (one.unit) return <span>{dollars(one.unit.rate)} <span className="muted">a {one.unit.per}</span></span>;
  if (!one.rates) return <span className="muted">No price</span>;
  return <span title="For a million tokens, read and written">{dollars(one.rates.input)} / {dollars(one.rates.output)}{one.agent.settings.fast && one.rates.input === one.connection?.models.find((model) => model.model === one.agent.model)?.fastRates?.input ? <span className="muted"> fast</span> : null}</span>;
}
const Paid = ({ agent }: { agent: AgentView }) => (agent.spent.length ? <>{spending(agent.spent)}</> : <span className="muted">-</span>);

interface ListProps { list: Listed[]; badges: Badge[]; tick: { has: (id: string) => boolean; set: (id: string, on: boolean) => void } | null; onStar: (agent: AgentView) => void }

const Star = ({ agent, onStar }: { agent: AgentView; onStar: (agent: AgentView) => void }) => <button className={`star ${agent.starred ? 'on' : ''}`} aria-pressed={agent.starred} aria-label={`Star ${agent.name}`} title={agent.starred ? 'Take the star off' : 'Star, to keep it on top'} onClick={() => onStar(agent)}>{agent.starred ? '★' : '☆'}</button>;
const Tick = ({ agent, tick, size }: { agent: AgentView; tick: ListProps['tick']; size: number }) => (tick
  ? <label className="tick"><input type="checkbox" aria-label={`Select ${agent.name}`} checked={tick.has(agent.id)} onChange={(event) => tick.set(agent.id, event.target.checked)} /><AgentIcon agent={agent} size={size - 8} /></label>
  : <AgentIcon agent={agent} size={size} />);
const lastUsed = (agent: AgentView) => (agent.runs ? <>{count(agent.runs, 'run')}, last {day(agent.lastRunAt!)}</> : <span className="muted">Not used yet</span>);

function AgentRows({ list, badges, tick, onStar }: ListProps) {
  return (
    <ul className="list">
      {list.map(({ agent, connection, free }, index) => (
        <li key={agent.id} className="list-row agent-row">
          <Tick agent={agent} tick={tick} size={40} />
          <div><a className="list-name" href={`#/agents/${agent.id}`}>{agent.name}</a> <Star agent={agent} onStar={onStar} />{agent.sunsetAt ? <span className="chip idle">Sunset</span> : null}{agent.kind ? <span className="chip">{KIND_WORDS[agent.kind]}</span> : null}<div className="small muted">{agent.model}{agent.lead ? `, led by ${agent.lead.model}` : ''} · {connection?.name ?? 'missing connection'}{agent.version > 1 ? ` · version ${agent.version}` : ''}</div></div>
          <p className="two-lines small">{agent.description || <span className="muted">No description</span>}</p>
          <div className="marks-cell"><FreeChip free={free} />{agent.tags.map((tag) => <span key={tag} className="chip">{tag}</span>)}<BadgeCounts counts={agent.badges} badges={badges} small /></div>
          <div className="small num"><Price one={list[index]!} />{list[index]!.unit ? null : <div className="muted">in / out</div>}</div>
          <div className="small num"><strong><Paid agent={agent} /></strong><div className="muted">paid so far</div></div>
          <div className="small num">{lastUsed(agent)}</div>
        </li>
      ))}
    </ul>
  );
}

const COLUMNS: Array<[Sort, string]> = [['name', 'Name'], ['model', 'Model'], ['connection', 'Connection'], ['free', 'Free usage'], ['price', 'Price in / out'], ['paid', 'Paid so far'], ['runs', 'Runs'], ['recent', 'Used last'], ['added', 'Added'], ['badges', 'Badges']];

/** The most agents on a screen, with every column to sort by. */
function AgentTable({ list, badges, tick, onStar, sort, back, onSort }: ListProps & { sort: Sort; back: boolean; onSort: (sort: Sort) => void }) {
  // Dates, runs, badges and free usage begin with the most.
  const down = (key: Sort) => ['recent', 'runs', 'added', 'badges', 'free', 'paid'].includes(key) !== back;
  return (
    <div className="scroll"><table className="table dense agent-table">
      <thead><tr>{COLUMNS.map(([key, title]) => <th key={key} scope="col" aria-sort={sort === key ? (down(key) ? 'descending' : 'ascending') : undefined}><button onClick={() => onSort(key)}>{title}{sort === key ? <span aria-hidden="true"> {down(key) ? '↓' : '↑'}</span> : null}</button></th>)}<th scope="col">Tags</th></tr></thead>
      <tbody>{list.map((one) => {
        const { agent, connection, free } = one;
        return (
          <tr key={agent.id}>
            <td><span className="row name-cell"><Tick agent={agent} tick={tick} size={24} /><a href={`#/agents/${agent.id}`}><strong>{agent.name}</strong></a><Star agent={agent} onStar={onStar} />{agent.sunsetAt ? <span className="chip idle">Sunset</span> : null}</span></td>
            <td>{agent.model}</td><td>{connection?.name ?? 'missing'}</td><td><FreeChip free={free} /></td><td className="nowrap"><Price one={one} /></td><td><Paid agent={agent} /></td>
            <td>{agent.runs}</td><td className="nowrap">{agent.lastRunAt ? day(agent.lastRunAt) : <span className="muted">Never</span>}</td><td className="nowrap">{day(agent.createdAt)}</td>
            <td><BadgeCounts counts={agent.badges} badges={badges} small /></td><td>{agent.tags.join(', ')}</td>
          </tr>
        );
      })}</tbody>
    </table></div>
  );
}

function AgentCards({ list, badges, tick, onStar }: ListProps) {
  return (
    <ul className="agent-cards">
      {list.map(({ agent, connection, free }, index) => (
        <li key={agent.id}>
          <div className="row"><Tick agent={agent} tick={tick} size={40} /><div className="grow-none"><a className="list-name" href={`#/agents/${agent.id}`}>{agent.name}</a>{agent.sunsetAt ? <span className="chip idle">Sunset</span> : null}<div className="small muted one-line">{agent.model}</div></div><Star agent={agent} onStar={onStar} /></div>
          <p className="two-lines small">{agent.description || <span className="muted">No description</span>}</p>
          <div className="marks-cell"><FreeChip free={free} />{agent.tags.map((tag) => <span key={tag} className="chip">{tag}</span>)}<BadgeCounts counts={agent.badges} badges={badges} small /></div>
          <div className="small row between"><span><Price one={list[index]!} /></span><strong><Paid agent={agent} /></strong></div>
          <div className="small muted">{connection?.name ?? 'Missing connection'} · {lastUsed(agent)}</div>
        </li>
      ))}
    </ul>
  );
}

export function AgentForm({ agent, agents, connections, onDone, onSuccessor }: { agent: AgentView | null; agents: AgentView[]; connections: ConnectionView[]; /** Given the id of an agent that was just made. */ onDone: (id?: string) => void; /** Make a successor instead of changing this one. */ onSuccessor?: () => void }) {
  const usable = connections.filter((connection) => connection.models.length > 0);
  const [name, setName] = useState(agent?.name ?? '');
  const [connectionId, setConnectionId] = useState(agent?.connectionId ?? usable[0]?.id ?? '');
  const models = connections.find((connection) => connection.id === connectionId)?.models.filter((model) => model.enabled) ?? [];
  const [model, setModel] = useState(agent?.model ?? models[0]?.model ?? '');
  const [instructions, setInstructions] = useState(agent?.instructions ?? '');
  // Changes made by hand belong to the model they were made for.
  const [byHand, setByHand] = useState<{ model: string; values: Capabilities }>({ model: `${agent?.connectionId} ${agent?.model}`, values: agent?.capabilitiesByHand ?? {} });
  // undefined leaves the saved picture alone, null goes back to the default block.
  const [tags, setTags] = useState<string[]>(agent?.tags ?? []);
  const [picture, setPicture] = useState<string | null | undefined>(undefined);
  const [mayMove, setMayMove] = useState(agent?.mayMove ?? true);
  const [lead, setLead] = useState(agent?.lead ? JSON.stringify(agent.lead) : '');
  // What makes a locked agent who it is can only be changed once it is unlocked.
  const [unlocked, setUnlocked] = useState(false);
  const [unlock, setUnlock] = useState<Unlock>({ kind: '', reason: '' });
  const [settings, setSettings] = useState<ModelSettings & { extraText?: string }>(agent?.settings ?? {});
  const [asDecision, setAsDecision] = useState(agent?.kind === 'decision');
  const [description, setDescription] = useState('');
  // null until something is changed, so that saving the rest of the form says nothing about them.
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const action = useAction();
  // The server gives a new agent the first block nobody has; show the same one here.
  let look = agent?.look ?? 0;
  if (!agent) while (agents.some((other) => other.look === look)) look += 1;
  const hasPicture = picture === undefined ? !!agent?.picture : picture !== null;
  const chosenModel = models.some((candidate) => candidate.model === model) ? model : models[0]?.model ?? '';
  const modelKey = `${connectionId} ${chosenModel}`;
  const capabilitiesByHand = byHand.model === modelKey ? byHand.values : {};

  const leaders = decisionModels(connections);
  const chosenLead = leaders.some((one) => one.key === lead) ? lead : '';
  const about = models.find((candidate) => candidate.model === chosenModel);
  // A model that does both is what the agent is made to be.
  const isDecider = !!about?.decision && (!about.writes || asDecision);
  // One that does a single thing: what, or null.
  const maker = about && !about.decision && about.kinds[0] !== 'full' ? about.kinds[0]! : null;
  const locked = !!agent?.locked;
  const frozen = locked && !unlocked;
  const modelWords = (id: string, name: string) => `${name} on ${connections.find((connection) => connection.id === id)?.name ?? 'a missing connection'}`;
  const hand = (values: Capabilities) => Object.entries(values).filter(([, value]) => value !== undefined).map(([key, value]) => `${key}: ${value ? 'yes' : 'no'}`).sort().join(', ');
  const leadWords = (key: string) => leaders.find((one) => one.key === key)?.text ?? '';
  const modelChanged = !!agent && (agent.connectionId !== connectionId || agent.model !== chosenModel);
  const changes = !agent || !locked ? [] : [
    ...(agent.name !== name.trim() ? [{ field: 'name', before: agent.name, after: name.trim() }] : []),
    ...(modelChanged ? [{ field: 'model', before: modelWords(agent.connectionId, agent.model), after: modelWords(connectionId, chosenModel) }] : []),
    ...(agent.instructions !== instructions ? [{ field: 'instructions', before: agent.instructions, after: instructions }] : []),
    ...(hand(modelChanged ? {} : agent.capabilitiesByHand) !== hand(capabilitiesByHand) ? [{ field: 'capabilities', before: hand(agent.capabilitiesByHand), after: hand(capabilitiesByHand) }] : []),
    ...(settingsLine(modelChanged ? {} : { ...agent.settings, fast: undefined }) !== settingsLine({ ...settings, fast: undefined }) ? [{ field: 'settings', before: settingsLine({ ...agent.settings, fast: undefined }) || 'As its provider has it', after: settingsLine({ ...settings, fast: undefined }) || 'As its provider has it' }] : []),
    ...(!modelChanged && (agent.kind === 'decision') !== isDecider ? [{ field: 'kind', before: agent.kind === 'decision' ? 'Only answers' : 'Reads and writes', after: isDecider ? 'Only answers' : 'Reads and writes' }] : []),
    ...((agent.lead ? JSON.stringify(agent.lead) : '') !== chosenLead ? [{ field: 'lead', before: agent.lead ? leadWords(JSON.stringify(agent.lead)) || agent.lead.model : '', after: leadWords(chosenLead) }] : []),
  ];

  const save = () => action.run(async () => {
    const body = { name, connectionId, model: chosenModel, instructions, picture, capabilitiesByHand, tags, mayMove, settings: isDecider || maker ? {} : cleaned(settings), kind: about?.writes && about.decision && asDecision ? 'decision' : null, ...(agent ? {} : { description }), ...(skills ? { skills: namedSkills(skills) } : {}), lead: chosenLead && !isDecider && !maker ? JSON.parse(chosenLead) : null, ...(changes.length ? { unlock } : {}) };
    if (agent) await api('PATCH', `/agents/${agent.id}`, body);
    onDone(agent ? undefined : (await api<{ id: string }>('POST', '/agents', body)).id);
  });

  return (
    <div className={agent ? 'card form agent-form' : 'agent-form'}>
      {agent ? <h2>Edit {agent.name}</h2> : null}
      <div className="picture-field">
        <AgentIcon agent={{ look, picture: agent?.picture ?? null }} src={picture} size={56} />
        <div className="helped">
          <div className="row wrap">
            <label className="btn upload">
              {hasPicture ? 'Change picture' : 'Upload a picture'}
              <input
                type="file"
                accept="image/*"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void action.run(async () => setPicture(await squarePicture(file)));
                }}
              />
            </label>
            {hasPicture ? <button className="btn" onClick={() => setPicture(null)}>Use the default block</button> : null}
          </div>
          <Hint about="pictures">Optional. Any image, cropped to a square. The agent keeps its block's colours around the picture. Only you see it; it is never sent to a model.</Hint>
        </div>
      </div>
      {locked ? (
        <div className="notice lock">
          <span><strong>Locked.</strong> {agent!.name} has been on {count(agent!.runs, 'run')}. Its name, model, instructions and the corrections to its capabilities stay as they were, so that a change in how it behaves can be traced to a change in the app, the run or the team. Its picture, tags, skills, languages and whether it may move can be changed freely.</span>
          {frozen ? <button className="btn" onClick={() => setUnlocked(true)}>Unlock</button> : null}
        </div>
      ) : agent ? null : <p className="small muted">An agent locks when it makes its first model call on a run. From then on its name, model and instructions are changed only by unlocking it, and each change is marked in its timeline.</p>}
      <fieldset className="bare" disabled={frozen}>
      <div className="fields">
        <label>Name
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="How teammates address this agent" />
        </label>
        <label>Provider connection
          <select value={connectionId} onChange={(event) => setConnectionId(event.target.value)}>
            {usable.map((connection) => <option key={connection.id} value={connection.id}>{connection.name}</option>)}
          </select>
        </label>
        <label>Model
          <select value={chosenModel} onChange={(event) => setModel(event.target.value)}>
            {models.map((candidate) => <option key={candidate.model} value={candidate.model}>{candidate.model}</option>)}
          </select>
        </label>
        {chosenModel ? <p className="full small muted"><ModelLine connection={connections.find((connection) => connection.id === connectionId)} model={chosenModel} /> <a href={modelLink(chosenModel)}>Your history with it</a></p> : null}
        {about?.decision && about.writes ? (
          <label>What it does here
            <select value={asDecision ? 'decision' : 'full'} onChange={(event) => setAsDecision(event.target.value === 'decision')}><option value="full">Reads, writes and uses tools</option><option value="decision">Only answers, as a decision model</option></select>
          </label>
        ) : null}
        {isDecider || maker || !about ? null : <SettingsFields model={about} settings={settings} onChange={setSettings} />}
        {isDecider ? <p className="full small">This is a decision model. It stands by until the team activates it. From then on it acknowledges posts, answers yes or no and picks from choices, with its probability shown, and it votes. It cannot post, change files, lead or make the handoff.</p> : null}
        {maker ? <p className="full small">{maker in KIND_DOES ? `This one ${KIND_DOES[maker as 'image']}. It stands by, does what the team asks, gives back the result and stands by again. It is no teammate, and reads nothing else.` : 'The app has no use for this model on a run yet.'}</p> : null}
        {agent ? null : <label className="full">Description<textarea rows={2} value={description} onChange={(event) => setDescription(event.target.value)} placeholder="For you: what it is good at. A run can show it to teammates if you choose so." /></label>}
        {maker === 'transcribe' || maker === 'document' ? null : <label className="full">{maker === 'speech' ? 'Voice' : 'Instructions'}
          {maker === 'speech' ? <input value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder="A voice your provider has, such as alloy" />
            : <textarea rows={5} value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder={maker ? 'Added to every task, such as a style that all its pictures share.' : 'Context, role or personality. Only this agent sees it.'} />}
        </label>}
        {!isDecider && !maker && (leaders.length || chosenLead) ? (
          <label className="full">Led by a decision model 
            <select value={chosenLead} onChange={(event) => setLead(event.target.value)}><option value="">No</option>{leaders.map((one) => <option key={one.key} value={one.key}>{one.text}</option>)}</select>
            <Hint about="agents led by a decision model">The decision model picks each next step from the tools and teammates there are, and this agent's own model writes what the step needs. The two together are one agent and are locked together. Compare it with the same model working alone.</Hint>
          </label>
        ) : null}
      </div>
      {maker ? null : <CapabilityFields
        detected={models.find((candidate) => candidate.model === chosenModel)?.capabilities ?? {}}
        byHand={capabilitiesByHand}
        onChange={(values) => setByHand({ model: modelKey, values })}
      />}
      </fieldset>
      {locked && unlocked ? (changes.length
        ? <UnlockPanel agent={agent!} changes={changes} unlock={unlock} onChange={setUnlock} modelChanged={modelChanged} onSuccessor={onSuccessor} />
        : <p className="notice">Unlocked. Change what needs changing above. You are then asked whether it is a correction or a real change.</p>) : null}
      <div className="fields">
        <SkillFields skills={skills ?? (Array.isArray(agent?.skills) ? agent.skills : [])} onChange={setSkills} />
        <TagField tags={tags} known={tagCounts(agents).map(([tag]) => tag)} onChange={setTags} />
        {isDecider || maker ? null : (
          <label className="check full"><input type="checkbox" checked={!mayMove} onChange={(event) => setMayMove(!event.target.checked)} /> <span>Never goes on with another model<br /><span className="muted small">A run can let an agent whose free usage is gone go on with another model. That changes who it is for the rest of that run. With this ticked, this agent stops instead, and its work can go to another agent.</span></span></label>
        )}
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy || (changes.length > 0 && !unlock.kind)} onClick={save}>{changes.length ? 'Save, mark it and lock again' : 'Save'}</button>
        <button className="btn" onClick={() => onDone()}>Cancel</button>
        {changes.length && !unlock.kind ? <span className="small muted">Say first whether this is a correction or a real change.</span> : null}
      </div>
    </div>
  );
}
