import { useState } from 'react';
import type { AgentView } from './Agents';
import { AgentIcon } from './Blocks';
import { FreeChip } from './Free';
import type { ConnectionView } from './Providers';
import { TagFilter } from './Tags';
import { KIND_DOES, KIND_WORDS, NO_FILTERS, SORTS, listed, matches, sorted, type Sort } from './agent-list';

const FEW = 8;

/** Choosing a team: small tiles with a name, a model and the start of the instructions, those used last first. */
export function AgentPicker({ agents: everyone, connections, chosen, onChange }: { agents: AgentView[]; connections: ConnectionView[]; chosen: string[]; onChange: (ids: string[]) => void }) {
  const [search, setSearch] = useState('');
  const [tags, setTags] = useState<string[]>([]);
  const [sort, setSort] = useState<Sort>('recent');
  const [freeNow, setFreeNow] = useState(false);
  const [starred, setStarred] = useState(false);
  // One that was chosen before it was archived can still be seen and taken off.
  // A sunset agent joins no new run.
  const agents = everyone.filter((agent) => (!agent.archived && !agent.sunsetAt) || chosen.includes(agent.id));
  const all = listed(agents, connections);
  // A tag that was just taken off its last agent no longer narrows anything.
  const wanted = tags.filter((tag) => agents.some((agent) => agent.tags.includes(tag)));
  const entries = sorted(all.filter((one) => matches(one, { ...NO_FILTERS, search, tags: wanted, starred, free: freeNow ? 'now' : '' })), sort, false);
  const shown = entries.map((one) => one.agent);
  const missing = shown.filter((agent) => !chosen.includes(agent.id));
  const picked = chosen.map((id) => agents.find((agent) => agent.id === id)).filter((agent): agent is AgentView => !!agent);
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((other) => other !== id) : [...chosen, id]);
  return (
    <div className="picker">
      {agents.length > FEW ? (
        <div className="picker-top">
          <div className="row wrap">
            <input type="search" className="grow" aria-label="Find an agent" placeholder="Find by name, tag, model or description" value={search} onChange={(event) => setSearch(event.target.value)} />
            <label className="inline">Sort by<select value={sort} onChange={(event) => setSort(event.target.value as Sort)}>{SORTS.map(([key, title]) => <option key={key} value={key}>{title}</option>)}</select></label>
          </div>
          <div className="row wrap" aria-label="Chosen agents" role="group">
            {picked.length ? picked.map((agent) => (
              <button key={agent.id} className="btn chipbtn face" aria-label={`Remove ${agent.name}`} onClick={() => toggle(agent.id)}><AgentIcon agent={agent} size={20} /> {agent.name} <span aria-hidden="true">×</span></button>
            )) : <span className="muted small">Nobody chosen yet</span>}
          </div>
        </div>
      ) : null}
      <div className="row wrap tag-row">
        {agents.some((agent) => agent.starred) ? <button type="button" className={`btn chipbtn ${starred ? 'on' : ''}`} aria-pressed={starred} onClick={() => setStarred(!starred)}>★ Starred</button> : null}
        {all.some((one) => one.free) ? <button type="button" className={`btn chipbtn ${freeNow ? 'on' : ''}`} aria-pressed={freeNow} onClick={() => setFreeNow(!freeNow)}>Free now</button> : null}
        <TagFilter agents={agents} chosen={wanted} onChange={setTags} />
        {(wanted.length || starred) && shown.length ? (missing.length
          ? <button type="button" className="btn" onClick={() => onChange([...chosen, ...missing.map((agent) => agent.id)])}>Add {missing.length === 1 ? missing[0]!.name : `all ${missing.length}`}</button>
          : <button type="button" className="btn" onClick={() => onChange(chosen.filter((id) => !shown.some((agent) => agent.id === id)))}>Take {shown.length === 1 ? shown[0]!.name : `all ${shown.length}`} off</button>) : null}
      </div>
      <div className="tiles">
        {entries.map(({ agent, free }) => (
          <label key={agent.id} className="tile">
            <input type="checkbox" checked={chosen.includes(agent.id)} onChange={() => toggle(agent.id)} />
            <AgentIcon agent={agent} size={36} />
            <span className="tile-text">
              <span><strong>{agent.name}</strong><span className="small muted">{agent.model}{agent.lead ? `, led by ${agent.lead.model}` : ''}</span></span>
              {agent.kind ? <span className="small">{KIND_WORDS[agent.kind]}: {KIND_DOES[agent.kind]}</span> : null}
              {free ? <span><FreeChip free={free} /></span> : null}
              <span className="small">{agent.description || (agent.kind ? '' : agent.instructions) || (agent.kind ? '' : <span className="muted">No description</span>)}</span>
            </span>
          </label>
        ))}
      </div>
      {shown.length === 0 && agents.length ? <p className="muted">No agent matches.</p> : null}
    </div>
  );
}
