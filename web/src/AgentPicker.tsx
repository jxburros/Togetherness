import { useState } from 'react';
import type { AgentView } from './Agents';
import { AgentIcon } from './Blocks';
import { TagFilter } from './Tags';

export const matches = (agent: AgentView, connectionName: string, search: string) => {
  const text = `${agent.name} ${agent.model} ${connectionName} ${agent.tags.join(' ')} ${agent.instructions}`.toLowerCase();
  return search.toLowerCase().split(/\s+/).every((word) => text.includes(word));
};

const FEW = 8;

/** Choosing a team: small tiles with a name, a model and the start of the instructions, those used last first. */
export function AgentPicker({ agents, connectionName, chosen, onChange }: { agents: AgentView[]; connectionName: (agent: AgentView) => string; chosen: string[]; onChange: (ids: string[]) => void }) {
  const [search, setSearch] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const sorted = [...agents].sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0) || a.name.localeCompare(b.name));
  // A tag that was just taken off its last agent no longer narrows anything.
  const wanted = tags.filter((tag) => agents.some((agent) => agent.tags.includes(tag)));
  const shown = sorted.filter((agent) => matches(agent, connectionName(agent), search) && wanted.every((tag) => agent.tags.includes(tag)));
  const missing = shown.filter((agent) => !chosen.includes(agent.id));
  const picked = chosen.map((id) => agents.find((agent) => agent.id === id)).filter((agent): agent is AgentView => !!agent);
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id]);
  return (
    <div className="picker">
      {agents.length > FEW ? (
        <div className="picker-top">
          <input type="search" aria-label="Find an agent" placeholder="Find by name, tag, model or instructions" value={search} onChange={(event) => setSearch(event.target.value)} />
          <div className="row wrap" aria-label="Chosen agents" role="group">
            {picked.length ? picked.map((agent) => (
              <button key={agent.id} className="btn chipbtn face" aria-label={`Remove ${agent.name}`} onClick={() => toggle(agent.id)}><AgentIcon agent={agent} size={20} /> {agent.name} <span aria-hidden="true">×</span></button>
            )) : <span className="muted small">Nobody chosen yet</span>}
          </div>
        </div>
      ) : null}
      <div className="row wrap tag-row">
        <TagFilter agents={agents} chosen={wanted} onChange={setTags} />
        {wanted.length && shown.length ? (missing.length
          ? <button type="button" className="btn" onClick={() => onChange([...chosen, ...missing.map((agent) => agent.id)])}>Add {missing.length === 1 ? missing[0]!.name : `all ${missing.length}`}</button>
          : <button type="button" className="btn" onClick={() => onChange(chosen.filter((id) => !shown.some((agent) => agent.id === id)))}>Take {shown.length === 1 ? shown[0]!.name : `all ${shown.length}`} off</button>) : null}
      </div>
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
      {shown.length === 0 && agents.length ? <p className="muted">No agent matches{search ? ` “${search}”` : ' all of these tags'}.</p> : null}
    </div>
  );
}
