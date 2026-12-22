import { useEffect, useMemo, useState } from 'react';
import { api, clock, dateTime, money, timeOfDay, tokens, useAction, useLive } from './api';
import { AgentIcon, FileBlock, Quilt, type Look, type QuiltData } from './Blocks';
import { Diff } from './Diff';
import { LimitFields, RUN_LIMIT_KEYS, filled, type LimitValues } from './Limits';
import { CapBar, type CapView } from './Providers';

interface Post {
  id: number;
  authorId: string;
  author: string;
  kind: string;
  threadId: number;
  replyTo: number | null;
  body: string;
  mentions: string[];
  files: string[];
  at: number;
}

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
    callsUsed: number;
    activeMs: number;
    inFlight: number;
    queued: number;
    startedAt: number;
    endedAt: number | null;
  };
  quilt: QuiltData;
  agents: Array<Look & { id: string; name: string; model: string; connectionName: string; instructions: string; state: string; detail: string | null; turns: number; calls: number; inFlight: boolean; queued: boolean; unread: number; reviewing: boolean }>;
  posts: Post[];
  activity: Array<{ id: number; at: number; agent: string | null; kind: string; summary: string }>;
  handoffs: Array<{ id: number; proposer: string; body: string; outstanding: string[]; status: string; reviews: Array<{ name: string; verdict: string; issue?: string }>; createdAt: number }>;
  files: Array<{ path: string; created: boolean; deleted: boolean; disk: string; changes: Array<{ id: number; agent_name: string; op: string; ts: number }> }>;
  usage: Array<{ connectionId: string; connectionName: string; usage: any; byModel: Array<{ model: string; requests: number; cost: number }> }>;
  connections: Array<{ id: string; name: string; kind: string; currency: string; cap: CapView }>;
  unresolved: string[];
}

const OUTCOMES: Record<string, string> = {
  handoff: 'Finished with a reviewed handoff',
  idle: 'Ended idle',
  stopped: 'Stopped',
  limit: 'Ended at a limit',
  blocked: 'Ended blocked',
  interrupted: 'Interrupted',
};

