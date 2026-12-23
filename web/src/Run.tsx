import { useCallback, useEffect, useState } from 'react';
import { api, clock, dateTime, money, timeOfDay, tokens, useAction, useLive } from './api';
import { AgentIcon, FileBlock, Quilt, type Look, type QuiltData } from './Blocks';
import { Board, type Post } from './Board';
import { CapabilityList, type Capabilities, type CapabilityView } from './Capabilities';
import { Diff } from './Diff';
import { DiaryPanel, GlobalPostsPanel, type DiaryEntry, type GlobalPost } from './Entries';
import { FileViewer } from './FileViewer';
import { LimitFields, RUN_LIMIT_KEYS, filled, type LimitValues } from './Limits';
import { Markdown, type FileRef } from './Markdown';
import { CapBar, type CapView } from './Providers';

interface RunState {
  run: {
    id: string;
    directive: string;
    folder: string;
    status: 'running' | 'paused' | 'ended';
    pauseReason: string | null;
    outcome: string | null;
    reason: string | null;
    limits: LimitValues;
    capabilityView: CapabilityView;
    reportCards: boolean;
    canAskForCards: boolean;
    diary: boolean;
    globalBoard: { id: string; name: string } | null;
    callsUsed: number;
    activeMs: number;
    inFlight: number;
    queued: number;
    startedAt: number;
    endedAt: number | null;
  };
  quilt: QuiltData;
  agents: Array<Look & { id: string; name: string; model: string; connectionName: string; instructions: string; capabilities: Capabilities | null; state: string; detail: string | null; turns: number; calls: number; inFlight: boolean; queued: boolean; unread: number; reviewing: boolean; turnMs: number | null }>;
  posts: Post[];
  activity: Array<{ id: number; at: number; agent: string | null; kind: string; summary: string }>;
  handoffs: Array<{ id: number; proposer: string; body: string; outstanding: string[]; status: string; reviews: Array<{ name: string; verdict: string; issue?: string }>; createdAt: number }>;
  files: Array<{ path: string; created: boolean; deleted: boolean; disk: string; changes: Array<{ id: number; agent_name: string; op: string; ts: number }> }>;
  usage: Array<{ connectionId: string; connectionName: string; usage: any; byModel: Array<{ model: string; requests: number; cost: number }> }>;
  connections: Array<{ id: string; name: string; kind: string; currency: string; cap: CapView }>;
  looks: Array<{ id: number; agent: string; path: string; screen: string; steps: Array<{ action: string; selector?: string; text?: string; key?: string }>; notes: string[]; at: number }>;
  cards: Card[];
  diary: DiaryEntry[];
  globalPosts: GlobalPost[];
  unresolved: string[];
}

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

const OUTCOMES: Record<string, string> = {
  handoff: 'Finished: the team approved the handoff',
  idle: 'Ended idle',
  stopped: 'Stopped',
  limit: 'Ended at a limit',
  blocked: 'Ended blocked',
  interrupted: 'Interrupted',
};

export function Run({ runId }: { runId: string }) {
  const { data, error } = useLive<RunState>(`/runs/${runId}`, [`run:${runId}`, 'usage', 'runs']);
  const [openFile, setOpenFile] = useState<string | null>(null);
  const [viewing, setViewing] = useState<FileRef | null>(null);
  const view = useCallback((ref: FileRef) => setViewing(ref), []);
  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const ended = data.run.status === 'ended';

  return (
    <section className="run">
      <Controls state={data} />
      <Quilt quilt={data.quilt} agents={data.agents} />
      <Team state={data} />
      {ended ? <BringBack state={data} /> : null}
      {ended ? <Summary state={data} onOpenFile={setOpenFile} onView={view} /> : null}
      <ReportCards state={data} onView={view} />
      <details className="directive" open={!ended && data.posts.length === 0}>
        <summary>Directive · <code>{data.run.folder}</code></summary>
        <div className="panel"><Markdown body={data.run.directive} /></div>
      </details>
      <div className="columns">
        <div className="col main">
          <Board runId={data.run.id} live={!ended} posts={data.posts} agents={data.agents} files={data.files} handoffs={data.handoffs} onOpen={view} />
        </div>
        <div className="col side">
          <FilesPanel state={data} open={openFile} onOpen={setOpenFile} />
          <LooksPanel state={data} />
          {data.run.diary ? <DiaryPanel entries={data.diary} /> : null}
          {data.run.globalBoard ? <GlobalPostsPanel board={data.run.globalBoard} posts={data.globalPosts} /> : null}
          <UsagePanel state={data} />
          <ActivityPanel state={data} />
        </div>
      </div>
      {viewing ? <FileViewer key={`${viewing.path}:${viewing.start}:${viewing.revision}`} runId={data.run.id} target={viewing} onClose={() => setViewing(null)} /> : null}
    </section>
  );
}

