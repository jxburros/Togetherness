import { Fragment, useState } from 'react';
import { KIND_DOES, KIND_WORDS } from './agent-list';
import { AgentForm, LEVELS, ModelLine, capabilitiesOf, type AgentView, type Skill } from './Agents';
import { api, count, day, money, useAction, useLive } from './api';
import { AwardList, BadgeCounts, useBadges, type Award } from './Badges';
import { AgentIcon, type Look } from './Blocks';
import { CapabilityList } from './Capabilities';
import { Diff } from './Diff';
import { DiaryCard, type DiaryEntry } from './Entries';
import { FreeChip, freeOf } from './Free';
import { ExportPanel } from './Export';
import { settingsLine } from './ModelSettings';
import { modelLink } from './Models';
import { Markdown } from './Markdown';
import { NotesPanel, type Note } from './Notes';
import type { ConnectionView } from './Providers';
import { AddMark, MarkLine, ProfileEditor, SuccessorForm, lineageWords, type Mark } from './Profile';
import { RunStatus, duration, runName } from './Runs';

interface Stint {
  runId: string; number: number; title: string | null; directive: string; status: string; outcome: string | null; startedAt: number; activeMs: number;
  name: string; connectionName: string; model: string; instructions: string; turns: number; calls: number; cost: number; currency: string;
  filesChanged: number; handoffsProposed: number; handoffAccepted: boolean;
  teammates: Array<Look & { id: string; name: string }>;
  diary: DiaryEntry[];
  cards: Array<{ id: number; askedAt: number; answers: Array<{ key: string; title: string; text: string | null }> | null; teammates: Array<{ name: string; assessment: string }> }>;
  said: Array<{ by: string; byId: string; at: number; assessment: string }>;
  /** The version of the agent the run used. Null on runs from before versions were kept. */
  agentVersion: number | null;
  /** It was picked to stand by. With nobody activating it, it took no part. */
  standby: boolean;
  activatedBy: string | null;
  /** Its own description or skills were in its prompt. */
  sawOwn: boolean;
  voter: boolean;
  lead: { connectionName: string; model: string } | null;
  takeovers: Array<{ passedTo?: string; tookOverFrom?: string; at: number; givenBack: boolean }>;
  decisions: number;
}

type Short = Look & { id: string; name: string; model: string; sunsetAt: number | null; deletedAt: number | null };
type Profile = Omit<AgentView, 'skills'> & {
  connectionName: string | null; deletedAt: number | null; notes: Note[]; awards: Award[]; history: Stint[];
  skills: Skill[]; marks: Mark[]; sawOwn: boolean; leadName: string | null;
  /** The agents it carries on from, nearest first, and those that carry on from it. */
  predecessors: Short[]; successors: Short[];
  /** What the agents it carries on from did. It still belongs to them. */
  inherited: Array<{ agent: Short; history: Stint[]; awards: Award[] }>;
};

const VIEWS = ['', 'profile', 'badges', 'diary', 'cards', 'said', 'notes'] as const;
type View = (typeof VIEWS)[number];

