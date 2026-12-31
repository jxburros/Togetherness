import { useCallback, useEffect, useState } from 'react';
import { KIND_DOES, KIND_WORDS } from './agent-list';
import { api, clock, count, dateTime, money, spending, timeOfDay, tokens, useAction, useLive, type Spent } from './api';
import { AgentBadges, useBadges, useRunAwards } from './Badges';
import { AgentIcon, FileBlock, clothColor, type Look } from './Blocks';
import { Board, type Post } from './Board';
import { factsLine, type Facts } from './ModelFacts';
import { CapabilityList, type Capabilities, type CapabilityView } from './Capabilities';
import { Diff } from './Diff';
import { DiaryPanel, GlobalPostsPanel, type DiaryEntry, type GlobalPost } from './Entries';
import { FreeChip, SPENDINGS, freeOf, type Spending } from './Free';
import { ExportPanel } from './Export';
import { FileViewer } from './FileViewer';
import { HandoffPage, HandoffText, StartButtons, type Extras } from './Handoff';
import { LeaderPanel, PrivatePanel, type LeadershipView, type PrivateMessage } from './Private';
import { InternetPanel, type WebState } from './Internet';
import { OpenFolder, RunFolder, type RunPlace } from './Folders';
import { LimitFields, RUN_LIMIT_KEYS, filled, type LimitValues } from './Limits';
import { Markdown, type FileRef } from './Markdown';
import { CapBar, type CapView, type ConnectionView } from './Providers';
import { RunStatus, duration, runName } from './Runs';
import { useRunSetup } from './Setups';
import { DecisionsPanel, type Decision, type DecisionTotals, type LabelCount } from './Decisions';
import type { DecisionSetup, ProfileView, Reserved, TakeoverSetup } from './draft';
import { SpacePanel, type SpaceState } from './Space';
import { ToolCalls, type OutsideCall } from './Tools';

interface RunState {
  run: {
    id: string;
    number: number;
    title: string | null;
    directive: string;
    folder: string;
    place: RunPlace;
    status: 'running' | 'paused' | 'ended';
    pauseReason: string | null;
    outcome: string | null;
    reason: string | null;
    limits: LimitValues;
    capabilityView: CapabilityView;
    reportCards: boolean;
    canAskForCards: boolean;
    diary: boolean;
    privateMessages: boolean;
    /** Whether agents open posts themselves or are handed every one. */
    postsAs: 'alerts' | 'full';
    spending: Spending;
    /** The user's tools it was given; `agents` is null for everyone. */
    tools: Array<{ id: string; name: string; agents: string[] | null }>;
    globalBoard: { id: string; name: string } | null;
    leaders: boolean;
    /** Who sees which part of profiles, what is reserved for leadership, what becomes of an agent's work, and what decision models are used for. */
    profiles: ProfileView;
    reserved: Reserved;
    takeover: TakeoverSetup;
    decisionSetup: DecisionSetup;
    callsUsed: number;
    activeMs: number;
    inFlight: number;
    queued: number;
    startedAt: number;
    endedAt: number | null;
  };
  agents: Array<Look & TeamPart & { id: string; name: string; model: string; connectionId: string; connectionName: string; instructions: string; secret: string | null; capabilities: Capabilities | null; facts: Facts; state: string; detail: string | null; /** What it went on with when its free usage was gone. */ movedTo: { connection: string; model: string } | null; turns: number; calls: number; inFlight: boolean; queued: boolean; unread: number; reviewing: boolean; turnMs: number | null }>;
  posts: Post[];
  codeRuns: Array<{ id: number; agent: string; path: string | null; language: string; failed: boolean; ms: number; at: number }>;
  renders: Array<{ id:string; name:string; agent:string; bytes:number; received:number; ready:boolean }>;
  outsideCalls: OutsideCall[];
  activity: Array<{ id: number; at: number; agent: string | null; kind: string; summary: string }>;
  handoffs: Array<{ id: number; proposerId: string; proposer: string; body: string; outstanding: string[]; status: string; reviews: Array<{ agentId?: string; name: string; verdict: string; issue?: string }>; extras: Extras; createdAt: number }>;
  privateMessages: PrivateMessage[];
  leadership: LeadershipView;
  takeovers: Takeover[];
  /** What decision models were asked, newest first, without labels. */
  decisions: Decision[];
  decisionTotals: DecisionTotals;
  labels: LabelCount[];
  files: Array<{ path: string; created: boolean; deleted: boolean; disk: string; changes: Array<{ id: number; agent_name: string; op: string; ts: number }> }>;
  usage: Array<{ connectionId: string; connectionName: string; usage: any; byModel: Array<{ model: string; requests: number; cost: number }> }>;
  /** What the run cost so far, per currency. */
  spent: Spent[];
  /** Which agent and model it went to, most first. */
  costs: Array<{ agentId: string | null; agent: string | null; model: string; currency: string; calls: number; input: number; output: number; cost: number }>;
  connections: Array<{ id: string; name: string; kind: string; currency: string; cap: CapView }>;
  looks: Array<{ id: number; agent: string; path: string; screen: string; steps: Array<{ action: string; selector?: string; text?: string; key?: string }>; notes: string[]; at: number; seconds: number | null; sound: string[] | null; clip: boolean }>;
  /** Files that are not text, made by agents' programs. */
  made: Array<{ id: number; path: string; agent: string; type: string; bytes: number; at: number; there: boolean }>;
  cards: Card[];
  diary: DiaryEntry[];
  /** Null when the run has no shared workspace. */
  space: SpaceState | null;
  globalPosts: GlobalPost[];
  /** Null when agents may not read on the internet. */
  web: WebState | null;
  unresolved: string[];
}

/** What part an agent has on the run. */
interface TeamPart {
  /** It was picked to stand by. Until somebody activates it, it takes no part. */
  standby: boolean;
  activatedBy: string | null;
  activatedAt: number | null;
  task: { task: string; files: string[]; posts: number[]; narrow: { change: string[] | null; read: string[] | null; tools: string[] } | null; takeover?: boolean } | null;
  /** A decision model as a teammate: it answers and votes, and cannot write. */
  voter: boolean;
  /** What it makes, for one that stands by and does a single thing. */
  maker: 'image' | 'speech' | 'transcribe' | 'document' | null;
  /** A decision model that chooses each of its steps. */
  lead: { connectionName: string; model: string } | null;
  agentVersion: number | null;
  sawOwn: boolean;
  mayMove: boolean;
}

interface Takeover { id: number; from: string; to: string | null; reason: string; package: string; writtenBy: string; at: number; givenBackAt: number | null }

interface Card {
  id: number;
  agentId: string;
  agent: string;
  askedAt: number;
  status: 'asking' | 'answered' | 'unread' | 'unable';
  detail: string | null;
  answers: Array<{ key: string; title: string; text: string | null }> | null;
  teammates: Array<{ name: string; assessment: string }>;
  facts: { cost: number; currency: string };
  record: string;
}

type Handoff = RunState['handoffs'][number];

