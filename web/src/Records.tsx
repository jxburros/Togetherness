import { useState } from 'react';
import { api, count, day, useAction, useLive } from './api';
import { BadgeRecord } from './Badges';
import { LabelRecord } from './Decisions';
import { runName } from './Runs';

interface SavedTool {
  id: string; name: string; about: string; madeBy: string; madeAt: number; sealed: boolean; anonymous: boolean; entries: number; uses: number; dropped: boolean;
  run: { id: string | null; number: number | null; title: string | null };
  fields: string[];
  rules: Array<{ block: string; name: string; by: string; text: string }>;
}

/** What outlives runs: the badges you gave, the tools teams made, and labels to compare runs by. */
export function Records({ show }: { show: string }) {
  const kinds: Array<[string, string]> = [['', 'Badges'], ['tools', 'Tools teams made'], ['labels', 'Labels']];
  const shown = kinds.find(([key]) => key === show)?.[0] ?? '';
  return (
    <section>
      <h1>Records</h1>
      <nav className="subtabs" aria-label="Kinds of records">
        {kinds.map(([key, title]) => <a key={key} href={`#/records${key ? `/${key}` : ''}`} className={shown === key ? 'on' : ''} aria-current={shown === key ? 'true' : undefined}>{title}</a>)}
      </nav>
      {shown === 'tools' ? <SavedTools /> : shown === 'labels' ? <LabelRecord /> : <BadgeRecord />}
    </section>
  );
}

function SavedTools() {
  const { data, error } = useLive<SavedTool[]>('/space-tools', ['space-tools', 'runs']);
  const [search, setSearch] = useState('');
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const text = (tool: SavedTool) => `${tool.name} ${tool.about} ${tool.madeBy} ${tool.fields.join(' ')} ${tool.rules.map((rule) => `${rule.name} ${rule.text}`).join(' ')} ${tool.run.title ?? ''} run ${tool.run.number ?? ''}`.toLowerCase();
  const shown = data.filter((tool) => words.every((word) => text(tool).includes(word)));
  return (
    <>
      <p>Everything teams make in their shared workspace is saved here by itself: how each tool is built, not what the team put in it. For now only you see these; agents cannot look through them yet.</p>
      {data.length > 1 ? <div className="row wrap list-tools"><input type="search" className="grow" aria-label="Find a tool" placeholder="Find by name, field, maker or run" value={search} onChange={(event) => setSearch(event.target.value)} /></div> : null}
      {data.length === 0 ? <div className="empty">No tools yet. Teams make them on runs that have a shared workspace.</div> : shown.length === 0 ? <p className="muted">No tool matches.</p> : null}
      {shown.map((tool) => <ToolCard key={tool.id} tool={tool} />)}
    </>
  );
}

function ToolCard({ tool }: { tool: SavedTool }) {
  const action = useAction();
  const run = tool.run.number === null ? 'a deleted run' : runName({ title: tool.run.title, number: tool.run.number });
  return (
    <article className="space-object">
      <header>
        <h2>{tool.name}</h2>
        {tool.sealed ? <span className="chip">{tool.anonymous ? 'Sealed, anonymous entries' : 'Sealed entries'}</span> : null}
        {tool.dropped ? <span className="chip idle">Removed by the team</span> : null}
        <span className="small muted">made by {tool.madeBy} on {tool.run.id ? <a href={`#/run/${tool.run.id}/workspace`}>{run}</a> : run}, {day(tool.madeAt)} · {tool.entries === 1 ? '1 entry' : `${tool.entries} entries`} at most{tool.rules.length ? ` · its parts were used ${count(tool.uses, 'time')}` : ''}</span>
      </header>
      {tool.about ? <p>{tool.about}</p> : null}
      <p className="small">Fields: {tool.fields.join(', ')}</p>
      {tool.rules.length ? <ul className="space-rules">{tool.rules.map((rule) => <li key={`${rule.block} ${rule.name}`}><span className="chip">{rule.block.charAt(0).toUpperCase() + rule.block.slice(1)}</span><span><strong>{rule.name}</strong> {rule.text}. <span className="muted small">{rule.by}</span></span></li>)}</ul> : null}
      <button className="btn link small flush" disabled={action.busy} aria-label={`Delete the saved tool ${tool.name}`} onClick={() => { if (window.confirm(`Delete “${tool.name}” from the saved tools? The run it is from stays as it is.`)) void action.run(() => api('DELETE', `/space-tools/${tool.id}`)); }}>Delete</button>
      {action.error ? <p className="error">{action.error}</p> : null}
    </article>
  );
}