/** One agent: what it is now, and everything it did, wrote and heard about itself across runs. */
export function AgentPage({ id, show, go }: { id: string; show: string; go: (route: string) => void }) {
  const { data, error } = useLive<Profile>(`/agents/${id}`, ['agents', 'runs', 'history']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers']);
  const agents = useLive<AgentView[]>('/agents', ['agents']);
  const badges = useBadges();
  const [editing, setEditing] = useState(false);
  const [succeeding, setSucceeding] = useState(false);
  const [exporting, setExporting] = useState(false);
  /** The run to export from, or none for all of them. */
  const [from, setFrom] = useState('');
  const action = useAction();
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  const view: View = VIEWS.find((candidate) => candidate === show) ?? '';
  const { history } = data;
  // Standing by without being activated is no run of its own: it made no call and took no part.
  const ran = (stint: Stint) => !stint.standby || stint.activatedBy !== null;
  const runs = history.filter(ran).length;
  const total = (pick: (stint: Stint) => number) => history.reduce((sum, stint) => sum + pick(stint), 0);
  const counts: Record<View, number> = { '': runs, profile: data.skills.filter((skill) => skill.level).length + (data.description ? 1 : 0), diary: total((stint) => stint.diary.length), cards: total((stint) => stint.cards.length), said: total((stint) => stint.said.length), notes: data.notes.length, badges: data.awards.length };
  const labels: Record<View, string> = { '': 'Timeline', profile: 'Profile', diary: 'Diary', cards: 'Report cards', said: 'What teammates said', notes: 'Your notes', badges: 'Badges' };
  const shown = view === 'notes' || view === 'badges' || view === 'profile' ? [] : history.filter((stint) => view === '' || stint[view].length > 0);
  const mates = new Map<string, Look & { id: string; name: string; runs: number }>();
  for (const stint of history) for (const mate of stint.teammates) mates.set(mate.id, { ...(mates.get(mate.id) ?? mate), runs: (mates.get(mate.id)?.runs ?? 0) + 1 });
  const currencies = [...new Set(history.map((stint) => stint.currency))];
  const cost = currencies.length === 1 ? ` · ${money(total((stint) => stint.cost), currencies[0])}` : '';
  // Runs and marks in one line of time, newest first.
  const runNames = new Map(history.map((stint) => [stint.runId, runName(stint)]));
  const line = [...shown.map((stint) => ({ at: stint.startedAt, stint, mark: null as Mark | null })), ...(view === '' ? data.marks.map((mark) => ({ at: mark.at, stint: null as Stint | null, mark })) : [])].sort((a, b) => b.at - a.at);
  const model = connections.data?.find((connection) => connection.id === data.connectionId)?.models.find((candidate) => candidate.model === data.model);
  const earlier = data.inherited.flatMap((one) => one.history);
  const oneCurrency = [...new Set([...history, ...earlier].map((stint) => stint.currency))];
  const familyCost = oneCurrency.length === 1 ? ` · ${money([...history, ...earlier].reduce((sum, stint) => sum + stint.cost, 0), oneCurrency[0])}` : '';
  const asAgent = { ...data, runs } as unknown as AgentView;

  return (
    <section>
      <a className="small" href="#/agents">All agents</a>
      <div className="page-head">
        <div className="row agent-head">
          <AgentIcon agent={data} size={88} />
          <div>
            <h1>{data.name}</h1>
            <p>{data.connectionName ?? 'Missing connection'} · <a href={modelLink(data.model)}><code>{data.model}</code></a>{settingsLine(data.settings) ? `, ${settingsLine(data.settings)}` : ''}{data.lead ? <>, led by <code>{data.lead.model}</code></> : null} <FreeChip free={freeOf(connections.data?.find((connection) => connection.id === data.connectionId), data.model)} /> · {count(runs, 'run')}{cost}</p>
            <p className="small">{lineageWords(data).join(' · ')}{data.kind ? ` · ${KIND_WORDS[data.kind]}: it ${KIND_DOES[data.kind]}` : ''}{data.mayMove || data.kind ? '' : ' · never goes on with another model'}</p>
            {data.predecessors.length ? <p className="small">Carries on from {data.predecessors.map((one, index) => <span key={one.id}>{index ? ', which carried on from ' : ''}<a href={`#/agents/${one.id}`}>{one.name}</a></span>)}. The family: {count(runs + earlier.filter(ran).length, 'run')}{familyCost}.</p> : null}
            {data.successors.length ? <p className="small">Carried on by {data.successors.map((one, index) => <span key={one.id}>{index ? ', ' : ''}<a href={`#/agents/${one.id}`}>{one.name}</a></span>)}.</p> : null}
            {data.tags.length ? <p className="small">Tags: {data.tags.join(', ')}</p> : null}
            <BadgeCounts counts={data.badges} badges={badges} />
            {data.sunsetAt && !data.deletedAt ? <p className="muted">Sunset {day(data.sunsetAt)}: it joins no new run. Its page stays complete and in its place.</p> : null}
            {model?.facts.retiring && !data.sunsetAt && !data.deletedAt ? <p className="notice warn">Its provider {model.facts.retiring === true ? 'is retiring this model' : `retires this model on ${model.facts.retiring}`}. After that {data.name} cannot run. A successor carries on with another model and keeps this page as it is.</p> : null}
            {data.archived && !data.deletedAt ? <p className="muted">Archived, so it is not offered on New run.</p> : null}
            {data.deletedAt ? <p className="muted">Deleted {day(data.deletedAt)}. Its history is kept.</p> : null}
          </div>
        </div>
        <div className="row wrap">
          {history.length || data.notes.length || data.awards.length ? <button className="btn" aria-expanded={exporting} onClick={() => setExporting(!exporting)}>Export</button> : null}
          {data.deletedAt ? null : <>
            <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', '/agents/several', { do: data.starred ? 'unstar' : 'star', agentIds: [id] }))}>{data.starred ? '★ Starred' : '☆ Star'}</button>
            <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', '/agents/several', { do: data.archived ? 'unarchive' : 'archive', agentIds: [id] }))}>{data.archived ? 'Take out of the archive' : 'Archive'}</button>
            <button className="btn" aria-expanded={editing} onClick={() => { setEditing(!editing); setSucceeding(false); }}>Edit</button>
            <button className="btn" aria-expanded={succeeding} onClick={() => { setSucceeding(!succeeding); setEditing(false); }}>Create successor</button>
            {data.sunsetAt ? null : <button className="btn" disabled={action.busy} onClick={() => { if (window.confirm(`Sunset ${data.name}? It can then join no new run. This is more than archiving and cannot be undone. Its page stays complete, and a successor can carry on.`)) void action.run(() => api('POST', `/agents/${id}/sunset`)); }}>Sunset</button>}
            <button className="btn danger" disabled={action.busy} onClick={() => { if (window.confirm(`Delete ${data.name}? Its past runs, its diary, its badges and your notes are kept.`)) void action.run(async () => { await api('DELETE', `/agents/${id}`); go('/agents'); }); }}>Delete</button>
          </>}
        </div>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      {editing && connections.data ? <AgentForm agent={asAgent} agents={agents.data ?? []} connections={connections.data} onDone={() => setEditing(false)} onSuccessor={() => { setEditing(false); setSucceeding(true); }} /> : null}
      {succeeding && connections.data ? <SuccessorForm agent={asAgent} connections={connections.data} onDone={(next) => { setSucceeding(false); if (next) go(`/agents/${next}`); }} /> : null}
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
          {view === '' && !data.deletedAt ? <AddMark agentId={id} /> : null}
          {view === '' && history[0] && !data.deletedAt && !marked(data.marks, history[0].startedAt, Infinity) ? <Changed from={history[0]} to={{ ...data, connectionName: data.connectionName ?? '' }} since /> : null}
          {line.map(({ stint, mark }) => {
            if (mark) return <MarkLine key={`mark ${mark.id}`} mark={mark} runs={runNames} />;
            const before = history[history.indexOf(stint!) + 1];
            // Between runs from before changes were marked, what differs is still worked out.
            return <Fragment key={stint!.runId}><StintCard stint={stint!} view={view} />{view === '' && before && !marked(data.marks, before.startedAt, stint!.startedAt) ? <Changed from={before} to={stint!} /> : null}</Fragment>;
          })}
          {view === 'profile' ? (
            <div className="profile-view">
              <ProfileEditor key={id} agent={asAgent} skills={data.skills} sawOwn={data.sawOwn} />
              <div className="card">
                <h2>Beside it</h2>
                <p className="small muted">What teammates said in report cards, and the badges you gave. Neither changes a profile by itself.</p>
                <BadgeCounts counts={data.badges} badges={badges} />
                {history.flatMap((stint) => stint.said.map((entry, index) => <div key={`${stint.runId} ${index}`} className="bit"><h4>{entry.by}, {runName(stint)}</h4><Markdown body={entry.assessment} /></div>)).slice(0, 8)}
                {counts.said ? <p className="small"><a href={`#/agents/${id}/said`}>Everything teammates said</a></p> : <p className="small muted">No teammate has said anything about it yet.</p>}
              </div>
            </div>
          ) : null}
          {view === 'notes' ? <NotesPanel agentId={id} name={data.name} notes={data.notes} /> : null}
          {view === 'badges' ? <><p className="muted">Only you see these. Give them on a run, next to each agent under Team.</p>{data.awards.length ? <AwardList awards={data.awards} badges={badges} /> : <div className="empty">No badges yet.</div>}</> : null}
          {view !== 'notes' && view !== 'badges' && view !== 'profile' && (view === '' ? runs === 0 : shown.length === 0) ? <div className="empty">{{ '': `${data.name} has not been on a run yet.`, diary: `${data.name} has not written in a diary yet. Diaries are turned on under “What agents get” on New run.`, cards: 'No report cards yet.', said: 'No teammate has said anything yet. They can when a run asks for report cards.' }[view as Exclude<View, 'notes' | 'badges' | 'profile'>]}</div> : null}
          {view === '' && data.inherited.length ? data.inherited.map((one) => (
            <section key={one.agent.id} className="inherited">
              <h2><span className="chip">Inherited</span> From <a href={`#/agents/${one.agent.id}`}>{one.agent.name}</a> <span className="muted small">{one.agent.model} · {count(one.history.filter(ran).length, 'run')}{one.awards.length ? ` · ${count(one.awards.length, 'badge')}` : ''}</span></h2>
              <p className="small muted">These runs, diaries, report cards and badges are {one.agent.name}'s. They are shown here and not copied, so nothing is counted twice. {data.name} has been told nothing about them.</p>
              {one.history.map((stint) => <StintCard key={stint.runId} stint={stint} view={view} />)}
              {one.history.length === 0 ? <p className="muted">{one.agent.name} was on no run.</p> : null}
            </section>
          )) : null}
        </div>
        <aside>
          <div><h2>Instructions</h2><p className="pre">{data.instructions || <span className="muted">None.</span>}</p></div>
          <div><h2>Profile</h2>
            {data.description ? <p>{data.description}{data.descriptionInherited ? <> <span className="chip">Inherited</span></> : null}</p> : null}
            {data.skills.filter((skill) => skill.level).length ? <ul className="plain">{data.skills.filter((skill) => skill.level).map((skill) => <li key={skill.name}><span>{skill.name}: <strong>{LEVELS.find(([key]) => key === skill.level)?.[1]}</strong>{skill.remark ? <span className="muted">, “{skill.remark}”</span> : null}</span>{skill.inherited ? <span className="chip">Inherited</span> : null}</li>)}</ul> : null}
            {!data.description && !data.skills.some((skill) => skill.level) ? <p className="muted">Nothing yet.</p> : null}
            {data.deletedAt ? null : <p className="small"><a href={`#/agents/${id}/profile`}>{data.description || data.skills.length ? 'Change it' : 'Write a description and skills'}</a></p>}
          </div>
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

/** Whether a change or a correction was marked between two moments. Then the mark says what was different. */
const marked = (marks: Mark[], after: number, before: number) => marks.some((mark) => (mark.kind === 'change' || mark.kind === 'correction') && mark.at > after && mark.at < before);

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
  if (stint.standby && stint.activatedBy === null) return view === '' ? <p className="mark light small"><strong>{day(stint.startedAt)}</strong> Stood by on <a href={`#/run/${stint.runId}`}>{runName(stint)}</a> and was not activated, so it made no call and took no part.</p> : null;
  const did = [
    count(stint.calls, 'call'), money(stint.cost, stint.currency),
    ...(stint.filesChanged ? [`changed ${count(stint.filesChanged, 'file')}`] : []),
    ...(stint.handoffAccepted ? ['wrote the accepted handoff'] : stint.handoffsProposed ? ['proposed a handoff'] : []),
  ];
  const is = (key: View) => view === '' || view === key;
  const part = [
    ...(stint.agentVersion ? [`version ${stint.agentVersion}`] : []),
    ...(stint.standby ? [stint.activatedBy ? `on standby, activated by ${stint.activatedBy}` : 'stood by and was not activated, so it took no part'] : []),
    ...(stint.voter ? ['as a decision model: it answered and voted'] : []),
    ...(stint.lead ? [`led by ${stint.lead.model}`] : []),
    ...(stint.sawOwn ? ['was shown its own profile'] : []),
    ...(stint.decisions ? [`${count(stint.decisions, 'decision')} of its own`] : []),
  ];
  return (
    <article className="stint">
      <div className="when"><strong>{day(stint.startedAt)}</strong>{stint.status === 'ended' ? <span className="small muted">{duration(stint.activeMs)}</span> : null}</div>
      <div>
        <h2><a href={`#/run/${stint.runId}`}>{runName(stint)}</a></h2>
        <p className="two-lines">{stint.directive}</p>
        {view === '' ? (
          <div className="small faces"><RunStatus status={stint.status} outcome={stint.outcome} />{stint.teammates.length ? <><span>with</span>{stint.teammates.map((mate) => <a key={mate.id} className="face" href={`#/agents/${mate.id}`}><AgentIcon agent={mate} size={22} /> {mate.name}</a>)}</> : <span>alone</span>}<span className="muted">{did.join(' · ')}</span></div>
        ) : null}
        {view === '' && part.length ? <p className="small muted">{stint.model} · {part.join(' · ')}</p> : null}
        {view === '' ? stint.takeovers.map((one, index) => <p key={index} className="mark light small">{one.passedTo ? `Work passed to ${one.passedTo}` : `Took over from ${one.tookOverFrom}`}{one.givenBack ? ', and given back' : ''}</p>) : null}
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
