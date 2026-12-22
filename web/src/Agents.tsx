import { useState } from 'react';
import { api, useAction, useLive } from './api';
import type { ConnectionView } from './Providers';

export interface AgentView {
  id: string;
  name: string;
  connectionId: string;
  model: string;
  instructions: string;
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
      {editing && connections.data ? <AgentForm agent={editing === 'new' ? null : editing} connections={connections.data} onDone={() => setEditing(null)} /> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      {agents.data?.length === 0 && !editing ? <div className="empty">No agents yet.</div> : null}
      <div className="cards">
        {agents.data?.map((agent) => {
          const connection = byId.get(agent.connectionId);
          return (
            <div className="card" key={agent.id}>
              <div className="row between">
                <h2>{agent.name}</h2>
                <div className="row">
                  <button className="btn" onClick={() => setEditing(agent)}>Edit</button>
                  <button className="btn danger" onClick={() => { if (window.confirm(`Delete ${agent.name}?`)) void action.run(() => api('DELETE', `/agents/${agent.id}`)); }}>Delete</button>
                </div>
              </div>
              <div className="muted small">{connection?.name ?? 'missing connection'} · <code>{agent.model}</code></div>
              <p className="pre">{agent.instructions || <span className="muted">No instructions.</span>}</p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

function AgentForm({ agent, connections, onDone }: { agent: AgentView | null; connections: ConnectionView[]; onDone: () => void }) {
  const usable = connections.filter((connection) => connection.models.length > 0);
  const [name, setName] = useState(agent?.name ?? '');
  const [connectionId, setConnectionId] = useState(agent?.connectionId ?? usable[0]?.id ?? '');
  const models = connections.find((connection) => connection.id === connectionId)?.models.filter((model) => model.enabled) ?? [];
  const [model, setModel] = useState(agent?.model ?? models[0]?.model ?? '');
  const [instructions, setInstructions] = useState(agent?.instructions ?? '');
  const action = useAction();
  const chosenModel = models.some((candidate) => candidate.model === model) ? model : models[0]?.model ?? '';

  const save = () => action.run(async () => {
    const body = { name, connectionId, model: chosenModel, instructions };
    if (agent) await api('PATCH', `/agents/${agent.id}`, body);
    else await api('POST', '/agents', body);
    onDone();
  });

  return (
    <div className="card form">
      <h2>{agent ? `Edit ${agent.name}` : 'New agent'}</h2>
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
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy} onClick={save}>Save</button>
        <button className="btn" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}