export function Run({ runId, tab }: { runId: string; tab: string }) {
  const { data, error } = useLive<RunState>(`/runs/${runId}`, [`run:${runId}`, 'usage', 'runs']);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [viewing, setViewing] = useState<FileRef | null>(null);
  const view = useCallback((ref: FileRef) => setViewing(ref), []);
  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const { run } = data;
  const ended = run.status === 'ended';
  const waiting = ended ? 0 : data.posts.filter((post) => post.ask?.waitingOn.includes('Jeffrey')).length;
  const tabs: Array<[key: string, label: string, amount?: number]> = [
    ...(ended ? [['summary', 'Summary'] as [string, string]] : []),
    ['board', 'Board', data.posts.length],
    ...(data.space ? [['workspace', 'Shared workspace', data.space.objects.length] as [string, string, number]] : []),
    ['files', 'Files', data.files.length],
    ['team', data.cards.length ? 'Team and report cards' : 'Team', data.agents.filter(tookPart).length],
    ...(data.decisionTotals.asked || data.labels.length || data.run.decisionSetup.model || data.agents.some((agent) => agent.voter || agent.lead) || ended ? [['decisions', 'Decisions', data.decisionTotals.asked] as [string, string, number]] : []),
    ...(run.privateMessages ? [['private', 'Private messages', data.privateMessages.length] as [string, string, number]] : []),
    ...(run.diary ? [['diaries', 'Diaries', data.diary.length] as [string, string, number]] : []),
    ...(run.globalBoard ? [['global', 'Global board', data.globalPosts.filter((post) => !post.deleted).length] as [string, string, number]] : []),
    ...(data.web ? [['internet', 'Internet', data.web.reads.length] as [string, string, number]] : []),
    ['usage', 'Usage and log'],
  ];
  // Without a choice, a run is followed on its board and read in its summary.
  const shown = tabs.find(([key]) => key === tab)?.[0] ?? tabs[0]![0];
  const showFile = (path: string | null) => {
    setOpenFile(path);
    window.location.hash = `/run/${runId}/files`;
  };

  return (
    <section className="run">
      <Controls state={data} />
      <nav className="subtabs" aria-label="Parts of this run">
        {tabs.map(([key, label, amount]) => (
          <a key={key} href={`#/run/${runId}/${key}`} className={shown === key ? 'on' : ''} aria-current={shown === key ? 'true' : undefined}>
            {label}{amount === undefined ? null : <span className="muted"> {amount}</span>}
            {key === 'board' && waiting ? <span className="chip live">Waiting for you</span> : null}
          </a>
        ))}
      </nav>
      {shown === 'summary' ? <Summary state={data} onOpenFile={showFile} onView={view} /> : null}
      {/* Kept while another part is open, so that a message being written is not lost. */}
      <div className="with-aside" hidden={shown !== 'board'}>
        {/* One that stands by and was never activated gets no posts, so nobody can address it. */}
        <Board runId={run.id} live={!ended} posts={data.posts} agents={data.agents.filter(tookPart)} files={data.files} handoffs={data.handoffs} activity={data.activity} onOpen={view} />
        <aside>
          <TeamStatus state={data} />
          <LeaderPanel runId={run.id} leadership={data.leadership} live={!ended} callsUsed={run.callsUsed} />
          {ended ? null : <Directive run={run} />}
        </aside>
      </div>
      {shown === 'workspace' && data.space ? <SpacePanel space={data.space} agents={data.agents.filter(tookPart)} live={!ended} onView={view} /> : null}
      {shown === 'files' ? <><FilesPanel state={data} open={openFile} onOpen={setOpenFile} /><RenderDownloads state={data} /><MadePanel state={data} />{ended && data.files.length && run.place.clearedAt === null ? <Restore state={data} /> : null}<ProgramsPanel state={data} /><ToolCalls runId={data.run.id} tools={data.run.tools} calls={data.outsideCalls} /><LooksPanel state={data} /></> : null}
      {shown === 'team' ? <Team state={data} onView={view} /> : null}
      {shown === 'decisions' ? <DecisionsPanel runId={run.id} ended={ended} decisions={data.decisions} totals={data.decisionTotals} labels={data.labels} privately={run.privateMessages} diaries={run.diary} /> : null}
      {shown === 'private' ? <PrivatePanel messages={data.privateMessages} /> : null}
      {shown === 'diaries' ? <DiaryPanel entries={data.diary} /> : null}
      {shown === 'global' && run.globalBoard ? <GlobalPostsPanel board={run.globalBoard} posts={data.globalPosts} /> : null}
      {shown === 'internet' && data.web ? <InternetPanel runId={run.id} web={data.web} live={!ended} /> : null}
      {shown === 'usage' ? <div className="halves"><div><CostTable state={data} /><UsagePanel state={data} /></div><ActivityPanel state={data} /></div> : null}
      {viewing ? <FileViewer key={`${viewing.path}:${viewing.start}:${viewing.revision}`} runId={run.id} target={viewing} onClose={() => setViewing(null)} /> : null}
    </section>
  );
}

const LONG_DIRECTIVE = 900;

