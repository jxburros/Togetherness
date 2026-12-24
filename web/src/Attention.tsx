import { useEffect, useState } from 'react';
import { count } from './api';
import { runName, type RunList } from './Runs';

type Listed = RunList['runs'][number];

/** Kept in the browser, so that a run that ends while the page is closed or reloading is still mentioned. */
const RUNNING = 'togetherness.running';
const FINISHED = 'togetherness.finished';
const read = (key: string): string[] => { try { const list = JSON.parse(window.localStorage.getItem(key) ?? '[]'); return Array.isArray(list) ? list.map(String) : []; } catch { return []; } };
const write = (key: string, list: string[]) => { const next = JSON.stringify(list); if (window.localStorage.getItem(key) !== next) window.localStorage.setItem(key, next); };

/** Why a run in progress is waiting for the user, if it is. A run they paused themselves is not. */
function needOf(run: Listed): string | null {
  if (run.status === 'ended') return null;
  if (run.asks) return run.asks === 1 ? 'is waiting for your answer' : `is waiting for you on ${count(run.asks, 'post')}`;
  if (run.status !== 'paused') return null;
  return { limit_calls: 'is paused at its call limit', limit_time: 'is paused at its time limit', limit_cost: 'is paused at its cost limit', blocked: 'is paused because no agent can continue' }[run.pauseReason ?? ''] ?? null;
}

export interface Attention { needs: Array<{ run: Listed; why: string }>; finished: Listed[]; dismiss: (id: string) => void }

/** Which runs want the user: also shown in the title of the tab, for when another one is in front. */
export function useAttention(runs: RunList | null, /** The run on the page. */ open: string | null): Attention {
  const [finished, setFinished] = useState(() => read(FINISHED));
  useEffect(() => {
    const check = () => {
      let done = read(FINISHED);
      if (runs) {
        const byId = new Map(runs.runs.map((run) => [run.id, run]));
        for (const id of read(RUNNING)) {
          const run = byId.get(id);
          // Whoever stopped it knows.
          if (run?.status === 'ended' && run.outcome !== 'stopped' && !done.includes(id)) done.push(id);
        }
        write(RUNNING, runs.activeRunIds);
        // Brought back, archived or deleted since.
        done = done.filter((id) => byId.get(id)?.status === 'ended');
      }
      if (open && document.visibilityState === 'visible') done = done.filter((id) => id !== open);
      write(FINISHED, done);
      setFinished((old) => (old.join() === done.join() ? old : done));
    };
    check();
    document.addEventListener('visibilitychange', check);
    window.addEventListener('storage', check);
    return () => {
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('storage', check);
    };
  }, [runs, open]);

  const listed = runs?.runs ?? [];
  const needs = listed.flatMap((run) => { const why = needOf(run); return why ? [{ run, why }] : []; });
  const over = listed.filter((run) => finished.includes(run.id));
  const active = listed.filter((run) => run.status !== 'ended');
  const title = needs.length ? `(${needs.length}) ${needs.length === 1 ? `${runName(needs[0]!.run)} needs you` : 'Runs need you'}`
    : over.length ? `${over.length === 1 ? `${runName(over[0]!)} has ended` : `${over.length} runs have ended`}`
      : active.length === 1 ? `${runName(active[0]!)} ${active[0]!.status === 'paused' ? 'paused' : 'running'}` : active.length ? `${active.length} runs going` : '';
  useEffect(() => { document.title = title ? `${title} · Togetherness` : 'Togetherness'; }, [title]);
  return { needs, finished: over, dismiss: (id) => { const next = read(FINISHED).filter((other) => other !== id); write(FINISHED, next); setFinished(next); } };
}

/** At the top of every page except the run's own. */
export function AttentionBar({ attention, open }: { attention: Attention; open: string | null }) {
  const needs = attention.needs.filter(({ run }) => run.id !== open);
  const finished = attention.finished.filter((run) => run.id !== open);
  return (
    <div role="status" className="attention">
      {needs.map(({ run, why }) => <div key={run.id} className="needs-you"><span><strong>{runName(run)}</strong> {why}.</span><a className="btn" href={`#/run/${run.id}/board`}>{run.asks ? 'Answer' : 'Open'}</a></div>)}
      {finished.map((run) => <div key={run.id} className="has-ended"><span><strong>{runName(run)}</strong> has ended{run.outcome === 'handoff' ? ' with a handoff' : run.outcome === 'idle' ? ' without a handoff' : ''}.</span><a className="btn" href={`#/run/${run.id}`}>See it</a><button className="btn link small" onClick={() => attention.dismiss(run.id)}>Dismiss</button></div>)}
    </div>
  );
}
