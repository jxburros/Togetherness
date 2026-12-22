import { useEffect, useState } from 'react';
import { api, dateTime, useAction, useLive } from './api';
import { Markdown } from './Markdown';

export interface UpdateStatus {
  current: string;
  installed: boolean;
  auto: boolean;
  phase: 'idle' | 'checking' | 'downloading' | 'unpacking' | 'restarting';
  progress: number | null;
  checkedAt: number | null;
  error: string | null;
  failedVersion: string | null;
  releasesPage: string;
  available: { version: string; notes: string; publishedAt: string | null; size: number } | null;
}

/** The update state, for the whole page. Loads the new page once a different version answers. */
export function useUpdates(): UpdateStatus | null {
  const { data } = useLive<UpdateStatus>('/updates', ['updates']);
  const [loaded, setLoaded] = useState<string | null>(null);
  const current = data?.current ?? null;
  useEffect(() => {
    if (!current) return;
    if (loaded === null) setLoaded(current);
    else if (loaded !== current) window.location.reload();
  }, [current, loaded]);
  const restarting = data?.phase === 'restarting';
  useEffect(() => {
    if (!restarting) return undefined;
    // The event stream drops during the restart. Reload when the app answers again, whichever version that is.
    const timer = setInterval(() => {
      api<UpdateStatus>('GET', '/updates').then((next) => { if (next.phase !== 'restarting') window.location.reload(); }).catch(() => undefined);
    }, 1000);
    return () => clearInterval(timer);
  }, [restarting]);
  return data;
}

const PHASES: Record<string, string> = { checking: 'Checking…', unpacking: 'Unpacking…', restarting: 'Restarting. This page reloads by itself.' };

export function Updates({ status, runActive }: { status: UpdateStatus | null; runActive: boolean }) {
  const action = useAction();
  if (!status) return <p className="muted">Loading…</p>;
  const { available } = status;
  const working = status.phase !== 'idle';
  return (
    <section>
      <h2>{available ? `Update to version ${available.version}` : 'Updates'}</h2>
      <p>You have version {status.current}{status.installed ? '' : ', running from source'}.</p>
      {status.failedVersion ? <p className="error">Version {status.failedVersion} did not start, so the app went back to {status.current}. Your data is unchanged.</p> : null}

      {available ? (
        <>
          {status.installed ? (
            <>
              <div className="row wrap">
                <button className="btn primary" disabled={working || action.busy || runActive} onClick={() => action.run(() => api('POST', '/updates/install'))}>Update and restart</button>
                <span className="small muted">{(available.size / 1e6).toFixed(1)} MB. Your connections, agents and runs stay as they are.</span>
              </div>
              {runActive ? <p className="small">A run is in progress. Finish or stop every run first, because updating restarts the app.</p> : null}
            </>
          ) : (
            <div className="notice">
              <span>A copy that runs from source does not replace itself. Update it with git, or <a href={status.releasesPage} target="_blank" rel="noreferrer">download the installer or the zip</a> once: it uses the same connections, agents and runs, and updates from here after that.</span>
            </div>
          )}
          <h3>What is new{available.publishedAt ? <span className="muted small"> released {dateTime(Date.parse(available.publishedAt))}</span> : null}</h3>
          <Markdown body={available.notes || 'No release notes.'} />
        </>
      ) : status.checkedAt ? <p>That is the newest version.</p> : null}

      {status.phase === 'downloading' ? <p role="status">Downloading… {Math.round((status.progress ?? 0) * 100)}%</p> : PHASES[status.phase] ? <p role="status">{PHASES[status.phase]}</p> : null}
      {status.error ? <p className="error">{status.error}</p> : null}
      {action.error ? <p className="error">{action.error}</p> : null}

      <div className="row wrap update-checks">
        <button className="btn" disabled={working || action.busy} onClick={() => action.run(() => api('POST', '/updates/check'))}>Check now</button>
        <label className="check">
          <input type="checkbox" checked={status.auto} onChange={(event) => { const on = event.target.checked; void action.run(() => api('PUT', '/updates', { auto: on })); }} />
          Check once a day
        </label>
        {status.checkedAt ? <span className="small muted">Last checked {dateTime(status.checkedAt)}</span> : null}
      </div>
      <p className="small muted">Checking asks GitHub for this app's latest release and sends nothing about you or your work. A download is compared with the checksum GitHub publishes for it.</p>
    </section>
  );
}
