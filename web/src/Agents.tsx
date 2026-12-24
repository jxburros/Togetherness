import { useState } from 'react';
import { matches } from './AgentPicker';
import { api, count, day, useAction, useLive } from './api';
import { AgentIcon, type Look } from './Blocks';
import { CapabilityFields, type Capabilities } from './Capabilities';
import { Retiring, factsLine } from './ModelFacts';
import { squarePicture } from './picture';
import type { ConnectionView } from './Providers';

export interface AgentView extends Look {
  id: string;
  name: string;
  connectionId: string;
  model: string;
  instructions: string;
  /** Only what the user set; the rest follows from the model. */
  capabilitiesByHand: Capabilities;
  runs: number;
  lastRunAt: number | null;
  diaryEntries: number;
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

type Sort = 'recent' | 'name' | 'runs';
const SORTS: Array<[Sort, string]> = [['recent', 'Used last'], ['name', 'Name'], ['runs', 'Most runs']];
const SORT_KEY = 'togetherness.agentSort';

/** Every agent, one short row each. The rest is on the agent's own page. */
export function Agents({ go }: { go: (route: string) => void }) {
  const agents = useLive<AgentView[]>('/agents', ['agents', 'runs', 'history']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers']);
  const deleted = useLive<Array<Look & { id: string; name: string; model: string; runs: number }>>('/agents/deleted', ['agents', 'history']);
  const [adding, setAdding] = useState(false);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<Sort>(() => SORTS.find(([key]) => key === window.localStorage.getItem(SORT_KEY))?.[0] ?? 'recent');
  const names = new Map((connections.data ?? []).map((connection) => [connection.id, connection.name]));
  const connectionName = (agent: AgentView) => names.get(agent.connectionId) ?? 'missing connection';
  const ready = connections.data?.some((connection) => connection.models.length);
  const byName = (a: AgentView, b: AgentView) => a.name.localeCompare(b.name);
  const orders: Record<Sort, (a: AgentView, b: AgentView) => number> = {
    recent: (a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0) || byName(a, b),
    name: byName,
    runs: (a, b) => b.runs - a.runs || byName(a, b),
  };
  const shown = (agents.data ?? []).filter((agent) => matches(agent, connectionName(agent), search)).sort(orders[sort]);

  return (
    <section>
      <div className="row between">
        <h1>Agents</h1>
        <button className="btn primary" disabled={!ready} onClick={() => setAdding(true)}>Add agent</button>
      </div>
      {connections.data && !ready ? <div className="empty">Add a provider connection with at least one model first.</div> : null}
      {adding && connections.data ? <AgentForm agent={null} agents={agents.data ?? []} connections={connections.data} onDone={(id) => { setAdding(false); if (id) go(`/agents/${id}`); }} /> : null}
      {agents.data?.length === 0 && !adding ? <div className="empty">No agents yet. An agent is a name, a model and instructions.</div> : null}
      {agents.data && agents.data.length > 1 ? (
        <div className="row wrap list-tools">
          <input type="search" className="grow" aria-label="Find an agent" placeholder="Find by name, model, connection or instructions" value={search} onChange={(event) => setSearch(event.target.value)} />
          <label className="inline">Sort by
            <select value={sort} onChange={(event) => { setSort(event.target.value as Sort); window.localStorage.setItem(SORT_KEY, event.target.value); }}>
              {SORTS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
        </div>
      ) : null}
      {shown.length ? (
        <ul className="list">
          {shown.map((agent) => (
            <li key={agent.id} className="list-row agent-row">
              <AgentIcon agent={agent} size={48} />
              <div><a className="list-name" href={`#/agents/${agent.id}`}>{agent.name}</a><div className="small muted">{agent.model} · {connectionName(agent)}</div></div>
              <p className="two-lines small">{agent.instructions || <span className="muted">No instructions</span>}</p>
              <div className="small">{agent.runs ? <>{count(agent.runs, 'run')}, last {day(agent.lastRunAt!)}</> : <span className="muted">Not used yet</span>}{agent.diaryEntries ? <div className="muted">{agent.diaryEntries === 1 ? '1 diary entry' : `${agent.diaryEntries} diary entries`}</div> : null}</div>
            </li>
          ))}
        </ul>
      ) : null}
      {agents.data?.length && !shown.length ? <p className="muted">No agent matches “{search}”.</p> : null}
      {deleted.data?.length ? (
        <details className="page-foot">
          <summary className="muted">Deleted agents ({deleted.data.length})</summary>
          <ul className="plain">{deleted.data.map((agent) => <li key={agent.id}><a className="face" href={`#/agents/${agent.id}`}><AgentIcon agent={agent} size={26} /> {agent.name}</a><span className="small muted">{count(agent.runs, 'run')}</span></li>)}</ul>
        </details>
      ) : null}
    </section>
  );
}

export function AgentForm({ agent, agents, connections, onDone }: { agent: AgentView | null; agents: AgentView[]; connections: ConnectionView[]; /** Given the id of an agent that was just made. */ onDone: (id?: string) => void }) {
  const usable = connections.filter((connection) => connection.models.length > 0);
  const [name, setName] = useState(agent?.name ?? '');
  const [connectionId, setConnectionId] = useState(agent?.connectionId ?? usable[0]?.id ?? '');
  const models = connections.find((connection) => connection.id === connectionId)?.models.filter((model) => model.enabled) ?? [];
  const [model, setModel] = useState(agent?.model ?? models[0]?.model ?? '');
  const [instructions, setInstructions] = useState(agent?.instructions ?? '');
  // Changes made by hand belong to the model they were made for.
  const [byHand, setByHand] = useState<{ model: string; values: Capabilities }>({ model: `${agent?.connectionId} ${agent?.model}`, values: agent?.capabilitiesByHand ?? {} });
  // undefined leaves the saved picture alone, null goes back to the default block.
  const [picture, setPicture] = useState<string | null | undefined>(undefined);
  const action = useAction();
  // The server gives a new agent the first block nobody has; show the same one here.
  let look = agent?.look ?? 0;
  if (!agent) while (agents.some((other) => other.look === look)) look += 1;
  const hasPicture = picture === undefined ? !!agent?.picture : picture !== null;
  const chosenModel = models.some((candidate) => candidate.model === model) ? model : models[0]?.model ?? '';
  const modelKey = `${connectionId} ${chosenModel}`;
  const capabilitiesByHand = byHand.model === modelKey ? byHand.values : {};

  const save = () => action.run(async () => {
    const body = { name, connectionId, model: chosenModel, instructions, picture, capabilitiesByHand };
    if (agent) await api('PATCH', `/agents/${agent.id}`, body);
    onDone(agent ? undefined : (await api<{ id: string }>('POST', '/agents', body)).id);
  });

  return (
    <div className="card form">
      <h2>{agent ? `Edit ${agent.name}` : 'New agent'}</h2>
      <div className="picture-field">
        <AgentIcon agent={{ look, picture: agent?.picture ?? null }} src={picture} size={88} />
        <div>
          <div className="row wrap">
            <label className="btn upload">
              {hasPicture ? 'Change picture' : 'Upload a picture'}
              <input
                type="file"
                accept="image/*"
                aria-describedby="picture-hint"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) void action.run(async () => setPicture(await squarePicture(file)));
                }}
              />
            </label>
            {hasPicture ? <button className="btn" onClick={() => setPicture(null)}>Use the default block</button> : null}
          </div>
          <p id="picture-hint" className="hint">Optional. Any image, cropped to a square. The agent keeps its block's colours around the picture and in the quilt. Only you see it; it is never sent to a model.</p>
        </div>
      </div>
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
        {chosenModel ? <p className="full small muted"><ModelLine connection={connections.find((connection) => connection.id === connectionId)} model={chosenModel} /></p> : null}
        <label className="full">Instructions
          <textarea rows={6} value={instructions} onChange={(event) => setInstructions(event.target.value)} placeholder="Context, role or personality. Only this agent sees it." />
        </label>
      </div>
      <CapabilityFields
        detected={models.find((candidate) => candidate.model === chosenModel)?.capabilities ?? {}}
        byHand={capabilitiesByHand}
        onChange={(values) => setByHand({ model: modelKey, values })}
      />
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy} onClick={save}>Save</button>
        <button className="btn" onClick={() => onDone()}>Cancel</button>
      </div>
    </div>
  );
}
