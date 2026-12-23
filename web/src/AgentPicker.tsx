import { useState } from 'react';
import type { AgentView } from './Agents';
import { AgentIcon } from './Blocks';

export const matches = (agent: AgentView, connectionName: string, search: string) => {
  const text = `${agent.name} ${agent.model} ${connectionName} ${agent.instructions}`.toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => text.includes(word));
};

const FEW = 8;

/** Choosing a team: small tiles with a name, a model and the start of the instructions, those used last first. */
export function AgentPicker({ agents, connectionName, chosen, onChange }: { agents: AgentView[]; connectionName: (agent: AgentView) => string; chosen: string[]; onChange: (ids: string[]) => void }) {
  const [search, setSearch] = useState('');
  const sorted = [...agents].sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0) || a.name.localeCompare(b.name));
  const shown = sorted.filter((agent) => matches(agent, connectionName(agent), search));
  const picked = chosen.map((id) => agents.find((agent) => agent.id === id)).filter((agent): agent is AgentView => !!agent);
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id]);
  return (
    <div className="picker">
      {agents.length > FEW ? (
        <div className="picker-top">
          <input type="search" aria-label="Find an agent" placeholder="Find by name, model or instructions" value={search} onChange={(event) => setSearch(event.target.value)} />
          <div className="row wrap" aria-label="Chosen agents" role="group">
            {picked.length ? picked.map((agent) => (
              <button key={agent.id} className="btn chipbtn face" aria-label={`Remove ${agent.name}`} onClick={() => toggle(agent.id)}><AgentIcon agent={agent} size={20} /> {agent.name} <span aria-hidden="true">×</span></button>
            )) : <span className="muted small">Nobody chosen yet</span>}
          </div>
        </div>
      ) : null}
      <div className="tiles">
        {shown.map((agent) => (
          <label key={agent.id} className="tile">
            <input type="checkbox" checked={chosen.includes(agent.id)} onChange={() => toggle(agent.id)} />
            <AgentIcon agent={agent} size={36} />
            <span className="tile-text">
              <span><strong>{agent.name}</strong><span className="small muted">{agent.model}</span></span>
              <span className="small">{agent.instructions || <span className="muted">No instructions</span>}</span>
            </span>
          </label>
        ))}
      </div>
      {shown.length === 0 && agents.length ? <p className="muted">No agent matches “{search}”.</p> : null}
    </div>
  );
}