function Controls({ state }: { state: RunState }) {
  const { run } = state;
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
  const atLimit = run.pauseReason === 'limit_calls' || run.pauseReason === 'limit_time';
  const pageLooks = state.looks.filter((look) => look.screen !== 'pdf').length;
  const sewn = `${run.callsUsed} of ${run.limits.maxCalls} calls sewn in`;
  const title = run.status === 'ended' ? OUTCOMES[run.outcome ?? ''] ?? run.outcome : run.status === 'paused' ? `Paused with ${sewn}` : sewn;

  return (
    <>
      <div className="controls">
        <div>
          <h1>{title}</h1>
          {run.status === 'ended'
            ? <p>{sewn} over {clock(elapsed)}. Started {dateTime(run.startedAt)}.</p>
            : <p>{run.status === 'paused' ? 'Stopped the clock at' : 'Running for'} {clock(elapsed)} of {run.limits.maxMinutes} minutes. {run.inFlight} call{run.inFlight === 1 ? '' : 's'} in flight, {run.queued} queued.</p>}
        </div>
        <div className="row wrap">
          <a className="btn" href={`/api/runs/${run.id}/export`} download>Export</a>
          {run.status !== 'ended' ? <>
            {run.status === 'running'
              ? <button className="btn" disabled={action.busy} onClick={() => post('pause')}>Pause</button>
              : <button className="btn primary" disabled={action.busy} onClick={() => post('resume')}>Resume</button>}
            <button className="btn" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? 'Close limits' : 'Limits'}</button>
            <button className="btn stopnow" disabled={action.busy} onClick={() => post('stop')}>Stop Now</button>
          </> : null}
        </div>
      </div>
      {run.reason ? <p className="reason">{run.reason}</p> : null}
      {run.outcome === 'handoff' ? <p className="notice">The approval means the reviewers read the files. {pageLooks ? `Agents looked at the pages in a browser ${pageLooks === 1 ? 'once' : `${pageLooks} times`}, but could not run anything else, so try it yourself.` : 'Nobody has tried it out yet.'}</p> : null}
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
function BringBack({ state }: { state: RunState }) {
  const meta = useLive<{ defaults: { callsPerAgent: number; minutes: number } }>('/meta', []);
  const [open, setOpen] = useState(false);
  const [body, setBody] = useState('');
  const [to, setTo] = useState('');
  const [limits, setLimits] = useState<Record<string, string>>({});
  const action = useAction();
  const defaults = meta.data?.defaults;
  if (!open) return <div className="bring-back"><button className="btn primary" onClick={() => setOpen(true)}>Bring the team back</button> <span className="muted">to ask about the project or have something changed.</span></div>;
  return (
    <div className="card form">
      <h2>Bring the team back</h2>
      <p className="muted">The same agents return to this board and folder, with a record of what they did. If they only answer you, the handoff stands.</p>
      <label className="full">Your message
        <textarea rows={4} value={body} onChange={(event) => setBody(event.target.value)} placeholder="Ask a question, or describe what should change" />
      </label>
      <div className="fields">
        <label>For
          <select value={to} onChange={(event) => setTo(event.target.value)}>
            <option value="">Everyone</option>
            {state.agents.map((agent) => <option key={agent.id} value={agent.name}>{agent.name}</option>)}
          </select>
          <span className="muted small">{to ? `Only ${to} starts; ${to} can call on the others.` : 'Everyone starts, which uses at least one call each.'}</span>
        </label>
        <label>Model calls for this
          <input inputMode="numeric" value={limits.maxCalls ?? ''} placeholder={defaults ? String(defaults.callsPerAgent * state.agents.length) : ''} onChange={(event) => setLimits({ ...limits, maxCalls: event.target.value })} />
        </label>
        <label>Minutes for this
          <input inputMode="decimal" value={limits.maxMinutes ?? ''} placeholder={defaults ? String(defaults.minutes) : ''} onChange={(event) => setLimits({ ...limits, maxMinutes: event.target.value })} />
        </label>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy || !body.trim()} onClick={() => action.run(() => api('POST', `/runs/${state.run.id}/reassemble`, { body, mentions: to ? [to] : [], ...filled(limits) }))}>Send</button>
        <button className="btn" onClick={() => setOpen(false)}>Cancel</button>
      </div>
    </div>
  );
}

