import { AttentionBar, useAttention } from './Attention';
import { useAsking } from './Devices';
import { AgentPage } from './AgentPage';
import { Agents } from './Agents';
import { useDraftBegun } from './draft';
import { useConnected, useHashRoute, useLive } from './api';
import { GlobalBoardPage } from './GlobalBoard';
import { Models } from './Models';
import { NewRun } from './NewRun';
import { Providers } from './Providers';
import { Records } from './Records';
import { Run } from './Run';
import { Runs, runName, type RunList } from './Runs';
import { useSession } from './session';
import { Search } from './Search';
import { Settings } from './Settings';
import { useUpdates } from './Updates';

export function App() {
  const [route, go] = useHashRoute();
  const runs = useLive<RunList>('/runs', ['runs']);
  const updates = useUpdates();
  const connected = useConnected();
  const drafting = useDraftBegun();
  const { server } = useSession();
  const asking = useAsking();
  const activeRuns = (runs.data?.runs ?? []).filter((run) => runs.data!.activeRunIds.includes(run.id));
  const active = activeRuns[0]?.id ?? null;
  const latest = runs.data?.runs[0]?.id ?? null;
  const runTarget = active ?? latest;
  const first = route.split('/')[1] || (runTarget ? 'run' : 'providers');
  // Up to 0.3.2 updates had their own page, which is what is open while that version updates to this one.
  const section = first === 'updates' ? 'settings' : first;
  const updateReady = updates?.available?.version;

  const live = activeRuns.length > 1 ? `${activeRuns.length} running` : activeRuns[0] ? runName(activeRuns[0]) : null;
  const tabs: Array<[string, string, string]> = [
    // What is going on now stays one click away.
    ...(live ? [['run', live, `/run/${active}`] as [string, string, string]] : []),
    ['runs', 'Runs', '/runs'],
    ['agents', 'Agents', '/agents'],
    ['models', 'Models', '/models'],
    ['global', 'Global board', '/global'],
    ['records', 'Records', '/records'],
    ['search', 'Search', '/search'],
    ['providers', 'Providers', '/providers'],
    ['settings', 'Settings', asking ? '/settings/devices' : '/settings'],
  ];
  const id = section === 'run' ? route.split('/')[2] || runTarget : null;
  const attention = useAttention(runs.data, id);
  const current = section === 'run' && !activeRuns.some((run) => run.id === id) ? 'runs' : section;

  let page;
  if (section === 'providers') page = <Providers shown={route.split('/')[2] ?? null} go={go} />;
  else if (section === 'models') page = <Models model={decodeURIComponent(route.split('/').slice(2).join('/')) || null} />;
  else if (section === 'agents') page = route.split('/')[2] ? <AgentPage key={route.split('/')[2]} id={route.split('/')[2]!} show={route.split('/')[3] ?? ''} go={go} /> : <Agents go={go} />;
  else if (section === 'new') page = <NewRun activeRuns={activeRuns.length} onStarted={(id) => go(`/run/${id}`)} />;
  else if (section === 'run') {
    page = id ? <>{activeRuns.length > 1 ? <Going runs={activeRuns} shown={id} /> : null}<Run key={id} runId={id} tab={route.split('/')[3] ?? ''} /></> : <Runs runs={runs.data} />;
  } else if (section === 'global') page = <GlobalBoardPage id={route.split('/')[2] || null} go={go} />;
  else if (section === 'search') page = <Search />;
  else if (section === 'records') page = <Records show={route.split('/')[2] ?? ''} />;
  else if (section === 'settings') page = <Settings show={route.split('/')[2] ?? ''} updates={updates} activeRuns={activeRuns.length} />;
  else page = <Runs runs={runs.data} />;

  return (
    <div className="shell">
      <header className="top">
        <div className="brand">Togetherness</div>
        <nav>
          {tabs.map(([key, label, href]) => (
            <a key={key} href={`#${href}`} className={current === key ? 'tab on' : 'tab'} aria-current={current === key ? 'page' : undefined}>
              <span className="tab-label">{label}</span>
              {key === 'run' && attention.needs.length ? <span className="chip needs">Needs you</span> : key === 'run' && active ? <span className="dot live" title={activeRuns.length === 1 ? 'A run is active' : `${activeRuns.length} runs are active`} /> : null}
              {key === 'settings' && asking ? <span className="chip needs" title="A device asks for access">Access</span> : key === 'settings' && updateReady ? <span className="chip live" title={`Version ${updateReady} is available`}>Update</span> : null}
            </a>
          ))}
          <a className={section === 'new' ? 'btn primary on' : 'btn primary'} href="#/new" aria-current={section === 'new' ? 'page' : undefined} title={drafting ? 'You have begun one' : undefined}>New run{drafting ? <span className="dot" aria-hidden="true" /> : null}</a>
        </nav>
      </header>
      <main>
        {connected || updates?.phase === 'restarting' ? null : (
          <div className="notice warn" role="status">{server
            ? 'The server does not answer. Check the connection of this device, and that Togetherness is running on the server. This page then reconnects by itself.'
            : 'Togetherness is not running. Start it again the way you did before, such as from the Start menu; this page then reconnects by itself. Everything you saved is still there.'}</div>
        )}
        <AttentionBar attention={attention} open={id} />
        {page}
      </main>
      {updates ? <footer className="foot small"><a href="#/settings/app">Version {updates.current}{updateReady ? `, ${updateReady} available` : ''}</a></footer> : null}
    </div>
  );
}

/** Every run in progress, to move between them. */
function Going({ runs, shown }: { runs: RunList['runs']; shown: string }) {
  return (
    <nav className="going" aria-label="Runs in progress">
      {runs.map((run) => (
        <a key={run.id} href={`#/run/${run.id}`} className={run.id === shown ? 'on' : ''} aria-current={run.id === shown ? 'page' : undefined}>
          <span className="going-title">{runName(run)}: {run.directive}</span>
          <span className="small">{run.status === 'paused' ? 'Paused' : 'Running'} · {run.agents.map((agent) => agent.name).join(', ')}</span>
        </a>
      ))}
    </nav>
  );
}
