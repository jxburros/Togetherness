import { useState } from 'react';
import { api, useAction, useLive } from './api';
import { AgentIcon, type Look } from './Blocks';
import { CapabilityFields, CapabilityList, type Capabilities } from './Capabilities';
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
}

export function capabilitiesOf(agent: AgentView, connection: ConnectionView | undefined): Capabilities {
  return { ...connection?.models.find((model) => model.model === agent.model)?.capabilities, ...agent.capabilitiesByHand };
}

export function Agents() {
  const agents = useLive<AgentView[]>('/agents', ['agents']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers']);
  const [editing, setEditing] = useState<AgentView | 'new' | null>(null);
  const action = useAction();
  const byId = new Map((connections.data ?? []).map((connection) => [connection.id, connection]));

  return (
    <section>
      <div className="row between">
        <h1>Agents</h1>
        <button className="btn primary" disabled={!connections.data?.some((connection) => connection.models.length)} onClick={() => setEditing('new')}>Add agent</button>
      </div>
      <p className="muted">An agent is a name, a model, and one free-form instructions field for context, role or personality. A run takes its own copy of these when it starts.</p>
      {connections.data && !connections.data.some((connection) => connection.models.length) ? <div className="empty">Add a provider connection with at least one model first.</div> : null}
      {editing && connections.data ? <AgentForm agent={editing === 'new' ? null : editing} agents={agents.data ?? []} connections={connections.data} onDone={() => setEditing(null)} /> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      {agents.data?.length === 0 && !editing ? <div className="empty">No agents yet.</div> : null}
      <div className="cards">
        {agents.data?.map((agent) => {
          const connection = byId.get(agent.connectionId);
          return (
            <div className="card" key={agent.id}>
              <div className="row between">
                <div className="row">
                  <AgentIcon agent={agent} size={64} />
                  <div>
                    <div className="agent-name">{agent.name}</div>
                    <div className="muted small">{connection?.name ?? 'missing connection'} · <code>{agent.model}</code></div>
                  </div>
                </div>
                <div className="row">
                  <button className="btn" onClick={() => setEditing(agent)}>Edit</button>
                  <button className="btn danger" onClick={() => { if (window.confirm(`Delete ${agent.name}?`)) void action.run(() => api('DELETE', `/agents/${agent.id}`)); }}>Delete</button>
                </div>
              </div>
              <div className="small"><span className="muted">Can do:</span> <CapabilityList capabilities={capabilitiesOf(agent, connection)} /></div>
              <p className="pre">{agent.instructions || <span className="muted">No instructions.</span>}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function AgentForm({ agent, agents, connections, onDone }: { agent: AgentView | null; agents: AgentView[]; connections: ConnectionView[]; onDone: () => void }) {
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
    else await api('POST', '/agents', body);
    onDone();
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
        <button className="btn" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}