export function Run({ runId }: { runId: string }) {
  const { data, error } = useLive<RunState>(`/runs/${runId}`, [`run:${runId}`, 'usage', 'runs']);
  const [openFile, setOpenFile] = useState<string | null>(null);
  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Loading…</p>;
  const ended = data.run.status === 'ended';

  return (
    <section className="run">
      <Controls state={data} />
      <Quilt quilt={data.quilt} agents={data.agents} />
      <Team state={data} />
      {ended ? <Summary state={data} onOpenFile={setOpenFile} /> : null}
      <details className="directive" open={!ended && data.posts.length === 0}>
        <summary>Directive · <code>{data.run.folder}</code></summary>
        <p className="pre">{data.run.directive}</p>
      </details>
      <div className="columns">
        <div className="col main">
          <BoardPanel state={data} onOpenFile={setOpenFile} />
        </div>
        <div className="col side">
          <FilesPanel state={data} open={openFile} onOpen={setOpenFile} />
          <UsagePanel state={data} />
          <ActivityPanel state={data} />
        </div>
      </div>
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
        {run.status !== 'ended' ? (
          <div className="row wrap">
            {run.status === 'running'
              ? <button className="btn" disabled={action.busy} onClick={() => post('pause')}>Pause</button>
              : <button className="btn primary" disabled={action.busy} onClick={() => post('resume')}>Resume</button>}
            <button className="btn" aria-expanded={editing} onClick={() => setEditing(!editing)}>{editing ? 'Close limits' : 'Limits'}</button>
            <button className="btn stopnow" disabled={action.busy} onClick={() => post('stop')}>Stop Now</button>
          </div>
        ) : null}
      </div>
      {run.reason ? <p className="reason">{run.reason}</p> : null}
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

function Summary({ state, onOpenFile }: { state: RunState; onOpenFile: (path: string) => void }) {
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
          <p className="pre handoff-text">{handoff.body}</p>
        </>
      ) : <p className="muted">No handoff was proposed during this run.</p>}
      {earlier.length ? (
        <details>
          <summary>{earlier.length} earlier proposal{earlier.length === 1 ? '' : 's'}</summary>
          {earlier.map((entry) => (
            <div key={entry.id} className="panel">
              <div className="small muted">#{entry.id} by {entry.proposer} · {entry.status} · {entry.reviews.map((review) => `${review.name}: ${review.verdict}${review.issue ? ` (${review.issue})` : ''}`).join(', ')}</div>
              <p className="pre">{entry.body}</p>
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

function BoardPanel({ state, onOpenFile }: { state: RunState; onOpenFile: (path: string) => void }) {
  const [body, setBody] = useState('');
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const [mentions, setMentions] = useState<string[]>([]);
  const action = useAction();
  const threads = useMemo(() => {
    const map = new Map<number, Post[]>();
    for (const post of state.posts) {
      const list = map.get(post.threadId) ?? [];
      list.push(post);
      map.set(post.threadId, list);
    }
    return [...map.values()];
  }, [state.posts]);
  const agents = new Map(state.agents.map((agent) => [agent.id, agent]));
  const changed = new Set(state.files.map((file) => file.path));
  const send = () => action.run(async () => {
    await api('POST', `/runs/${state.run.id}/posts`, { body, replyTo: replyTo ?? undefined, mentions });
    setBody('');
    setReplyTo(null);
    setMentions([]);
  });

  return (
    <div className="board">
      <h2>Message board</h2>
      {threads.length === 0 ? <p className="muted">No posts yet.</p> : null}
      {threads.map((thread) => (
        <div className="thread" key={thread[0]!.threadId}>
          {thread.map((post, index) => (
            <div key={post.id} className={`post ${index ? 'reply' : ''} ${post.kind === 'system' ? 'system' : ''} ${post.authorId === 'user' ? 'user' : ''}`}>
              {agents.has(post.authorId) ? <AgentIcon agent={agents.get(post.authorId)!} size={index ? 36 : 40} /> : null}
              <div>
                <div className="post-head">
                  <strong>{post.authorId === 'user' ? 'You' : post.author}</strong>
                  <span className="muted small">
                    {post.mentions.length ? `to ${post.mentions.join(', ')}, ` : ''}#{post.id}{post.replyTo ? `, reply to #${post.replyTo}` : ''}, {timeOfDay(post.at)}
                  </span>
                  {state.run.status !== 'ended' ? <button className="btn link small" onClick={() => setReplyTo(post.id)}>Reply</button> : null}
                </div>
                <div className="pre">{post.body}</div>
                {post.files.length ? (
                  <div className="row wrap">
                    {post.files.map((file) => (changed.has(file)
                      ? <button key={file} className="btn chipbtn" onClick={() => onOpenFile(file)}>{file}</button>
                      : <span key={file} className="chip">{file}</span>))}
                  </div>
                ) : null}
              </div>
            </div>
          ))}
        </div>
      ))}
      {state.run.status !== 'ended' ? (
        <div className="composer">
          <label htmlFor="composer">Post to the team</label>
          <div className="small muted">
            {replyTo ? <>Replying to #{replyTo} <button className="btn link small" onClick={() => setReplyTo(null)}>cancel</button>. </> : null}With nobody ticked, every agent is notified.
          </div>
          <textarea id="composer" rows={3} value={body} placeholder="Redirect the team, answer a question, or add context." onChange={(event) => setBody(event.target.value)} />
          <div className="row between wrap">
            <div className="row wrap">
              {state.agents.map((agent) => (
                <label key={agent.id} className="check small">
                  <input type="checkbox" checked={mentions.includes(agent.name)} onChange={(event) => setMentions(event.target.checked ? [...mentions, agent.name] : mentions.filter((name) => name !== agent.name))} />
                  {agent.name}
                </label>
              ))}
            </div>
            <button className="btn primary" disabled={!body.trim() || action.busy} onClick={send}>Post to {mentions.length ? mentions.join(', ') : 'everyone'}</button>
          </div>
          {action.error ? <p className="error">{action.error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

const STATES: Record<string, string> = { ready: 'Ready', working: 'Working', waiting: 'Waiting', blocked: 'Blocked' };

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
                {what}{agent.reviewing && live ? ', reviewing' : ''}{agent.unread ? `, ${agent.unread} unread` : ''}, {agent.calls} call{agent.calls === 1 ? '' : 's'}
              </div>
              <div className="small muted">{agent.connectionName} · {agent.model} · {agent.turns} turn{agent.turns === 1 ? '' : 's'}</div>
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
                  <tr><th>This run, provider-reported</th><td>{money(usage.provider.cost, connection.currency)}</td><td className="muted">{tokens(usage.provider.input)} in · {tokens(usage.provider.output)} out · {usage.provider.requestsReported}/{usage.requests} reported</td></tr>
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
