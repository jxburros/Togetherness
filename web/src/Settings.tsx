import { useState } from 'react';
import { api, useAction, useConnected, useLive } from './api';
import { DeviceSettings } from './Devices';
import { FolderSettings } from './Folders';
import { LibrarySettings } from './Libraries';
import { MoveSettings } from './Move';
import { useHost, useSession } from './session';
import { ToolSettings } from './Tools';
import { Updates, type UpdateStatus } from './Updates';

interface AppInfo {
  dataDir: string;
  platform: string;
  background: boolean;
  canQuit: boolean;
  browser: string | null;
}

type Section = 'workspaces' | 'devices' | 'tools' | 'libraries' | 'move' | 'app';

/** Settings for the app as a whole, a section at a time. A provider's, an agent's and a run's own settings are on their pages. */
export function Settings({ show, updates, activeRuns }: { show: string; updates: UpdateStatus | null; activeRuns: number }) {
  const info = useLive<AppInfo>('/meta', []).data;
  const { server } = useSession();
  const sections: Array<[Section, string]> = [['workspaces', 'Workspaces and folders'], ...(server ? [['devices', 'Your devices'] as [Section, string]] : []), ['tools', 'Your tools'], ['libraries', 'Libraries'], ['move', 'Move to another computer'], ['app', 'App and updates']];
  // What is on the way in is worth seeing first.
  const at = sections.find(([key]) => key === show)?.[0] ?? (updates?.available ? 'app' : sections[0]![0]);
  return (
    <section className="fit">
      <h1>Settings</h1>
      <div className="panes side">
        <nav className="pane side-nav" aria-label="Settings">{sections.map(([key, title]) => <a key={key} href={`#/settings/${key}`} className={at === key ? 'on' : ''} aria-current={at === key ? 'page' : undefined}>{title}</a>)}</nav>
        <div className="pane">
          {at === 'devices' ? <DeviceSettings /> : at === 'workspaces' ? <FolderSettings /> : at === 'tools' ? <ToolSettings /> : at === 'libraries' ? <LibrarySettings canRun={info ? info.browser !== null : true} /> : at === 'move' ? <MoveSettings activeRuns={activeRuns} />
            : <>{info ? <Running info={info} activeRuns={activeRuns} /> : null}<Updates status={updates} runActive={activeRuns > 0} /></>}
        </div>
      </div>
    </section>
  );
}

function Running({ info, activeRuns }: { info: AppInfo; activeRuns: number }) {
  const action = useAction();
  const connected = useConnected();
  const host = useHost();
  const { server } = useSession();
  const [asking, setAsking] = useState(false);
  const quit = () => action.run(async () => {
    await api('POST', '/quit', { stopRun: activeRuns > 0 });
    setAsking(false);
  });
  return (
    <section className="your-data">
      <h2>Your data</h2>
      <p>Connections, agents and runs are saved on {host} as you make them, in <code>{info.dataDir}</code>. Closing the browser, quitting and updating do not remove them.</p>
      {server ? <p>Togetherness keeps running on the server when you close this page. If you quit it, it has to be started there again.</p> : info.background ? <p>Togetherness keeps running when you close this page. To come back, {info.platform === 'win32' ? 'open it from the Start menu again' : 'start it again'}.</p> : null}
      {info.canQuit && connected ? (
        asking ? (
          <div className="row wrap">
            <span>{activeRuns === 1 ? 'A run is in progress. Quitting ends it.' : `${activeRuns} runs are in progress. Quitting ends them.`} You can bring a team back later, but work in progress is lost.</span>
            <button className="btn danger" disabled={action.busy} onClick={quit}>{activeRuns === 1 ? 'End the run and quit' : 'End the runs and quit'}</button>
            <button className="btn" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        ) : <button className="btn" disabled={action.busy} onClick={() => { if (activeRuns) setAsking(true); else void quit(); }}>Quit Togetherness</button>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
    </section>
  );
}
