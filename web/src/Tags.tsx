import { useState } from 'react';
import { api, count, useAction } from './api';

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: 'base' });

/** Every tag in use with the number of agents that have it. */
export function tagCounts(agents: Array<{ tags: string[] }>): Array<[tag: string, agents: number]> {
  const counts = new Map<string, number>();
  for (const agent of agents) for (const tag of agent.tags) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  return [...counts].sort((a, b) => byName(a[0], b[0]));
}

/** Choosing tags to narrow a list of agents. With several, an agent needs them all. */
export function TagFilter({ agents, chosen, onChange }: { agents: Array<{ tags: string[] }>; chosen: string[]; onChange: (tags: string[]) => void }) {
  const tags = tagCounts(agents);
  if (!tags.length) return null;
  return (
    <div className="row wrap tags" role="group" aria-label="Show agents with a tag">
      {tags.map(([tag, amount]) => (
        <button key={tag} type="button" className={`btn chipbtn ${chosen.includes(tag) ? 'on' : ''}`} aria-pressed={chosen.includes(tag)} onClick={() => onChange(chosen.includes(tag) ? chosen.filter((other) => other !== tag) : [...chosen, tag])}>{tag} {amount}</button>
      ))}
    </div>
  );
}

/** The tags of one agent, in its form. */
export function TagField({ tags, known, onChange }: { tags: string[]; known: string[]; onChange: (tags: string[]) => void }) {
  const [text, setText] = useState('');
  const has = (tag: string) => tags.some((other) => other.toLowerCase() === tag.toLowerCase());
  const add = () => {
    const more = text.split(',').map((tag) => tag.replace(/\s+/g, ' ').trim()).filter((tag) => tag && !has(tag));
    if (more.length) onChange([...tags, ...more]);
    setText('');
  };
  const others = known.filter((tag) => !has(tag));
  return (
    <div className="field full">
      <label htmlFor="agent-tags">Tags</label>
      <div className="row wrap tags">
        {tags.map((tag) => <button key={tag} type="button" className="btn chipbtn on" aria-label={`Remove the tag ${tag}`} onClick={() => onChange(tags.filter((other) => other !== tag))}>{tag} <span aria-hidden="true">×</span></button>)}
        <input id="agent-tags" value={text} maxLength={120} placeholder="Add a tag" onChange={(event) => setText(event.target.value)} onBlur={add}
          onKeyDown={(event) => { if (event.key === 'Enter' || event.key === ',') { event.preventDefault(); add(); } }} />
      </div>
      {others.length ? <div className="row wrap tags">{others.map((tag) => <button key={tag} type="button" className="btn chipbtn" aria-label={`Add the tag ${tag}`} onClick={() => onChange([...tags, tag])}>+ {tag}</button>)}</div> : null}
      <span className="hint">For your own use: to find agents and put a whole group on a team. Agents are never told of them.</span>
    </div>
  );
}

/** For the agents picked in the list: give them a tag or take one away. */
export function TagSelected({ ids, known, onDone }: { ids: string[]; known: string[]; onDone: () => void }) {
  const [tag, setTag] = useState('');
  const action = useAction();
  const set = (on: boolean) => action.run(async () => { await api('POST', '/tags', { agentIds: ids, tag, on }); setTag(''); });
  return (
    <div className="notice">
      <strong>{count(ids.length, 'agent')} selected</strong>
      <input aria-label="Tag" list="known-tags" maxLength={30} placeholder="Tag" value={tag} onChange={(event) => setTag(event.target.value)} />
      <datalist id="known-tags">{known.map((name) => <option key={name} value={name} />)}</datalist>
      <button className="btn" disabled={!tag.trim() || !ids.length || action.busy} onClick={() => set(true)}>Add tag</button>
      <button className="btn" disabled={!tag.trim() || !ids.length || action.busy} onClick={() => set(false)}>Remove tag</button>
      <button className="btn link" onClick={onDone}>Done</button>
      {action.error ? <span className="error">{action.error}</span> : null}
    </div>
  );
}

/** Rename and delete tags everywhere at once. */
export function EditTags({ agents }: { agents: Array<{ tags: string[] }> }) {
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  const action = useAction();
  const tags = tagCounts(agents);
  if (!tags.length) return null;
  return (
    <details className="page-foot">
      <summary className="muted">Edit tags ({tags.length})</summary>
      <ul className="plain">
        {tags.map(([tag, amount]) => (
          <li key={tag}>
            {renaming?.from === tag ? (
              <form className="row" onSubmit={(event) => { event.preventDefault(); void action.run(async () => { await api('POST', '/tags/rename', renaming); setRenaming(null); }); }}>
                <input autoFocus aria-label={`New name for ${tag}`} maxLength={30} value={renaming.to} onChange={(event) => setRenaming({ from: tag, to: event.target.value })} />
                <button className="btn" disabled={!renaming.to.trim() || action.busy}>Save</button>
                <button type="button" className="btn link" onClick={() => setRenaming(null)}>Cancel</button>
              </form>
            ) : (
              <>
                <span>{tag} <span className="small muted">{count(amount, 'agent')}</span></span>
                <span className="row">
                  <button className="btn link small" onClick={() => setRenaming({ from: tag, to: tag })}>Rename</button>
                  <button className="btn link small" disabled={action.busy} onClick={() => { if (window.confirm(`Take the tag ${tag} off ${count(amount, 'agent')}? The agents stay.`)) void action.run(() => api('POST', '/tags/delete', { tag })); }}>Delete</button>
                </span>
              </>
            )}
          </li>
        ))}
      </ul>
      {action.error ? <p className="error">{action.error}</p> : null}
    </details>
  );
}
