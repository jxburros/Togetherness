import { Agents } from './Agents';
import { api, dateTime, useHashRoute, useLive } from './api';
import { NewRun } from './NewRun';
import { Providers } from './Providers';
import { Run } from './Run';
import { Updates, useUpdates } from './Updates';

interface RunList {
  runs: Array<{ id: string; directive: string; folder: string; status: string; outcome: string | null; startedAt: number; agents: string[] }>;
  activeRunId: string | null;
}

export function App() {
  const [route, go] = useHashRoute();
  const runs = useLive<RunList>('/runs', ['runs']);
  const updates = useUpdates();
  const active = runs.data?.activeRunId ?? null;
  const latest = runs.data?.runs[0]?.id ?? null;
  const runTarget = active ?? latest;
  const section = route.split('/')[1] || (runTarget ? 'run' : 'providers');

  const tabs: Array<[string, string, string]> = [
    ['providers', 'Providers', '/providers'],
    ['agents', 'Agents', '/agents'],
    ['new', 'New Run', '/new'],
    ['run', active ? 'Run' : 'Run Summary', runTarget ? `/run/${runTarget}` : '/runs'],
    ['runs', 'History', '/runs'],
  ];

  let page;
  if (section === 'providers') page = <Providers />;
  else if (section === 'agents') page = <Agents />;
  else if (section === 'new') page = <NewRun activeRunId={active} onStarted={(id) => go(`/run/${id}`)} />;
  else if (section === 'run') {
    const id = route.split('/')[2] ?? runTarget;
    page = id ? <Run key={id} runId={id} /> : <History runs={runs.data} />;
  } else if (section === 'updates') page = <Updates status={updates} runActive={!!active} />;
  else page = <History runs={runs.data} />;

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">Togetherness</div>
        <nav>
          {tabs.map(([key, label, href]) => (
            <a key={key} href={`#${href}`} className={section === key ? 'tab on' : 'tab'}>
              {label}
              {key === 'run' && active ? <span className="dot live" title="A run is active" /> : null}
            </a>
          ))}
          {updates?.available ? <a href="#/updates" className={section === 'updates' ? 'tab on' : 'tab'}>Update<span className="dot live" /></a> : null}
        </nav>
      </header>
      <main>{page}</main>
      {updates ? <footer className="foot small"><a href="#/updates">Version {updates.current}{updates.available ? `, ${updates.available.version} available` : ''}</a></footer> : null}
    </div>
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