function Summary({ state, onOpenFile, onView }: { state: RunState; onOpenFile: (path: string) => void; onView: (ref: FileRef) => void }) {
  const paths = state.files.map((file) => file.path).join('\n');
  const handoff = state.handoffs[0];
  const earlier = state.handoffs.slice(1);
  return (
    <div className="card summary">
      <h2>Run Summary</h2>
      <h3>Handoff</h3>
      {handoff ? (
        <>
          <div className="small muted">
            #{handoff.id} by {handoff.proposer} · <span className={`chip ${handoff.status}`}>{handoff.status === 'accepted' ? 'accepted' : handoff.status === 'objected' ? 'returned with objections' : 'review not finished'}</span>
            {handoff.reviews.length ? <> · {handoff.reviews.map((review) => `${review.name}: ${review.verdict === 'approve' ? 'approved' : review.verdict === 'object' ? 'objected' : 'did not review'}`).join(', ')}</> : null}
          </div>
          <div className="handoff-text"><Markdown body={handoff.body} files={paths} onOpen={onView} /></div>
        </>
      ) : <p className="muted">No handoff was proposed during this run.</p>}
      {earlier.length ? (
        <details>
          <summary>{earlier.length} earlier proposal{earlier.length === 1 ? '' : 's'}</summary>
          {earlier.map((entry) => (
            <div key={entry.id} className="panel">
              <div className="small muted">#{entry.id} by {entry.proposer} · {entry.status} · {entry.reviews.map((review) => `${review.name}: ${review.verdict}${review.issue ? ` (${review.issue})` : ''}`).join(', ')}</div>
              <Markdown body={entry.body} files={paths} onOpen={onView} />
            </div>
          ))}
        </details>
      ) : null}
      <h3>Unresolved</h3>
      {state.unresolved.length ? <ul>{state.unresolved.map((item, index) => <li key={index}>{item}</li>)}</ul> : <p className="muted">Nothing was left open.</p>}
      <h3>Changed files</h3>
      <Restore state={state} onOpenFile={onOpenFile} />
    </div>
  );
}

