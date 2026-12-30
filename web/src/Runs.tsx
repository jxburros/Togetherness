import { useEffect, useRef, useState } from 'react';
import { api, clock, count, dateTime, spending, useAction, useLive, type Spent } from './api';
import { AgentIcon, type Look } from './Blocks';

export interface RunList {
  runs: Array<{ id: string; number: number; title: string | null; directive: string; folder: string; status: string; pauseReason: string | null; asks: number; outcome: string | null; startedAt: number; spent: Spent[]; handoff: { by: string; accepted: boolean; text: string } | null; agents: Array<Look & { id: string; name: string; calls: number }> }>;
  /** How many there are, listed or not. */
  total: number;
  /** How many are archived. */
  archived: number;
  activeRunIds: string[];
}

export const runName = (run: { number: number; title: string | null }) => run.title ?? `Run ${run.number}`;

const ENDED: Record<string, string> = { handoff: 'Finished', idle: 'Ended without a handoff', stopped: 'Stopped', limit: 'Ended at a limit', blocked: 'Ended, no provider worked', interrupted: 'Cut off by a restart' };

export function RunStatus({ status, outcome }: { status: string; outcome: string | null }) {
  const ended = status === 'ended';
  return <span className={`chip ${ended ? outcome ?? '' : 'live'}`}>{ended ? ENDED[outcome ?? ''] ?? outcome : status === 'paused' ? 'Paused' : 'Running'}</span>;
}

/** Minutes once there are any; seconds only for the shortest runs. */
export const duration = (ms: number) => (ms >= 60_000 ? count(Math.round(ms / 60_000), 'minute') : count(Number(clock(ms).split(':')[1]), 'second'));

const PAGE = 100;
const SORTS = [['newest', 'Newest'], ['oldest', 'Oldest'], ['name', 'Name'], ['cost', 'Cost'], ['longest', 'Time taken']] as const;
const SORT_KEY = 'togetherness.runs.sort';

const FACES = 3;

/** The agents that did most, and how many more there were. */
function Busiest({ agents }: { agents: RunList['runs'][number]['agents'] }) {
  const sorted = [...agents].sort((a, b) => b.calls - a.calls);
  const shown = sorted.slice(0, FACES);
  const rest = sorted.slice(shown.length);
  return (
    <div className="small busiest">
      {shown.map((agent) => <span key={agent.id} className="face" title={agent.name}><AgentIcon agent={agent} size={24} /> <span>{agent.name}</span></span>)}
      {rest.length ? <span className="muted more" title={rest.map((agent) => agent.name).join(', ')}>+{rest.length} more</span> : null}
    </div>
  );
}

