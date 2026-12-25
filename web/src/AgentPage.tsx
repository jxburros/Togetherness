import { Fragment, useState } from 'react';
import { AgentForm, ModelLine, capabilitiesOf, type AgentView } from './Agents';
import { api, count, day, money, useAction, useLive } from './api';
import { AwardList, BadgeCounts, useBadges, type Award } from './Badges';
import { AgentIcon, type Look } from './Blocks';
import { CapabilityList } from './Capabilities';
import { Diff } from './Diff';
import { DiaryCard, type DiaryEntry } from './Entries';
import { FreeChip, freeOf } from './Free';
import { ExportPanel } from './Export';
import { Markdown } from './Markdown';
import { NotesPanel, type Note } from './Notes';
import type { ConnectionView } from './Providers';
import { RunStatus, duration, runName } from './Runs';

interface Stint {
  runId: string; number: number; title: string | null; directive: string; status: string; outcome: string | null; startedAt: number; activeMs: number;
  name: string; connectionName: string; model: string; instructions: string; turns: number; calls: number; cost: number; currency: string;
  filesChanged: number; handoffsProposed: number; handoffAccepted: boolean;
  teammates: Array<Look & { id: string; name: string }>;
  diary: DiaryEntry[];
  cards: Array<{ id: number; askedAt: number; answers: Array<{ key: string; title: string; text: string | null }> | null; teammates: Array<{ name: string; assessment: string }> }>;
  said: Array<{ by: string; byId: string; at: number; assessment: string }>;
}

type Profile = AgentView & { connectionName: string | null; deletedAt: number | null; notes: Note[]; awards: Award[]; history: Stint[] };

const VIEWS = ['', 'badges', 'diary', 'cards', 'said', 'notes'] as const;
type View = (typeof VIEWS)[number];

