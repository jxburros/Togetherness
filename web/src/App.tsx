import { Agents } from './Agents';
import { api, dateTime, useConnected, useHashRoute, useLive } from './api';
import { GlobalBoardPage } from './GlobalBoard';
import { NewRun } from './NewRun';
import { Providers } from './Providers';
import { Run } from './Run';
import { Settings } from './Settings';
import { useUpdates } from './Updates';

interface RunList {
  runs: Array<{ id: string; directive: string; folder: string; status: string; outcome: string | null; startedAt: number; agents: string[] }>;
  activeRunIds: string[];
}

export function App() {
  const [route, go] = useHashRoute();
  const runs = useLive<RunList>('/runs', ['runs']);
  const updates = useUpdates();
  const connected = useConnected();
  const activeRuns = (runs.data?.runs ?? []).filter((run) => runs.data!.activeRunIds.includes(run.id));
  const active = activeRuns[0]?.id ?? null;
  const latest = runs.data?.runs[0]?.id ?? null;
  const runTarget = active ?? latest;
  const first = route.split('/')[1] || (runTarget ? 'run' : 'providers');
  // Up to 0.3.2 updates had their own page, which is what is open while that version updates to this one.
  const section = first === 'updates' ? 'settings' : first;
  const updateReady = updates?.available?.version;

  const tabs: Array<[string, string, string]> = [
    ['providers', 'Providers', '/providers'],
    ['agents', 'Agents', '/agents'],
    ['new', 'New Run', '/new'],
    ['run', activeRuns.length > 1 ? `Runs (${activeRuns.length})` : active ? 'Run' : 'Run Summary', runTarget ? `/run/${runTarget}` : '/runs'],
    ['runs', 'History', '/runs'],
    ['global', 'Global board', '/global'],
    ['settings', 'Settings', '/settings'],
  ];

  let page;
  if (section === 'providers') page = <Providers />;
  else if (section === 'agents') page = <Agents />;
  else if (section === 'new') page = <NewRun activeRuns={activeRuns.length} onStarted={(id) => go(`/run/${id}`)} />;
  else if (section === 'run') {
    const id = route.split('/')[2] ?? runTarget;
    page = id ? <>{activeRuns.some((run) => run.id !== id) ? <Going runs={activeRuns} shown={id} /> : null}<Run key={id} runId={id} /></> : <History runs={runs.data} />;
  } else if (section === 'global') page = <GlobalBoardPage id={route.split('/')[2] || null} go={go} />;
  else if (section === 'settings') page = <Settings updates={updates} activeRuns={activeRuns.length} />;
  else page = <History runs={runs.data} />;

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">Togetherness</div>
        <nav>
          {tabs.map(([key, label, href]) => (
            <a key={key} href={`#${href}`} className={section === key ? 'tab on' : 'tab'}>
              {label}
              {key === 'run' && active ? <span className="dot live" title={activeRuns.length === 1 ? 'A run is active' : `${activeRuns.length} runs are active`} /> : null}
              {key === 'settings' && updateReady ? <span className="chip live" title={`Version ${updateReady} is available`}>Update</span> : null}
            </a>
          ))}
        </nav>
      </header>
      <main>
        {connected || updates?.phase === 'restarting' ? null : (
          <div className="notice warn" role="status">Togetherness is not running. Start it again the way you did before, such as from the Start menu; this page then reconnects by itself. Everything you saved is still there.</div>
        )}
        {page}
      </main>
      {updates ? <footer className="foot small"><a href="#/settings">Version {updates.current}{updateReady ? `, ${updateReady} available` : ''}</a></footer> : null}
    </div>
  );
}

/** Every run in progress, to move between them. */
function Going({ runs, shown }: { runs: RunList['runs']; shown: string }) {
  return (
    <nav className="going" aria-label="Runs in progress">
      {runs.map((run) => (
        <a key={run.id} href={`#/run/${run.id}`} className={run.id === shown ? 'on' : ''} aria-current={run.id === shown ? 'page' : undefined}>
          <span className="going-title">{run.directive}</span>
          <span className="small">{run.status === 'paused' ? 'Paused' : 'Running'} · {run.agents.join(', ')}</span>
        </a>
      ))}
    </nav>
  );
}

function History({ runs }: { runs: RunList | null }) {
  if (!runs) return <p className="muted">Loading…</p>;
  if (runs.runs.length === 0) return <div className="empty">No runs yet. Set up a provider and agents, then start one from New Run.</div>;
  return (
    <section>
      <h1>History</h1>
      <div className="scroll"><table className="table">
        <thead>
          <tr><th>Started</th><th>Directive</th><th>Agents</th><th>Outcome</th></tr>
        </thead>
        <tbody>
          {runs.runs.map((run) => (
            <tr key={run.id}>
              <td className="nowrap"><a href={`#/run/${run.id}`}>{dateTime(run.startedAt)}</a></td>
              <td>{run.directive.length > 140 ? `${run.directive.slice(0, 140)}…` : run.directive}</td>
              <td>{run.agents.join(', ')}</td>
              <td><span className={`chip ${run.status === 'ended' ? run.outcome ?? '' : 'live'}`}>{run.status === 'ended' ? run.outcome : run.status}</span></td>
            </tr>
          ))}
        </tbody>
      </table></div>
    </section>
  );
}

export { api };