/** Every run, a hundred at a time, to search, sort and put away. `newest` is the list the app keeps anyway. */
export function Runs({ runs: newest }: { runs: RunList | null }) {
  const [limit, setLimit] = useState(PAGE);
  const [archived, setArchived] = useState(false);
  const [sort, setSort] = useState<string>(() => SORTS.find(([key]) => key === window.localStorage.getItem(SORT_KEY))?.[0] ?? 'newest');
  const [typed, setTyped] = useState('');
  const [search, setSearch] = useState('');
  const action = useAction();
  useEffect(() => {
    const timer = window.setTimeout(() => { setSearch(typed.trim()); setLimit(PAGE); }, 200);
    return () => window.clearTimeout(timer);
  }, [typed]);
  // The list the app keeps does not follow spending, so while something runs this page keeps its own.
  const plain = !archived && sort === 'newest' && !search && limit === PAGE;
  const own = !plain || !!newest?.activeRunIds.length;
  const query = new URLSearchParams({ limit: String(limit), sort, ...(search ? { q: search } : {}), ...(archived ? { archived: '1' } : {}) });
  const more = useLive<RunList>(own ? `/runs?${query}` : null, ['runs', 'usage']);
  // What is on the page stays while another list loads.
  const last = useRef<RunList | null>(null);
  if (more.data) last.current = more.data;
  const runs = (own ? more.data ?? last.current : null) ?? newest;
  if (!runs) return <p className="muted">Loading…</p>;
  const nothing = newest && !newest.total && !newest.archived;
  if (nothing) return <section><h1>Runs</h1><div className="empty">No runs yet. Set up a provider and agents, then press New run.</div></section>;
  const remove = (run: RunList['runs'][number]) => {
    const name = runName(run);
    if (!window.confirm(`Delete ${name} for good?\n\nIts board, transcripts, file history, diaries and report cards are deleted from the app, and this cannot be undone. Export it first if you may want it.\n\nThe files in its folder stay. So does what it cost, which still counts towards your caps.`)) return;
    void action.run(() => api('DELETE', `/runs/${run.id}`));
  };
  return (
    <section>
      <div className="row between wrap">
        <h1>{archived ? 'Archived runs' : 'Runs'}</h1>
        <div className="row wrap">
          <a className="btn" download href="/api/transcripts/export" title="Every run's transcripts in one zip, archived runs included: what each agent was told, said and did. They hold what the agents read, so look through them before you share them.">Export all transcripts</a>
          {archived || newest?.archived ? <button className="btn" onClick={() => { setArchived(!archived); setLimit(PAGE); }}>{archived ? 'Back to runs' : `Archived runs (${newest!.archived})`}</button> : null}
        </div>
      </div>
      <div className="row wrap list-tools">
        <input type="search" className="grow" aria-label="Find a run" placeholder="Find by title, number, directive, agent or folder" value={typed} onChange={(event) => setTyped(event.target.value)} />
        <label className="inline">Sort by
          <select value={sort} onChange={(event) => { setSort(event.target.value); setLimit(PAGE); window.localStorage.setItem(SORT_KEY, event.target.value); }}>
            {SORTS.map(([key, label]) => <option key={key} value={key}>{label}</option>)}
          </select>
        </label>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      {runs.runs.length ? (
        <ul className="list">
          {runs.runs.map((run) => (
            <li key={run.id} className="list-row run-row">
              <div>
                <a className="list-name" href={`#/run/${run.id}`}>{runName(run)}</a>
                <div className="small muted one-line">{run.title ? `Run ${run.number} · ` : ''}{dateTime(run.startedAt)}</div>
                <Busiest agents={run.agents} />
              </div>
              <div className="run-gist">
                <p className="two-lines"><span className="muted">Asked: </span>{run.directive}</p>
                <p className="two-lines">{run.handoff
                  ? <><span className="muted">{run.handoff.accepted ? 'Handed off: ' : 'Proposed, not approved: '}</span>{run.handoff.text}</>
                  : <span className="muted">{run.status === 'ended' ? 'No handoff.' : 'No handoff yet.'}</span>}</p>
              </div>
              <div className="run-end">
                <strong className="run-cost" title={run.status === 'ended' ? 'What this run cost' : 'What this run has cost so far'}>{spending(run.spent)}</strong>
                <RunStatus status={run.status} outcome={run.outcome} />
                {run.status === 'ended' ? (
                  <span className="run-put">
                    <button className="btn link small flush" disabled={action.busy} aria-label={`${archived ? 'Restore' : 'Archive'} ${runName(run)}`} onClick={() => action.run(() => api('POST', `/runs/${run.id}/archive`, { archived: !archived }))}>{archived ? 'Restore' : 'Archive'}</button>
                    <button className="btn link small" disabled={action.busy} aria-label={`Delete ${runName(run)}`} onClick={() => remove(run)}>Delete</button>
                  </span>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : <div className="empty">{search ? `No ${archived ? 'archived ' : ''}run matches “${search}”.${!archived && newest?.archived ? ' Archived runs are searched on their own page.' : ''}` : archived ? 'No archived runs.' : 'Every run is archived.'}</div>}
      {runs.runs.length < runs.total ? (
        <div className="row wrap">
          <button className="btn" disabled={own && !more.data && !more.error} onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, runs.total - runs.runs.length)} more</button>
          <span className="muted">{runs.runs.length} of {runs.total} runs</span>
        </div>
      ) : null}
      {more.error ? <p className="error">{more.error}</p> : null}
    </section>
  );
}
