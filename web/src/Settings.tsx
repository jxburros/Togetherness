import { useState } from 'react';
import { api, useAction, useConnected, useLive } from './api';
import { Updates, type UpdateStatus } from './Updates';

interface AppInfo {
  dataDir: string;
  platform: string;
  background: boolean;
  canQuit: boolean;
}

/** Settings for the app as a whole. A provider's, an agent's and a run's own settings are on their pages. */
export function Settings({ updates, runActive }: { updates: UpdateStatus | null; runActive: boolean }) {
  const info = useLive<AppInfo>('/meta', []).data;
  return (
    <>
      <h1>Settings</h1>
      {info ? <Running info={info} updates={updates} runActive={runActive} /> : null}
      <Updates status={updates} runActive={runActive} />
    </>
  );
}

function Running({ info, updates, runActive }: { info: AppInfo; updates: UpdateStatus | null; runActive: boolean }) {
  const action = useAction();
  const connected = useConnected();
  const [asking, setAsking] = useState(false);
  const quit = () => action.run(async () => {
    await api('POST', '/quit', { stopRun: runActive });
    setAsking(false);
  });
  return (
    <section className="your-data">
      <h2>Your data</h2>
      <p>Connections, agents and runs are saved on this computer as you make them, in <code>{info.dataDir}</code>. Closing the browser, quitting and updating do not remove them.</p>
      {info.background ? <p>Togetherness keeps running when you close this page. To come back, {info.platform === 'win32' ? 'open it from the Start menu again' : 'start it again'}.</p> : null}
      {!info.background && updates?.installed && info.platform === 'win32' ? (
        <div className="notice"><span>This copy stops when its black window is closed. To have it run without one, <a href={updates.releasesPage} target="_blank" rel="noreferrer">download the installer</a> and run it once. Your data stays as it is.</span></div>
      ) : null}
      {info.canQuit && connected ? (
        asking ? (
          <div className="row wrap">
            <span>A run is in progress. Quitting ends it, and it cannot be continued.</span>
            <button className="btn danger" disabled={action.busy} onClick={quit}>End the run and quit</button>
            <button className="btn" onClick={() => setAsking(false)}>Cancel</button>
          </div>
        ) : <button className="btn" disabled={action.busy} onClick={() => { if (runActive) setAsking(true); else void quit(); }}>Quit Togetherness</button>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
    </section>
  );
}