/** One agent: what it is now, and everything it did, wrote and heard about itself across runs. */
export function AgentPage({ id, show, go }: { id: string; show: string; go: (route: string) => void }) {
  const { data, error } = useLive<Profile>(`/agents/${id}`, ['agents', 'runs', 'history']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers']);
  const agents = useLive<AgentView[]>('/agents', ['agents']);
  const badges = useBadges();
  const [editing, setEditing] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** The run to export from, or none for all of them. */
  const [from, setFrom] = useState('');
  const action = useAction();
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  const view: View = VIEWS.find((candidate) => candidate === show) ?? '';
  const { history } = data;
  const total = (pick: (stint: Stint) => number) => history.reduce((sum, stint) => sum + pick(stint), 0);
  const counts: Record<View, number> = { '': history.length, diary: total((stint) => stint.diary.length), cards: total((stint) => stint.cards.length), said: total((stint) => stint.said.length), notes: data.notes.length, badges: data.awards.length };
  const labels: Record<View, string> = { '': 'All runs', diary: 'Diary', cards: 'Report cards', said: 'What teammates said', notes: 'Your notes', badges: 'Badges' };
  const shown = view === 'notes' || view === 'badges' ? [] : history.filter((stint) => view === '' || stint[view].length > 0);
  const mates = new Map<string, Look & { id: string; name: string; runs: number }>();
  for (const stint of history) for (const mate of stint.teammates) mates.set(mate.id, { ...(mates.get(mate.id) ?? mate), runs: (mates.get(mate.id)?.runs ?? 0) + 1 });
  const currencies = [...new Set(history.map((stint) => stint.currency))];
  const cost = currencies.length === 1 ? ` · ${money(total((stint) => stint.cost), currencies[0])}` : '';

  return (
    <section>
      <a className="small" href="#/agents">All agents</a>
      <div className="page-head">
        <div className="row agent-head">
          <AgentIcon agent={data} size={88} />
          <div>
            <h1>{data.name}</h1>
            <p>{data.connectionName ?? 'Missing connection'} · <code>{data.model}</code> <FreeChip free={freeOf(connections.data?.find((connection) => connection.id === data.connectionId), data.model)} /> · {count(history.length, 'run')}{cost}</p>
            {data.tags.length ? <p className="small">Tags: {data.tags.join(', ')}</p> : null}
            <BadgeCounts counts={data.badges} badges={badges} />
            {data.archived && !data.deletedAt ? <p className="muted">Archived, so it is not offered on New run.</p> : null}
            {data.deletedAt ? <p className="muted">Deleted {day(data.deletedAt)}. Its history is kept.</p> : null}
          </div>
        </div>
        <div className="row wrap">
          {history.length || data.notes.length || data.awards.length ? <button className="btn" aria-expanded={exporting} onClick={() => setExporting(!exporting)}>Export</button> : null}
          {data.deletedAt ? null : <>
            <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', '/agents/several', { do: data.starred ? 'unstar' : 'star', agentIds: [id] }))}>{data.starred ? '★ Starred' : '☆ Star'}</button>
            <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', '/agents/several', { do: data.archived ? 'unarchive' : 'archive', agentIds: [id] }))}>{data.archived ? 'Take out of the archive' : 'Archive'}</button>
            <button className="btn" aria-expanded={editing} onClick={() => setEditing(!editing)}>Edit</button>
            <button className="btn danger" disabled={action.busy} onClick={() => { if (window.confirm(`Delete ${data.name}? Its past runs, its diary, its badges and your notes are kept.`)) void action.run(async () => { await api('DELETE', `/agents/${id}`); go('/agents'); }); }}>Delete</button>
          </>}
        </div>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      {editing && connections.data ? <AgentForm agent={data} agents={agents.data ?? []} connections={connections.data} onDone={() => setEditing(false)} /> : null}
      {exporting ? (
        <ExportPanel path={`/agents/${id}/export`} title={`Export ${data.name}'s history`} query={from && `run=${from}`} onClose={() => setExporting(false)}>
          {history.length > 1 ? (
            <label className="place">From
              <select value={from} onChange={(event) => setFrom(event.target.value)}>
                <option value="">All {history.length} runs</option>
                {history.map((stint) => <option key={stint.runId} value={stint.runId}>{runName(stint)}, {day(stint.startedAt)}</option>)}
              </select>
            </label>
          ) : null}
        </ExportPanel>
      ) : null}
      <div className="with-aside">
        <div>
          <nav className="subtabs" aria-label={`Parts of ${data.name}'s history`}>
            {VIEWS.map((key) => <a key={key} className={view === key ? 'on' : ''} aria-current={view === key ? 'true' : undefined} href={`#/agents/${id}${key ? `/${key}` : ''}`}>{labels[key]} <span className="muted">{counts[key]}</span></a>)}
          </nav>
          {view === '' && history[0] && !data.deletedAt ? <Changed from={history[0]} to={{ ...data, connectionName: data.connectionName ?? '' }} since /> : null}
          {shown.map((stint) => {
            const before = history[history.indexOf(stint) + 1];
            return <Fragment key={stint.runId}><StintCard stint={stint} view={view} />{view === '' && before ? <Changed from={before} to={stint} /> : null}</Fragment>;
          })}
          {view === 'notes' ? <NotesPanel agentId={id} name={data.name} notes={data.notes} /> : null}
          {view === 'badges' ? <><p className="muted">Only you see these. Give them on a run, next to each agent under Team.</p>{data.awards.length ? <AwardList awards={data.awards} badges={badges} /> : <div className="empty">No badges yet.</div>}</> : null}
          {view !== 'notes' && view !== 'badges' && shown.length === 0 ? <div className="empty">{{ '': `${data.name} has not been on a run yet.`, diary: `${data.name} has not written in a diary yet. Diaries are turned on under “What agents get” on New run.`, cards: 'No report cards yet.', said: 'No teammate has said anything yet. They can when a run asks for report cards.' }[view as Exclude<View, 'notes' | 'badges'>]}</div> : null}
        </div>
        <aside>
          <div><h2>Instructions</h2><p className="pre">{data.instructions || <span className="muted">None.</span>}</p></div>
          <div><h2>Can do</h2><p><CapabilityList capabilities={capabilitiesOf(data, connections.data?.find((connection) => connection.id === data.connectionId))} /></p></div>
          {connections.data?.some((connection) => connection.id === data.connectionId && connection.models.some((model) => model.model === data.model))
            ? <div><h2>Its model</h2><p><ModelLine connection={connections.data.find((connection) => connection.id === data.connectionId)} model={data.model} /></p></div> : null}
          {mates.size ? (
            <div><h2>Worked with</h2>
              <ul className="plain">{[...mates.values()].sort((a, b) => b.runs - a.runs).map((mate) => <li key={mate.id}><a className="face" href={`#/agents/${mate.id}`}><AgentIcon agent={mate} size={26} /> {mate.name}</a><span className="small muted">{count(mate.runs, 'run')}</span></li>)}</ul>
            </div>
          ) : null}
        </aside>
      </div>
    </section>
  );
}

type Setup = Pick<Stint, 'name' | 'connectionName' | 'model' | 'instructions'>;

/** What was different about the agent between one run and the next. */
function Changed({ from, to, since = false }: { from: Setup; to: Setup; since?: boolean }) {
  const parts = [
    ...(from.name !== to.name ? [`renamed from ${from.name} to ${to.name}`] : []),
    ...(from.model !== to.model ? [`model changed from ${from.model} to ${to.model}`] : []),
    ...(from.model === to.model && from.connectionName !== to.connectionName ? [`connection changed from ${from.connectionName} to ${to.connectionName || 'none'}`] : []),
    ...(from.instructions !== to.instructions ? ['instructions changed'] : []),
  ];
  if (!parts.length) return null;
  const text = `${since ? 'Since the last run: ' : 'Between these runs: '}${parts.join(', ')}.`;
  return from.instructions === to.instructions ? <p className="changed small">{text}</p>
    : <details className="changed small"><summary>{text}</summary><Diff before={from.instructions} after={to.instructions} /></details>;
}

function StintCard({ stint, view }: { stint: Stint; view: View }) {
  const did = [
    count(stint.calls, 'call'), money(stint.cost, stint.currency),
    ...(stint.filesChanged ? [`changed ${count(stint.filesChanged, 'file')}`] : []),
    ...(stint.handoffAccepted ? ['wrote the accepted handoff'] : stint.handoffsProposed ? ['proposed a handoff'] : []),
  ];
  const is = (key: View) => view === '' || view === key;
  return (
    <article className="stint">
      <div className="when"><strong>{day(stint.startedAt)}</strong>{stint.status === 'ended' ? <span className="small muted">{duration(stint.activeMs)}</span> : null}</div>
      <div>
        <h2><a href={`#/run/${stint.runId}`}>{runName(stint)}</a></h2>
        <p className="two-lines">{stint.directive}</p>
        {view === '' ? (
          <div className="small faces"><RunStatus status={stint.status} outcome={stint.outcome} />{stint.teammates.length ? <><span>with</span>{stint.teammates.map((mate) => <a key={mate.id} className="face" href={`#/agents/${mate.id}`}><AgentIcon agent={mate} size={22} /> {mate.name}</a>)}</> : <span>alone</span>}<span className="muted">{did.join(' · ')}</span></div>
        ) : null}
        {is('diary') && stint.diary.length ? <div className="bit"><h3>Diary</h3>{stint.diary.map((entry) => <DiaryCard key={entry.id} entry={entry} />)}</div> : null}
        {is('cards') ? stint.cards.map((card) => {
          const answers = card.answers?.filter((answer) => answer.text !== null) ?? [];
          return (
            <div className="bit" key={card.id}><h3>Report card</h3>
              {answers.length + card.teammates.length === 0 ? <p className="muted">Nothing to report.</p> : null}
              {answers.map((answer) => <div key={answer.key}><h4>{answer.title}</h4><Markdown body={answer.text!} /></div>)}
              {card.teammates.map((entry, index) => <div key={index}><h4>On {entry.name}</h4><Markdown body={entry.assessment} /></div>)}
            </div>
          );
        }) : null}
        {is('said') && stint.said.length ? <div className="bit"><h3>What teammates said</h3>{stint.said.map((entry, index) => <div key={index}><h4>{entry.by}</h4><Markdown body={entry.assessment} /></div>)}</div> : null}
      </div>
    </article>
  );
}