/** What each agent told the user about the run, next to what the app recorded about it. */
function ReportCards({ state, onView }: { state: RunState; onView: (ref: FileRef) => void }) {
  const action = useAction();
  const { run, cards } = state;
  const ended = run.status === 'ended';
  if (!cards.length && !ended) return null;
  const ask = run.canAskForCards ? (
    <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/runs/${run.id}/cards`))}>{cards.length ? 'Ask again' : 'Ask for report cards'}</button>
  ) : null;
  const error = action.error ? <p className="error">{action.error}</p> : null;
  if (!cards.length) {
    if (ask) return <div className="bring-back">{ask} <span className="muted">to hear privately from each agent how it went. About one call each.</span>{error}</div>;
    return run.reportCards && Date.now() - (run.endedAt ?? 0) > 60_000 ? <p className="muted">No report cards were given. The app can no longer ask: it keeps a team's conversations only until it restarts, and only for the last few runs.</p> : null;
  }
  const paths = state.files.map((file) => file.path).join('\n');
  const rounds = [...new Set(cards.map((card) => card.askedAt))];
  const round = (at: number) => <div className="report-cards">{cards.filter((card) => card.askedAt === at).map((card) => <ReportCard key={card.id} card={card} look={state.agents.find((agent) => agent.id === card.agentId)} paths={paths} onView={onView} />)}</div>;
  return (
    <div className="card">
      <div className="row between"><h2>Report Cards</h2>{ask}</div>
      <p className="muted">Each agent answered on its own, and teammates do not see it. These are opinions: compare them with the record under each name.</p>
      {error}
      {round(rounds[0]!)}
      {rounds.slice(1).map((at) => <details key={at}><summary>Asked earlier, {dateTime(at)}</summary>{round(at)}</details>)}
    </div>
  );
}

function ReportCard({ card, look, paths, onView }: { card: Card; look: Look | undefined; paths: string; onView: (ref: FileRef) => void }) {
  const said = card.answers?.filter((answer) => answer.text !== null) ?? [];
  const nothing = card.answers?.filter((answer) => answer.text === null) ?? [];
  return (
    <article>
      <div className="row">
        {look ? <AgentIcon agent={look} size={40} /> : null}
        <div><h3>{card.agent}</h3><div className="small muted">{card.record} · {money(card.facts.cost, card.facts.currency)}</div></div>
      </div>
      {card.status === 'asking' ? <p className="muted" role="status">Answering…</p> : null}
      {card.status === 'unable' ? <p className="error">No card. {card.detail}</p> : null}
      {card.status === 'unread' ? <><p className="error">Its answer was not a report card.</p>{card.detail ? <p className="pre">{card.detail}</p> : null}</> : null}
      {said.map((answer) => <div key={answer.key}><h4>{answer.title}</h4><Markdown body={answer.text!} files={paths} onOpen={onView} /></div>)}
      {card.teammates.length ? <><h4>On teammates</h4>{card.teammates.map((entry, index) => <div key={index} className="on-teammate"><strong>{entry.name}</strong><Markdown body={entry.assessment} files={paths} onOpen={onView} /></div>)}</> : null}
      {nothing.length ? <p className="small muted">Nothing to report on: {nothing.map((answer) => answer.title.toLowerCase()).join('; ')}.</p> : null}
    </article>
  );
}

function Restore({ state, onOpenFile }: { state: RunState; onOpenFile: (path: string) => void }) {
  const action = useAction();
  const [results, setResults] = useState<Array<{ path: string; status: string; detail?: string }> | null>(null);
  const restore = (paths: string[] | null, force = false) => action.run(async () => {
    setResults((await api('POST', `/runs/${state.run.id}/restore`, { paths, force })).results);
  });
  if (state.files.length === 0) return <p className="muted">The run changed no files.</p>;
  const conflicts = results?.filter((result) => result.status === 'conflict') ?? [];
  return (
    <>
      <div className="scroll"><table className="table small">
        <thead><tr><th>File</th><th>Change</th><th>On disk now</th><th></th></tr></thead>
        <tbody>
          {state.files.map((file) => (
            <tr key={file.path}>
              <td><button className="btn link" onClick={() => onOpenFile(file.path)}><code>{file.path}</code></button></td>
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
    </>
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

const STATES: Record<string, string> = { ready: 'Ready', working: 'Working', waiting: 'Waiting', blocked: 'Blocked' };

/** Whether the agents know, next to what they can do. */
const TOLD: Record<CapabilityView, string> = { hidden: ' (not told)', own: ' (told only this agent)', all: ' (told everyone)' };

function Team({ state }: { state: RunState }) {
  const live = state.run.status !== 'ended';
  return (
    <div className="team">
      {state.agents.map((agent) => {
        const what = live && agent.inFlight ? 'Model responding' : live && agent.queued ? 'Queued for a call' : STATES[agent.state] ?? agent.state;
        return (
          <div className="member" key={agent.id}>
            <AgentIcon agent={agent} size={64} />
            <div>
              <div className="agent-name">{agent.name}</div>
              <div className={agent.state === 'blocked' ? 'error' : ''}>
                {what}{live && agent.turnMs !== null && agent.turnMs >= 60_000 ? `, ${clock(agent.turnMs)} into this turn` : ''}{agent.reviewing && live ? ', reviewing' : ''}{agent.unread ? `, ${agent.unread} unread` : ''}, {agent.calls} call{agent.calls === 1 ? '' : 's'}
              </div>
              <div className="small muted">{agent.connectionName} · {agent.model} · {agent.turns} turn{agent.turns === 1 ? '' : 's'}</div>
              {agent.capabilities ? <div className="small muted">Can do: <CapabilityList capabilities={agent.capabilities} />{TOLD[state.run.capabilityView]}</div> : null}
              {agent.detail ? <div className={`small ${agent.state === 'blocked' ? 'error' : 'muted'}`}>{agent.detail}</div> : null}
              {agent.instructions ? (
                <details className="small">
                  <summary className="muted">Instructions for this run</summary>
                  <p className="pre">{agent.instructions}</p>
                </details>
              ) : null}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function UsagePanel({ state }: { state: RunState }) {
  const byConnection = new Map(state.usage.map((entry) => [entry.connectionId, entry]));
  return (
    <div>
      <h2>Usage</h2>
      {state.connections.map((connection) => {
        const entry = byConnection.get(connection.id);
        const usage = entry?.usage;
        return (
          <div className="usage" key={connection.id}>
            <div className="row between"><strong>{connection.name}</strong><span className="small muted">{connection.kind}</span></div>
            {usage ? (
              <table className="table small tight">
                <tbody>
                  <tr><th>This run, app tally {usage.app.estimated ? <span className="chip est">estimated</span> : null}</th><td>{money(usage.app.cost, connection.currency)}</td><td className="muted">{tokens(usage.app.input)} in · {tokens(usage.app.output)} out</td></tr>
                  <tr><th>This run, provider-reported</th><td>{money(usage.provider.cost, connection.currency)}</td><td className="muted">{tokens(usage.provider.input)} in ({tokens(usage.provider.cached)} cached) · {tokens(usage.provider.output)} out · {usage.provider.requestsReported}/{usage.requests} reported</td></tr>
                </tbody>
              </table>
            ) : <div className="small muted">No requests yet.</div>}
            <div className="small muted">Connection tally against its caps (all runs this cycle):</div>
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
    <div>
      <h2>Files changed</h2>
      {state.files.length === 0 ? <p className="muted small">No file changes yet.</p> : null}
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

/** The pictures agents were shown of the pages they are building and the PDFs they opened, newest first. */
function LooksPanel({ state }: { state: RunState }) {
  const [all, setAll] = useState(false);
  if (!state.looks.length) return null;
  const newest = [...state.looks].reverse();
  return (
    <div>
      <div className="row between">
        <h2>What agents saw</h2>
        {newest.length > 6 ? <button className="btn link small" onClick={() => setAll(!all)}>{all ? 'Show recent' : `Show all ${newest.length}`}</button> : null}
      </div>
      <div className="looks">
        {(all ? newest : newest.slice(0, 6)).map((look) => (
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
      <div className="activity">
        {[...entries].reverse().map((entry) => (
          <div key={entry.id} className={`act ${entry.kind}`}>
            <span className="muted">{timeOfDay(entry.at)}</span><span>{entry.summary}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