function Directive({ run }: { run: RunState['run'] }) {
  const [open, setOpen] = useState(false);
  const long = run.directive.length > LONG_DIRECTIVE || run.directive.split('\n').length > 18;
  return <div><h2>Directive</h2><div className={long && !open ? 'clipped' : ''}><Markdown body={run.directive} /></div>{long ? <button className="btn link small flush" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show the whole directive'}</button> : null}{run.status === 'ended' ? null : <p className="small muted">{run.place.designated ? `${run.place.designated}: ` : ''}<code>{run.folder}</code> <OpenFolder of={`/runs/${run.id}`} /></p>}</div>;
}

/** The run's number or title, which can be changed at any time. */
function RunTitle({ run }: { run: RunState['run'] }) {
  const [draft, setDraft] = useState<string | null>(null);
  const action = useAction();
  if (draft === null) return <h1>{runName(run)} <button className="btn link small" onClick={() => setDraft(run.title ?? '')}>{run.title ? 'Rename' : 'Add a title'}</button></h1>;
  const save = () => action.run(async () => { await api('PATCH', `/runs/${run.id}`, { title: draft }); setDraft(null); });
  return (
    <form className="row wrap title-form" onSubmit={(event) => { event.preventDefault(); void save(); }} onKeyDown={(event) => { if (event.key === 'Escape') setDraft(null); }}>
      <input autoFocus aria-label="Title of this run" maxLength={80} value={draft} placeholder={`Run ${run.number}`} onChange={(event) => setDraft(event.target.value)} />
      <button className="btn primary" disabled={action.busy}>Save</button>
      <button type="button" className="btn" onClick={() => setDraft(null)}>Cancel</button>
      {action.error ? <span className="error">{action.error}</span> : null}
    </form>
  );
}

/** What the run has cost, counted live. Leads to where the money went. */
function Spending({ state }: { state: RunState }) {
  const ended = state.run.status === 'ended';
  // A provider's own count replaces the app's when it arrives.
  const { costSoft, costHard } = state.run.limits;
  const top = costHard || costSoft;
  const most = Math.max(0, ...state.spent.map((entry) => entry.cost));
  const settled = state.usage.every(({ usage }) => usage.provider.requestsReported === usage.requests);
  return (
    <a className={`spending ${ended ? '' : 'live'}`} href={`#/run/${state.run.id}/usage`} title={`${settled ? 'As the providers reported it' : 'Partly counted by the app, until the providers report their own count'}. See the details under Usage and log.`}>
      <span>{ended ? 'Total cost' : 'Spent so far'}</span>
      <strong>{spending(state.spent)}</strong>
      {top ? <>
        <span className="spent-bar" aria-hidden="true"><i className={costHard && most >= costHard ? 'stop' : costSoft && most >= costSoft ? 'nomore' : ''} style={{ width: `${Math.min(100, (most / top) * 100)}%` }} />{costSoft && costHard > costSoft ? <b style={{ left: `${(costSoft / costHard) * 100}%` }} /> : null}</span>
        <span>Limit: {[costSoft ? `soft ${costSoft}` : '', costHard ? `hard ${costHard}` : ''].filter(Boolean).join(', ')}</span>
      </> : null}
    </a>
  );
}

function Controls({ state }: { state: RunState }) {
  const { run } = state;
  const setup = useRunSetup(run.id);
  const [returning, setReturning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const action = useAction();
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  // The server reports active time when something changes; tick locally in between.
  const [now, setNow] = useState(Date.now());
  const [anchor, setAnchor] = useState({ at: Date.now(), ms: run.activeMs });
  useEffect(() => { setAnchor({ at: Date.now(), ms: run.activeMs }); }, [run.activeMs, run.status]);
  useEffect(() => {
    if (run.status !== 'running') return undefined;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [run.status]);
  const elapsed = run.status === 'running' ? anchor.ms + Math.max(0, now - anchor.at) : run.activeMs;
  const post = (path: string, body?: unknown) => action.run(() => api('POST', `/runs/${run.id}/${path}`, body));
  const atLimit = run.pauseReason === 'limit_calls' || run.pauseReason === 'limit_time' || run.pauseReason === 'limit_cost';
  const calls = `${run.callsUsed} of ${run.limits.maxCalls} calls`;

  return (
    <>
      <div className="controls">
        <div className="run-head">
          <RunTitle run={run} />
          <p>
            <RunStatus status={run.status} outcome={run.outcome} />{' '}
            {run.title ? `Run ${run.number} · ` : ''}
            {run.status === 'ended'
              ? <>{duration(elapsed)} · {calls} · {dateTime(run.startedAt)}</>
              : <>{clock(elapsed)} of {run.limits.maxMinutes} minutes · {calls} · {run.inFlight ? `${count(run.inFlight, 'call')} under way` : 'no call under way'}{run.queued ? `, ${run.queued} waiting to be sent` : ''}</>}
          </p>
        </div>
        <Spending state={state} />
        <div className="row wrap run-buttons">
          {setup.buttons}
          <button className="btn" aria-expanded={exporting} onClick={() => setExporting(!exporting)}>Export</button>
          {run.status === 'ended' ? <button className="btn primary" aria-expanded={returning} onClick={() => setReturning(!returning)}>Bring the team back</button> : <>
            {run.status === 'running'
              ? <button className="btn" disabled={action.busy} onClick={() => post('pause')}>Pause</button>
              : <button className="btn primary" disabled={action.busy} onClick={() => post('resume')}>Resume</button>}
            <button className="btn" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? 'Close limits' : 'Limits'}</button>
            <button className="btn stopnow" disabled={action.busy} onClick={() => post('stop')}>Stop run</button>
          </>}
        </div>
      </div>
      {/* An accepted handoff says who approved it by itself. */}
      {run.reason && !/^Handoff #\d+ by .* was accepted/.test(run.reason) ? <p className="reason">{run.reason}</p> : null}
      {setup.below}
      {exporting ? <ExportPanel path={`/runs/${run.id}/export`} title={`Export ${runName(run)}`} onClose={() => setExporting(false)} /> : null}
      {returning && run.status === 'ended' ? <BringBack state={state} onClose={() => setReturning(false)} /> : null}
      {run.status !== 'ended' && (editing || (run.status === 'paused' && atLimit)) ? (
        <div className="limits-editor">
          <div className="small muted">Any limit can be changed while the run is going; empty fields stay as they are. Changes apply from the next model call.</div>
          <LimitFields keys={RUN_LIMIT_KEYS} values={draft} placeholders={run.limits as unknown as Record<string, number>} onChange={setDraft} />
          <div className="row">
            <button
              className="btn primary"
              disabled={action.busy || Object.keys(filled(draft)).length === 0}
              onClick={() => action.run(async () => {
                await api('POST', `/runs/${run.id}/limits`, filled(draft));
                if (run.status === 'paused' && atLimit) await api('POST', `/runs/${run.id}/resume`);
                setDraft({});
                setEditing(false);
              })}
            >{run.status === 'paused' && atLimit ? 'Apply and resume' : 'Apply'}</button>
          </div>
        </div>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
    </>
  );
}

/** Ask a finished team something, or give it more to do. */
function BringBack({ state, onClose }: { state: RunState; onClose: () => void }) {
  const meta = useLive<{ defaults: { calls: number; minutes: number } }>('/meta', []);
  const [body, setBody] = useState('');
  const [to, setTo] = useState('');
  const [limits, setLimits] = useState<Record<string, string>>({});
  const action = useAction();
  const defaults = meta.data?.defaults;
  return (
    <div className="card form">
      <h2>Bring the team back</h2>
      <p className="muted">The same agents return to this board and folder, with a record of what they did.{state.run.place.clearedAt === null ? '' : ' The folder was cleared, so the team\'s own files are first put back from the run\'s records; files you added are not.'} If they only answer you, the handoff stands.</p>
      <label className="full">Your message
        <textarea rows={4} value={body} onChange={(event) => setBody(event.target.value)} placeholder="Ask a question, or describe what should change" />
      </label>
      <div className="fields">
        <label>For
          <select value={to} onChange={(event) => setTo(event.target.value)}>
            <option value="">Everyone</option>
            {state.agents.filter((agent) => tookPart(agent) && !agent.voter && !agent.maker).map((agent) => <option key={agent.id} value={agent.name}>{agent.name}</option>)}
          </select>
          <span className="muted small">{to ? `Only ${to} starts; ${to} can call on the others.` : 'Everyone starts, which uses at least one call each.'}{state.agents.some((agent) => agent.standby) ? ' Agents that were activated come back with the team. The others stand by again.' : ''}</span>
        </label>
        <label>Model calls for this
          <input inputMode="numeric" value={limits.maxCalls ?? ''} placeholder={defaults ? String(defaults.calls) : ''} onChange={(event) => setLimits({ ...limits, maxCalls: event.target.value })} />
        </label>
        <label>Minutes for this
          <input inputMode="decimal" value={limits.maxMinutes ?? ''} placeholder={defaults ? String(defaults.minutes) : ''} onChange={(event) => setLimits({ ...limits, maxMinutes: event.target.value })} />
        </label>
        {([['costSoft', 'Soft cost limit for this'], ['costHard', 'Hard cost limit for this']] as const).map(([key, label]) => (
          <label key={key}>{label}
            <input inputMode="decimal" value={limits[key] ?? ''} placeholder={state.run.limits[key] ? `${state.run.limits[key]} for the whole run` : 'No limit'} onChange={(event) => setLimits({ ...limits, [key]: event.target.value })} />
          </label>
        ))}
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy || !body.trim()} onClick={() => action.run(() => api('POST', `/runs/${state.run.id}/reassemble`, { body, mentions: to ? [to] : [], ...filled(limits) }))}>Send</button>
        <button className="btn" onClick={onClose}>Cancel</button>
      </div>
    </div>
  );
}

/** What the team delivered, set as a document, next to what to know before relying on it. */
function Summary({ state, onOpenFile, onView }: { state: RunState; onOpenFile: (path: string | null) => void; onView: (ref: FileRef) => void }) {
  const paths = state.files.map((file) => file.path).join('\n');
  const { run } = state;
  const [handoff, ...earlier] = state.handoffs;
  // The list words each item for the export; here the heading already says where it comes from.
  const open = [...(handoff?.outstanding ?? []), ...state.unresolved.filter((item) => !item.startsWith('Listed as outstanding in handoff'))];
  const looked = state.looks.filter((look) => look.screen !== 'pdf').length;
  return (
    <div className="with-aside">
      {handoff ? (
        <article className="sheet">
          <HandoffHead handoff={handoff} state={state} />
          <StartButtons runId={run.id} handoffId={handoff.id} start={handoff.extras.start} cleared={run.place.clearedAt !== null} />
          {handoff.extras.page && run.place.clearedAt === null
            ? <><HandoffPage runId={run.id} handoffId={handoff.id} /><details className="doc in-words"><summary>The handoff in words</summary><HandoffText runId={run.id} handoff={handoff} files={paths} onOpen={onView} /></details></>
            : <div className="doc"><HandoffText runId={run.id} handoff={handoff} files={paths} onOpen={onView} /></div>}
          {earlier.length ? (
            <footer>
              <details>
                <summary>{count(earlier.length, 'earlier version')}{earlier.some((entry) => entry.reviews.some((review) => review.issue)) ? ', with what reviewers objected to' : ''}</summary>
                {earlier.map((entry) => (
                  <div key={entry.id} className="earlier">
                    <h3>By {entry.proposer}, {timeOfDay(entry.createdAt)}</h3>
                    {entry.reviews.filter((review) => review.verdict === 'object').map((review) => <div key={review.name}><h4>{review.name} objected</h4><Markdown body={review.issue ?? ''} files={paths} onOpen={onView} /></div>)}
                    <details><summary className="muted">Read this version</summary><HandoffText runId={run.id} handoff={entry} files={paths} onOpen={onView} /></details>
                  </div>
                ))}
              </details>
            </footer>
          ) : null}
        </article>
      ) : <div className="empty">The team did not propose a handoff. The board and the files show how far it got.</div>}
      <aside>
        <div className="left-open">
          <h2>Left open</h2>
          {open.length ? <ul>{open.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p>The team listed nothing.</p>}
          {run.outcome === 'handoff' ? <p className="small muted">Approval means the reviewers read the files. {looked ? `Agents looked at or watched the pages in a browser ${looked === 1 ? 'once' : `${looked} times`}, but could not run anything else, so try it yourself.` : handoff?.extras.start.length || handoff?.extras.page ? 'The app checked that what you can start here opens, not that it does what it should.' : 'Nobody has tried it out yet.'}</p> : null}
        </div>
        <div>
          <h2>Files</h2>
          {state.files.length ? (
            <>
              <ul className="plain">{state.files.slice(0, MOST_FILES).map((file) => <li key={file.path}><button className="btn link flush" onClick={() => onOpenFile(file.path)}><code>{file.path}</code></button><span className="small muted">{changeKind(file)}</span></li>)}</ul>
              <button className="btn link small flush" onClick={() => onOpenFile(null)}>{state.files.length > MOST_FILES ? run.place.clearedAt === null ? `See all ${state.files.length}, compare or restore` : `See all ${state.files.length} or compare` : run.place.clearedAt === null ? 'Compare or restore' : 'Compare'}</button>
            </>
          ) : <p className="muted">The run changed no files.</p>}
        </div>
        <TeamStatus state={state} />
        <RunFolder runId={run.id} folder={run.folder} place={run.place} />
        <Directive run={run} />
      </aside>
    </div>
  );
}

const MOST_FILES = 10;

function HandoffHead({ handoff, state }: { handoff: Handoff; state: RunState }) {
  const by = state.agents.find((agent) => agent.id === handoff.proposerId);
  const said = (verdict: string) => handoff.reviews.filter((review) => review.verdict === verdict);
  const list = (reviews: Handoff['reviews']) => reviews.map((review) => review.name).join(', ').replace(/, ([^,]*)$/, ' and $1');
  const [approved, objected, silent] = [said('approve'), said('object'), said('abstain')];
  return (
    <header>
      {by ? <AgentIcon agent={by} size={48} /> : null}
      <div>
        <h2>Handoff from {by ? <a href={`#/agents/${by.id}`}>{handoff.proposer}</a> : handoff.proposer}</h2>
        {handoff.status === 'accepted' ? null : <div className="error">{handoff.status === 'objected' ? 'Returned with objections' : 'The run ended before the review was finished'}</div>}
      </div>
      <div className="signed small">
        {approved.map((review) => { const agent = state.agents.find((candidate) => candidate.name === review.name); return agent ? <AgentIcon key={review.name} agent={agent} size={26} /> : null; })}
        <span>{[...(approved.length ? [`Approved by ${list(approved)}`] : []), ...(objected.length ? [`${list(objected)} objected`] : []), ...(silent.length ? [`${list(silent)} did not review`] : [])].join('. ') || 'Nobody else reviewed it'}</span>
      </div>
    </header>
  );
}

/** Asking for report cards, and what to know about reading them. */
function CardsIntro({ state }: { state: RunState }) {
  const action = useAction();
  const { run, cards } = state;
  if (!cards.length && run.status !== 'ended') return null;
  return (
    <>
      <div className="row wrap bring-back">
        {run.canAskForCards ? <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/runs/${run.id}/cards`))}>{cards.length ? 'Ask again' : 'Ask for report cards'}</button> : null}
        {cards.length ? <span className="muted">Each agent answered on its own, and teammates do not see it. These are opinions: compare them with the record under each name.</span>
          : run.canAskForCards ? <span className="muted">to hear privately from each agent how it went. About one call each.</span>
            : run.reportCards && Date.now() - (run.endedAt ?? 0) > 60_000 ? <span className="muted">No report cards were given. The app can no longer ask: it keeps a team's conversations only until it restarts, and only for the last few runs.</span> : null}
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
    </>
  );
}

function ReportCard({ card, paths, onView }: { card: Card; paths: string; onView: (ref: FileRef) => void }) {
  const said = card.answers?.filter((answer) => answer.text !== null) ?? [];
  const nothing = card.answers?.filter((answer) => answer.text === null) ?? [];
  return (
    <div className="report-card">
      <h3>Report card</h3>
      <div className="small muted">{card.record} · {money(card.facts.cost, card.facts.currency)}</div>
      {card.status === 'asking' ? <p className="muted" role="status">Answering…</p> : null}
      {card.status === 'unable' ? <p className="error">No card. {card.detail}</p> : null}
      {card.status === 'unread' ? <><p className="error">Its answer was not a report card.</p>{card.detail ? <p className="pre">{card.detail}</p> : null}</> : null}
      {said.map((answer) => <div key={answer.key}><h4>{answer.title}</h4><Markdown body={answer.text!} files={paths} onOpen={onView} /></div>)}
      {card.teammates.length ? <><h4>On teammates</h4>{card.teammates.map((entry, index) => <div key={index} className="on-teammate"><strong>{entry.name}</strong><Markdown body={entry.assessment} files={paths} onOpen={onView} /></div>)}</> : null}
      {nothing.length ? <p className="small muted">Nothing to report on: {nothing.map((answer) => answer.title.toLowerCase()).join('; ')}.</p> : null}
    </div>
  );
}

/** Putting files back to how they were before the run. */
function Restore({ state }: { state: RunState }) {
  const action = useAction();
  const [results, setResults] = useState<Array<{ path: string; status: string; detail?: string }> | null>(null);
  const restore = (paths: string[] | null, force = false) => action.run(async () => {
    setResults((await api('POST', `/runs/${state.run.id}/restore`, { paths, force })).results);
  });
  const conflicts = results?.filter((result) => result.status === 'conflict') ?? [];
  return (
    <details className="fold">
      <summary><strong>Restore files</strong> <span className="muted">to how they were before this run</span></summary>
      <div className="scroll"><table className="table small">
        <thead><tr><th>File</th><th>Change</th><th>On disk now</th><th></th></tr></thead>
        <tbody>
          {state.files.map((file) => (
            <tr key={file.path}>
              <td><code>{file.path}</code></td>
              <td>{changeKind(file)} · {file.changes.length} change{file.changes.length === 1 ? '' : 's'} by {[...new Set(file.changes.map((change) => change.agent_name))].join(', ')}</td>
              <td>{DISK[file.disk] ?? file.disk}</td>
              <td>{file.disk !== 'restored' ? <button className="btn" disabled={action.busy} onClick={() => restore([file.path])}>Restore</button> : null}</td>
            </tr>
          ))}
        </tbody>
      </table></div>
      <div className="row">
        <button className="btn" disabled={action.busy} onClick={() => { if (window.confirm('Put every file back to how it was before this run? Files the run created are removed.')) void restore(null); }}>Restore all</button>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      {results ? (
        <ul className="small">
          {results.map((result) => <li key={result.path} className={result.status === 'conflict' || result.status === 'error' ? 'error' : ''}><code>{result.path}</code>: {RESULT[result.status] ?? result.status}{result.detail ? ` ${result.detail}` : ''}</li>)}
        </ul>
      ) : null}
      {conflicts.length ? (
        <div className="notice warn">
          {conflicts.length} file{conflicts.length === 1 ? ' was' : 's were'} changed outside the run after its last recorded write, so restoring would discard those changes.
          <button className="btn danger" onClick={() => { if (window.confirm('Overwrite the outside changes with the pre-run versions?')) void restore(conflicts.map((conflict) => conflict.path), true); }}>Restore anyway</button>
        </div>
      ) : null}
    </details>
  );
}

function changeKind(file: { created: boolean; deleted: boolean }): string {
  if (file.deleted) return file.created ? 'created, then deleted' : 'deleted';
  return file.created ? 'created' : 'edited';
}

const DISK: Record<string, string> = {
  as_written: 'as the run left it',
  changed_outside: 'changed outside the run',
  missing: 'deleted outside the run',
  restored: 'restored to pre-run state',
  unknown: 'could not be checked',
};

const RESULT: Record<string, string> = {
  restored: 'restored.',
  removed: 'removed (it did not exist before the run).',
  already: 'already as it was before the run.',
  conflict: 'not restored.',
  error: 'failed.',
};

const STATES: Record<string, string> = { ready: 'Ready', working: 'Working', waiting: 'Waiting for messages', blocked: 'Cannot continue' };

/** Whether the agents know, next to what they can do. */
const TOLD: Record<CapabilityView, string> = { hidden: ' (not told)', own: ' (told only this agent)', all: ' (told everyone)' };

/** What an agent's calls have cost, per currency. */
/** On standby and never activated: it made no call and had no part. */
const tookPart = (agent: TeamPart) => !agent.standby || agent.activatedAt !== null;

/** What is different about an agent's part, in a few words. */
function partOf(agent: RunState['agents'][number]): string[] {
  const narrow = agent.task?.narrow;
  return [
    ...(agent.voter ? ['A decision model: it answers posts that ask it something and votes, and cannot write'] : []),
    ...(agent.lead ? [`Each step is chosen by ${agent.lead.model}`] : []),
    ...(agent.maker ? [`It ${KIND_DOES[agent.maker]}`] : []),
    ...(agent.standby && agent.activatedBy && !agent.maker ? [`Was on standby; activated by ${agent.activatedBy}${agent.task?.takeover ? ' to take over work' : ''}`] : []),
    ...(narrow?.change ? [`can change only ${narrow.change.map((path) => path || 'the whole folder').join(', ')}`] : []),
    ...(narrow?.read ? [`can read only ${narrow.read.map((path) => path || 'the whole folder').join(', ')}`] : []),
    ...(narrow?.tools.length ? [`without ${narrow.tools.join(', ')}`] : []),
  ];
}

function spentBy(state: RunState, agentId: string): Spent[] {
  const sums = new Map<string, number>();
  for (const entry of state.costs) if (entry.agentId === agentId) sums.set(entry.currency, (sums.get(entry.currency) ?? 0) + entry.cost);
  return [...sums].map(([currency, cost]) => ({ currency, cost }));
}

const activityOf = (agent: RunState['agents'][number], live: boolean) => (live && agent.inFlight ? 'Thinking' : live && agent.queued ? 'Waiting to send a call' : STATES[agent.state] ?? agent.state);

/** Who is on the run and what they are doing, beside the board. */
function TeamStatus({ state }: { state: RunState }) {
  const live = state.run.status !== 'ended';
  const badges = useBadges();
  const awards = useRunAwards(state.run.id);
  return (
    <div>
      <h2>Team</h2>
      <ul className="plain team-status">
        {state.agents.filter(tookPart).map((agent) => (
          <li key={agent.id}>
            <AgentIcon agent={agent} size={40} />
            <div>
              <a href={`#/agents/${agent.id}`}><strong>{agent.name}</strong></a>{agent.maker ? <span className="chip">{KIND_WORDS[agent.maker]}</span> : agent.voter ? <span className="chip">answers and votes</span> : agent.standby ? <span className="chip">activated</span> : null}
              <div className={`small ${agent.state === 'blocked' ? 'error' : 'muted'}`}>
                {live || agent.state === 'blocked' ? `${activityOf(agent, live)}${live && agent.turnMs !== null && agent.turnMs >= 60_000 ? `, ${clock(agent.turnMs)} into this turn` : ''}${agent.reviewing && live ? ', reviewing' : ''} · ` : ''}{count(agent.calls, 'call')} · {spending(spentBy(state, agent.id))}
              </div>
              {agent.detail && (live || agent.state === 'blocked') ? <div className="small muted two-lines">{agent.detail}</div> : null}
              <AgentBadges runId={state.run.id} agent={agent} awards={awards} badges={badges} />
            </div>
          </li>
        ))}
      </ul>
      {state.agents.some((agent) => !tookPart(agent)) ? <p className="small muted">On standby: {state.agents.filter((agent) => !tookPart(agent)).map((agent, index) => <span key={agent.id}>{index ? ', ' : ''}<a href={`#/agents/${agent.id}`}>{agent.name}</a></span>)}. {live ? <a href={`#/run/${state.run.id}/team`}>Activate one</a> : 'Not activated, so they had no part in it'}.</p> : null}
    </div>
  );
}

/** Those who stand by, for Jeffrey to activate one. Agents do it with a tool. */
function Standby({ state }: { state: RunState }) {
  const live = state.run.status !== 'ended';
  // One that does a single thing can be asked again and again.
  const waiting = state.agents.filter((agent) => !tookPart(agent) || (agent.maker && live));
  const [who, setWho] = useState<string | null>(null);
  const [task, setTask] = useState('');
  const [files, setFiles] = useState('');
  const action = useAction();
  if (!waiting.length) return null;
  const activate = (name: string) => action.run(async () => { await api('POST', `/runs/${state.run.id}/activate`, { agent: name, task, files: files.split(',').map((file) => file.trim()).filter(Boolean) }); setWho(null); setTask(''); });
  return (
    <div className="card">
      <h2>On standby</h2>
      <p className="small muted">{live ? 'They make no calls and get no posts until somebody activates one. Any agent on the team can, with a task' : 'Nobody activated them, so they made no calls and had no part in this run'}{live && state.run.reserved.activate ? ', if it holds the power "standby"' : ''}{live ? '. If you do it, only your settings and the rules of leaders limit what it may do.' : '.'}</p>
      <ul className="plain team-status">
        {waiting.map((agent) => (
          <li key={agent.id}>
            <AgentIcon agent={agent} size={40} />
            <div className="grow">
              <a href={`#/agents/${agent.id}`}><strong>{agent.name}</strong></a> <span className="small muted">{agent.connectionName} · {agent.model}</span>
              {agent.detail ? <div className="small error">{agent.detail}</div> : null}
              {who === agent.id ? (
                <div>
                  <label>Task for {agent.name}<textarea rows={3} value={task} placeholder={agent.maker ? `It ${KIND_DOES[agent.maker]}.` : 'What it is activated for. It is added to what it is told; its instructions stay as they are.'} onChange={(event) => setTask(event.target.value)} /></label>
                  {agent.maker && agent.maker !== 'speech' ? <label>{agent.maker === 'image' ? 'Pictures to change, if any' : 'File'}<input value={files} placeholder="Paths in the working folder, separated by commas" onChange={(event) => setFiles(event.target.value)} /></label> : null}
                  <div className="row"><button className="btn primary" disabled={action.busy || !(task.trim() || files.trim())} onClick={() => activate(agent.name)}>{agent.maker ? 'Ask' : 'Activate'} {agent.name}</button><button className="btn" onClick={() => setWho(null)}>Cancel</button></div>
                </div>
              ) : live ? <div><button className="btn" onClick={() => { setWho(agent.id); setTask(''); setFiles(''); }}>{agent.maker ? 'Ask for something…' : 'Activate…'}</button></div> : null}
            </div>
          </li>
        ))}
      </ul>
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}

/** Work that went from one agent to another, or to the team, with the package that went with it. */
function Takeovers({ state }: { state: RunState }) {
  const live = state.run.status !== 'ended';
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const action = useAction();
  const { takeover } = state.run;
  const name = (id: string | null) => state.agents.find((agent) => agent.id === id)?.name ?? 'an agent';
  const workers = state.agents.filter((agent) => tookPart(agent) && !agent.voter && !agent.maker);
  const takers = state.agents.filter((agent) => !agent.voter && agent.name !== from);
  const chosen = { wait: 'it waits for the agent, and nothing is passed on', team: 'it goes to the team', agent: `it goes to ${name(takeover.to)}${takeover.then ? `, or else to ${name(takeover.then)}` : ''}` }[takeover.mode];
  const pass = () => action.run(async () => { await api('POST', `/runs/${state.run.id}/takeovers`, { from, to: to || undefined }); setFrom(''); setTo(''); });
  if (!live && !state.takeovers.length) return null;
  return (
    <div className="card">
      <h2>Takeovers</h2>
      <p className="small muted">When an agent cannot go on, {chosen}{takeover.mode === 'wait' ? '' : `, after ${takeover.awayMinutes} ${takeover.awayMinutes === 1 ? 'minute' : 'minutes'} away if its provider does not answer`}.{Object.entries(takeover.agents).map(([id, choice]) => ` For ${name(id)}: ${{ wait: 'it waits', team: 'to the team', agent: `to ${name(choice.to)}` }[choice.mode]}.`).join('')}</p>
      {state.takeovers.map((one) => (
        <details key={one.id} className="takeover">
          <summary><strong>{one.from}</strong>'s work went to <strong>{one.to ?? 'the team'}</strong> <span className="small muted">{timeOfDay(one.at)} · {one.reason}{one.givenBackAt ? ` · given back ${timeOfDay(one.givenBackAt)}` : ''}</span></summary>
          <p className="small muted">{one.writtenBy === 'agent' ? `${one.from} wrote this itself.` : 'The app put this together from the record, without a model call.'} Only what is shared is in it: never another agent's transcript, diary or private messages.</p>
          <p className="pre small">{one.package}</p>
        </details>
      ))}
      {live && workers.length > 1 ? (
        <div className="fields">
          <label>Pass on the work of
            <select value={from} onChange={(event) => { setFrom(event.target.value); setTo(''); }}><option value="">Choose an agent</option>{workers.map((agent) => <option key={agent.id} value={agent.name}>{agent.name}</option>)}</select>
          </label>
          {from ? (
            <label>To
              <select value={to} onChange={(event) => setTo(event.target.value)}><option value="">As this run sends such work</option><option value="team">The team</option>{takers.map((agent) => <option key={agent.id} value={agent.name}>{agent.name}{tookPart(agent) ? '' : ' (on standby: it is activated for it)'}</option>)}</select>
            </label>
          ) : null}
          {from ? <div className="row"><button className="btn" disabled={action.busy} onClick={pass}>Pass it on</button></div> : null}
        </div>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}

function Team({ state, onView }: { state: RunState; onView: (ref: FileRef) => void }) {
  const live = state.run.status !== 'ended';
  const paths = state.files.map((file) => file.path).join('\n');
  const asked = state.cards.length > 0;
  const connections = useLive<ConnectionView[]>(live ? '/connections' : null, ['providers', 'usage']).data;
  const badges = useBadges();
  const awards = useRunAwards(state.run.id);
  return (
    <>
      {state.run.spending === 'as_set' ? null : <p className="small muted">Spending on this run: {SPENDINGS.find(([key]) => key === state.run.spending)![1].toLowerCase()}.</p>}
      <CardsIntro state={state} />
      <div className={asked ? 'team asked' : 'team'}>
        {state.agents.filter(tookPart).map((agent) => {
          // Newest first; earlier ones come from asking again.
          const [card, ...older] = state.cards.filter((candidate) => candidate.agentId === agent.id);
          return (
            <article className="team-row" key={agent.id}>
              <div className="member">
                <AgentIcon agent={agent} size={64} />
                <div>
                  <a className="agent-name" href={`#/agents/${agent.id}`}>{agent.name}</a>
                  <div className={agent.state === 'blocked' ? 'error' : ''}>
                    {live || agent.state === 'blocked' ? `${activityOf(agent, live)}, ` : ''}{agent.reviewing && live ? 'reviewing, ' : ''}{agent.unread && live ? `${agent.unread} unread, ` : ''}{count(agent.calls, 'call')} in {count(agent.turns, 'turn')}, {spending(spentBy(state, agent.id))}
                  </div>
                  {partOf(agent).length ? <div className="small">{partOf(agent).join('; ')}.</div> : null}
                  {agent.task?.task ? <details className="small"><summary className="muted">The task it was activated for</summary><p className="pre">{agent.task.task}</p>{agent.task.files.length ? <p>Files: {agent.task.files.join(', ')}</p> : null}{agent.task.posts.length ? <p>Posts: {agent.task.posts.map((post) => `#${post}`).join(', ')}</p> : null}</details> : null}
                  <div className="small muted">{agent.connectionName} · {agent.model}{agent.agentVersion && agent.agentVersion > 1 ? ` · version ${agent.agentVersion} of ${agent.name}` : ''} {live && !agent.movedTo ? <FreeChip free={freeOf(connections?.find((one) => one.id === agent.connectionId), agent.model)} /> : null}</div>
                  {agent.movedTo ? <div className="small">Went on with <strong>{agent.movedTo.model}</strong> on {agent.movedTo.connection}, because its free usage was used up. From there to the end of the run it is on another model, which is marked in its timeline.</div> : null}
                  {agent.sawOwn ? <div className="small muted">Was shown its own profile.</div> : null}
                  {agent.capabilities ? <div className="small muted">Can do: <CapabilityList capabilities={agent.capabilities} />{factsLine(agent.facts) ? ` · ${factsLine(agent.facts)}` : ''}{TOLD[state.run.capabilityView]}</div> : null}
                  {agent.detail ? <div className={`small ${agent.state === 'blocked' ? 'error' : 'muted'}`}>{agent.detail}</div> : null}
                  <AgentBadges runId={state.run.id} agent={agent} awards={awards} badges={badges} />
                  {agent.secret ? (
                    <details className="small">
                      <summary className="muted">Secret for this run</summary>
                      <p className="pre">{agent.secret}</p>
                    </details>
                  ) : null}
                  {agent.instructions ? (
                    <details className="small">
                      <summary className="muted">Instructions for this run</summary>
                      <p className="pre">{agent.instructions}</p>
                    </details>
                  ) : null}
                </div>
              </div>
              {asked ? (
                <div>
                  {card ? <ReportCard card={card} paths={paths} onView={onView} /> : <p className="muted">No report card.</p>}
                  {older.map((entry) => <details key={entry.id}><summary className="muted">Asked earlier, {dateTime(entry.askedAt)}</summary><ReportCard card={entry} paths={paths} onView={onView} /></details>)}
                </div>
              ) : null}
            </article>
          );
        })}
      </div>
      <Standby state={state} />
      <Takeovers state={state} />
    </>
  );
}

/** Which agent and which model the money went to. */
function CostTable({ state }: { state: RunState }) {
  const { costs } = state;
  if (!costs.length) return null;
  const most = Math.max(...costs.map((entry) => entry.cost));
  const looks = new Map(state.agents.map((agent) => [agent.id, agent]));
  const models = new Map<string, { model: string; currency: string; calls: number; cost: number }>();
  for (const entry of costs) {
    const key = `${entry.model} ${entry.currency}`;
    const sum = models.get(key) ?? { model: entry.model, currency: entry.currency, calls: 0, cost: 0 };
    models.set(key, { ...sum, calls: sum.calls + entry.calls, cost: sum.cost + entry.cost });
  }
  return (
    <div className="cost-table">
      <h2>Where the money went</h2>
      <div className="scroll"><table className="table">
        <thead><tr><th>Agent</th><th>Cost</th><th>Calls</th><th>Tokens in and out</th></tr></thead>
        <tbody>{costs.map((entry) => {
          const agent = looks.get(entry.agentId ?? '');
          return (
            <tr key={`${entry.agentId} ${entry.model} ${entry.currency}`}>
              <td><span className="face">{agent ? <AgentIcon agent={agent} size={24} /> : null}<strong>{agent?.name ?? entry.agent ?? 'Unknown'}</strong></span><div className="small muted">{entry.model}</div></td>
              <td><strong>{spending([entry])}</strong><span className="cost-bar" aria-hidden="true"><i style={{ width: `${most ? (entry.cost / most) * 100 : 0}%`, background: agent ? clothColor(agent.look) : undefined }} /></span></td>
              <td>{entry.calls}</td>
              <td className="small">{tokens(entry.input)} · {tokens(entry.output)}</td>
            </tr>
          );
        })}</tbody>
      </table></div>
      {models.size > 1 ? (
        <>
          <h3>By model</h3>
          <ul className="plain">{[...models.values()].sort((a, b) => b.cost - a.cost).map((entry) => <li key={`${entry.model} ${entry.currency}`}><code>{entry.model}</code><span>{count(entry.calls, 'call')} · <strong>{spending([entry])}</strong></span></li>)}</ul>
        </>
      ) : null}
    </div>
  );
}

function UsagePanel({ state }: { state: RunState }) {
  const byConnection = new Map(state.usage.map((entry) => [entry.connectionId, entry]));
  return (
    <div>
      <h2>By connection</h2>
      {state.connections.map((connection) => {
        const entry = byConnection.get(connection.id);
        const usage = entry?.usage;
        return (
          <div className="usage" key={connection.id}>
            <div className="row between"><strong>{connection.name}</strong><span className="small muted">{connection.kind === 'local' ? 'On this computer' : 'Billed by the provider'}</span></div>
            {usage ? (
              <table className="table small tight">
                <tbody>
                  <tr><th>This run, counted by the app {usage.app.estimated ? <span className="chip est">estimated</span> : null}</th><td>{money(usage.app.cost, connection.currency)}</td><td className="muted">{tokens(usage.app.input)} in · {tokens(usage.app.output)} out</td></tr>
                  <tr><th>This run, reported by the provider</th><td>{money(usage.provider.cost, connection.currency)}</td><td className="muted">{tokens(usage.provider.input)} in ({tokens(usage.provider.cached)} cached) · {tokens(usage.provider.output)} out · {usage.provider.requestsReported} of {usage.requests} calls reported</td></tr>
                </tbody>
              </table>
            ) : <div className="small muted">No requests yet.</div>}
            <div className="small muted">Spent on this connection by all runs, since its count was last reset:</div>
            <CapBar connection={connection} />
          </div>
        );
      })}
    </div>
  );
}

function FilesPanel({ state, open, onOpen }: { state: RunState; open: string | null; onOpen: (path: string | null) => void }) {
  const looks = new Map(state.agents.map((agent) => [agent.name, agent.look]));
  const opened = state.files.find((file) => file.path === open);
  return (
    <div className="files-panel">
      {state.files.length === 0 && !state.made.length ? <p className="muted">No file changes yet.</p> : null}
      <div className={state.files.length > 9 ? 'files many' : 'files'}>
        {state.files.map((file) => {
          const names = [...new Set(file.changes.map((change) => change.agent_name))];
          return (
            <button key={file.path} className="file-tile" aria-expanded={open === file.path} onClick={() => onOpen(open === file.path ? null : file.path)}>
              <FileBlock looks={names.map((name) => looks.get(name) ?? 0)} />
              <strong>{file.path}</strong>
              <span className="small muted">{names.join(', ')}{file.deleted ? ' (deleted)' : ''}</span>
            </button>
          );
        })}
      </div>
      {opened ? (
        <div className="filediff">
          <div><strong>{opened.path}</strong> <span className="small muted">{changeKind(opened)}, {opened.changes.length} change{opened.changes.length === 1 ? '' : 's'}</span></div>
          <FileDiff key={opened.path} runId={state.run.id} path={opened.path} writes={opened.changes.length} />
        </div>
      ) : null}
    </div>
  );
}

/** Files the run's history has no copy of, to play or open. */
function RenderDownloads({ state }: { state: RunState }) {
  const action = useAction();
  if (!state.renders?.length) return null;
  const size = (bytes: number) => (bytes / 1048576).toFixed(1) + ' MiB';
  return <section className="looks-panel">
    <h2>Large renders</h2>
    <p className="small muted">These downloads stay on the host until removed. Limits are 512 MiB per file, 2 GiB per run and 4 GiB overall.</p>
    {action.error && <p className="error" role="alert">{action.error}</p>}
    <ul className="list">{state.renders.map(file => {
      const route = '/runs/'+state.run.id+'/renders/'+file.id;
      return <li key={file.id} className="list-row">
        <div className="grow"><strong>{file.name}</strong>
          <div className="small muted">{file.agent} &middot; {!file.ready && size(file.received)+' of '}{size(file.bytes)}</div>
        </div>
        {file.ready ? <>
          <a className="btn small" href={'/api'+route} download>Download</a>
          <button className="btn small" disabled={action.busy} onClick={() => {
            if (confirm('Remove the host copy of '+file.name+'? This cannot be undone.')) void action.run(() => api('DELETE',route));
          }}>Remove</button>
        </> : <progress aria-label={'Receiving '+file.name} value={file.received} max={file.bytes}/>}
      </li>;
    })}</ul>
  </section>;
}

function MadePanel({ state }: { state: RunState }) {
  if (!state.made.length) return null;
  return (
    <div className="looks-panel">
      <h2>Made by programs</h2>
      <p className="small muted">Sounds, pictures and other files that are not text. Only the latest version exists, in the working folder. Restore does not bring back earlier ones.</p>
      <ul className="list">
        {state.made.map((file) => {
          const address = `/api/runs/${state.run.id}/made/${file.id}`;
          return (
            <li key={file.id} className="made-file">
              <div><strong>{file.there ? <a href={address} target="_blank" rel="noreferrer">{file.path}</a> : file.path}</strong> <span className="small muted">{file.agent} · {file.type} · {Math.max(1, Math.round(file.bytes / 1024))} KB{file.there ? '' : ' · changed or removed since'}</span></div>
              {!file.there ? null : /^audio\/(?!midi)/.test(file.type) ? <audio controls preload="none" src={address} aria-label={file.path} /> : /^video/.test(file.type) ? <video controls preload="none" src={address} aria-label={file.path} /> : /^image/.test(file.type) ? <img loading="lazy" src={address} alt={file.path} /> : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** The pictures agents were shown of the pages they are building and the PDFs they opened, newest first. */
function ProgramsPanel({ state }: { state: RunState }) {
  const [all, setAll] = useState(false);
  const newest = [...state.codeRuns].reverse();
  if (!newest.length) return null;
  return (
    <div className="programs">
      <div className="row between">
        <h2>What agents ran</h2>
        {newest.length > 12 ? <button className="btn link small" onClick={() => setAll(!all)}>{all ? 'Show recent' : `Show all ${newest.length}`}</button> : null}
      </div>
      {(all ? newest : newest.slice(0, 12)).map((ran) => <Program key={ran.id} runId={state.run.id} ran={ran} />)}
    </div>
  );
}

/** What it printed is only loaded when it is opened. */
function Program({ runId, ran }: { runId: string; ran: RunState['codeRuns'][number] }) {
  const [open, setOpen] = useState(false);
  const { data, error } = useLive<{ code: string | null; args: string[]; output: string; error: string | null }>(open ? `/runs/${runId}/code/${ran.id}` : null, []);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <strong>{ran.agent}</strong> {ran.path ? <code>{ran.path}</code> : `some ${ran.language === 'python' ? 'Python' : 'JavaScript'}`} <span className="small muted">{timeOfDay(ran.at)}, {(ran.ms / 1000).toFixed(1)} s</span> {ran.failed ? <span className="chip blocked">Failed</span> : null}
      </summary>
      {error ? <p className="error">{error}</p> : !data ? <p className="muted small">Loading…</p> : (
        <>
          {data.args.length ? <p className="small">Arguments: <code>{data.args.join(' ')}</code></p> : null}
          {data.code !== null ? <><h3>Code</h3><pre>{data.code}</pre></> : null}
          <h3>What it printed</h3>
          {data.output ? <pre>{data.output}</pre> : <p className="muted small">Nothing.</p>}
          {data.error ? <><h3>Why it failed</h3><pre>{data.error}</pre></> : null}
        </>
      )}
    </details>
  );
}

function LooksPanel({ state }: { state: RunState }) {
  const [all, setAll] = useState(false);
  if (!state.looks.length) return null;
  const newest = [...state.looks].reverse();
  return (
    <div className="looks-panel">
      <div className="row between">
        <h2>What agents saw{state.looks.some((look) => look.sound?.length) ? ' and heard' : ''}</h2>
        {newest.length > 12 ? <button className="btn link small" onClick={() => setAll(!all)}>{all ? 'Show recent' : `Show all ${newest.length}`}</button> : null}
      </div>
      <div className="looks">
        {(all ? newest : newest.slice(0, 12)).map((look) => look.clip ? (
          <div key={look.id}>
            <video controls preload="none" poster={`/api/runs/${state.run.id}/looks/${look.id}`} src={`/api/runs/${state.run.id}/looks/${look.id}/clip`} aria-label={`Recording of ${look.path}`} />
            <strong>{look.agent}</strong> <span className="small muted">{timeOfDay(look.at)} · watched {look.path} for {look.seconds} s, {look.screen.replace('_', ' ')} · {look.sound === null ? 'sound not recorded' : look.sound.length ? 'with sound' : 'no sound'} · <a href={`/api/runs/${state.run.id}/looks/${look.id}`} target="_blank" rel="noreferrer">what the agent got</a></span>
          </div>
        ) : (
          <a key={look.id} href={`/api/runs/${state.run.id}/looks/${look.id}`} target="_blank" rel="noreferrer">
            <img loading="lazy" src={`/api/runs/${state.run.id}/looks/${look.id}`} alt={look.screen === 'print' ? `${look.path} as it prints` : look.screen === 'pdf' ? `Pages of ${look.path}` : `${look.path} on a ${look.screen.replace('_', ' ')} screen`} />
            <strong>{look.agent}</strong> <span className="small muted">{timeOfDay(look.at)} · {look.path}, {look.screen.replace('_', ' ')}{look.steps.length ? `, after ${look.steps.length} step${look.steps.length === 1 ? '' : 's'}` : ''}{look.notes.length ? ` · ${look.notes.length} note${look.notes.length === 1 ? '' : 's'}` : ''}</span>
          </a>
        ))}
      </div>
    </div>
  );
}

function FileDiff({ runId, path, writes }: { runId: string; path: string; writes: number }) {
  const [files, setFiles] = useState<Array<{ path: string; original: string; final: string; created: boolean; changes: Array<{ id: number; agent_name: string; op: string; ts: number }> }> | null>(null);
  const [changeId, setChangeId] = useState<number | null>(null);
  const [change, setChange] = useState<{ before: string; after: string } | null>(null);
  useEffect(() => { void api('GET', `/runs/${runId}/files`).then(setFiles).catch(() => setFiles([])); }, [runId, path, writes]);
  useEffect(() => {
    setChange(null);
    if (changeId !== null) void api('GET', `/runs/${runId}/changes/${changeId}`).then(setChange).catch(() => setChange(null));
  }, [runId, changeId]);
  const file = files?.find((candidate) => candidate.path === path);
  if (!files) return <div className="muted small">Loading…</div>;
  if (!file) return <div className="muted small">No recorded change.</div>;
  return (
    <div>
      <div className="row wrap small">
        <button className={`btn chipbtn ${changeId === null ? 'on' : ''}`} onClick={() => setChangeId(null)}>Whole run</button>
        {file.changes.map((entry, index) => (
          <button key={entry.id} className={`btn chipbtn ${changeId === entry.id ? 'on' : ''}`} onClick={() => setChangeId(entry.id)}>
            {index + 1}. {entry.agent_name} {entry.op} {timeOfDay(entry.ts)}
          </button>
        ))}
      </div>
      {changeId === null ? <Diff before={file.original} after={file.final} /> : change ? <Diff before={change.before} after={change.after} /> : <div className="muted small">Loading…</div>}
    </div>
  );
}

function ActivityPanel({ state }: { state: RunState }) {
  const [all, setAll] = useState(false);
  const entries = all ? state.activity : state.activity.slice(-40);
  return (
    <div>
      <div className="row between">
        <h2>Activity</h2>
        {state.activity.length > 40 ? <button className="btn link small" onClick={() => setAll(!all)}>{all ? 'Show recent' : `Show all ${state.activity.length}`}</button> : null}
      </div>
      <p className="small muted">A log for you. Agents do not see it.</p>
      <div>
        {[...entries].reverse().map((entry) => (
          <div key={entry.id} className={`act ${entry.kind}`}>
            <span className="muted">{timeOfDay(entry.at)}</span><span>{entry.summary}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
