import { useRef, useState } from 'react';
import { clock, count, dateTime, spending, useLive, type Spent } from './api';
import { AgentIcon, type Look } from './Blocks';

export interface RunList {
  runs: Array<{ id: string; number: number; title: string | null; directive: string; folder: string; status: string; outcome: string | null; startedAt: number; spent: Spent[]; agents: Array<Look & { id: string; name: string }> }>;
  /** How many there are, listed or not. */
  total: number;
  activeRunIds: string[];
}

export const runName = (run: { number: number; title: string | null }) => run.title ?? `Run ${run.number}`;

const ENDED: Record<string, string> = { handoff: 'Finished', idle: 'Ended idle', stopped: 'Stopped', limit: 'Ended at a limit', blocked: 'Ended blocked', interrupted: 'Interrupted' };

export function RunStatus({ status, outcome }: { status: string; outcome: string | null }) {
  const ended = status === 'ended';
  return <span className={`chip ${ended ? outcome ?? '' : 'live'}`}>{ended ? ENDED[outcome ?? ''] ?? outcome : status === 'paused' ? 'Paused' : 'Running'}</span>;
}

/** Minutes once there are any; seconds only for the shortest runs. */
export const duration = (ms: number) => (ms >= 60_000 ? count(Math.round(ms / 60_000), 'minute') : count(Number(clock(ms).split(':')[1]), 'second'));

const PAGE = 100;

/** Every run, newest first, a hundred at a time. `newest` is the list the app keeps anyway. */
export function Runs({ runs: newest }: { runs: RunList | null }) {
  const [limit, setLimit] = useState(PAGE);
  // The list the app keeps does not follow spending, so while something runs this page keeps its own.
  const own = limit > PAGE || !!newest?.activeRunIds.length;
  const more = useLive<RunList>(own ? `/runs?limit=${limit}` : null, ['runs', 'usage']);
  // What is on the page stays while a longer list loads.
  const last = useRef<RunList | null>(null);
  if (more.data) last.current = more.data;
  const runs = (own ? more.data ?? last.current : null) ?? newest;
  if (!runs) return <p className="muted">Loading…</p>;
  if (runs.runs.length === 0) return <div className="empty">No runs yet. Set up a provider and agents, then press New run.</div>;
  return (
    <section>
      <h1>Runs</h1>
      <ul className="list">
        {runs.runs.map((run) => (
          <li key={run.id} className="list-row run-row">
            <div>
              <a className="list-name" href={`#/run/${run.id}`}>{runName(run)}</a>
              <div className="small muted">{run.title ? `Run ${run.number} · ` : ''}{dateTime(run.startedAt)}</div>
            </div>
            <p className="two-lines">{run.directive}</p>
            <div className="small faces">{run.agents.map((agent) => <span key={agent.id} className="face"><AgentIcon agent={agent} size={24} /> {agent.name}</span>)}</div>
            <div className="run-end"><strong className="run-cost" title={run.status === 'ended' ? 'What this run cost' : 'What this run has cost so far'}>{spending(run.spent)}</strong><RunStatus status={run.status} outcome={run.outcome} /></div>
          </li>
        ))}
      </ul>
      {runs.runs.length < runs.total ? (
        <div className="row wrap">
          <button className="btn" disabled={limit > PAGE && !more.data && !more.error} onClick={() => setLimit(limit + PAGE)}>Show {Math.min(PAGE, runs.total - runs.runs.length)} more</button>
          <span className="muted">{runs.runs.length} of {runs.total} runs</span>
        </div>
      ) : null}
      {more.error ? <p className="error">{more.error}</p> : null}
    </section>
  );
}
