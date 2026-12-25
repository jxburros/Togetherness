import { useEffect, useRef, useState } from 'react';
import { api, useAction, useLive } from './api';
import { useHost } from './session';

interface Plan {
  database: number; libraries: number; keys: number; canSendKeys: boolean; variables: string[]; tools: string[]; missing: string[];
  folders: Array<{ id: string; path: string; name: string | null; runs: number[]; files: number; bytes: number; skipped: number }>;
}
interface Here { runs: number; agents: number; into: string; restarts: boolean; allowed: boolean; /** What was brought in waits for the restart. */ arrived: boolean }
interface Arrival { runs: number; agents: number; folders: number; keys: boolean; needKeys: string[]; notMoved: string[]; local?: Array<{ connection: string; models: string[]; decision: string[] }>; from: string }

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/** Taking everything to another computer, such as a server, and bringing it in there. */
export function MoveSettings({ activeRuns }: { activeRuns: number }) {
  const host = useHost();
  const [open, setOpen] = useState<'out' | 'in' | null>(null);
  return (
    <section className="your-data">
      <h2>Move to another computer</h2>
      <p>Take everything with you, for example to a server: your runs, agents, connections, badges and records, with the folders that runs worked in. One file is made here and brought in there.</p>
      <div className="row wrap">
        <button className="btn" aria-expanded={open === 'out'} onClick={() => setOpen(open === 'out' ? null : 'out')}>Gather everything</button>
        <button className="btn" aria-expanded={open === 'in'} onClick={() => setOpen(open === 'in' ? null : 'in')}>Bring everything in to {host}</button>
      </div>
      {open && activeRuns ? <p className="notice warn">A run is in progress. Stop it or wait until it has ended.</p> : null}
      {open === 'out' ? <Gather busy={activeRuns > 0} /> : open === 'in' ? <BringIn busy={activeRuns > 0} /> : null}
    </section>
  );
}

function Gather({ busy }: { busy: boolean }) {
  const { data, error } = useLive<Plan>('/move', ['folders']);
  const [without, setWithout] = useState<string[]>([]);
  const [keys, setKeys] = useState(true);
  const [libraries, setLibraries] = useState(true);
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Looking through your folders…</p>;
  const withKeys = keys && data.canSendKeys && data.keys > 0;
  const total = data.database + (libraries ? data.libraries : 0) + data.folders.reduce((sum, folder) => sum + (without.includes(folder.id) ? 0 : folder.bytes), 0);
  const skipped = data.folders.reduce((sum, folder) => sum + (without.includes(folder.id) ? 0 : folder.skipped), 0);
  const query = [withKeys ? 'keys=1' : '', libraries && data.libraries ? 'libraries=1' : '', without.length ? `without=${without.join(',')}` : ''].filter(Boolean).join('&');
  return (
    <div className="card form">
      <h3>What goes in the file</h3>
      <div className="move-parts">
        <label className="check"><input type="checkbox" checked disabled /><span><strong>Everything in the app</strong> <span className="small muted">{size(data.database)}</span></span></label>
        {data.keys ? (
          <label className="check"><input type="checkbox" checked={withKeys} disabled={!data.canSendKeys} onChange={(event) => setKeys(event.target.checked)} />
            <span><strong>API keys</strong> <span className="small muted">{data.canSendKeys ? 'Anyone who gets the file can use them, so delete it once you have moved. Without them you enter each key again.' : 'Only in a browser on the computer the app runs on. Otherwise you enter each key again.'}</span></span></label>
        ) : null}
        {data.libraries ? <label className="check"><input type="checkbox" checked={libraries} onChange={(event) => setLibraries(event.target.checked)} /><span><strong>Libraries for agents' code</strong> <span className="small muted">{size(data.libraries)}. They can also be fetched again there.</span></span></label> : null}
        {data.folders.map((folder) => (
          <label className="check" key={folder.id}><input type="checkbox" checked={!without.includes(folder.id)} onChange={(event) => setWithout(event.target.checked ? without.filter((id) => id !== folder.id) : [...without, folder.id])} />
            <span><strong>{folder.name ?? (folder.runs.length === 1 ? `Folder of run ${folder.runs[0]}` : `Folder of ${folder.runs.length} runs`)}</strong> <span className="small muted">{size(folder.bytes)}, {folder.files === 1 ? '1 file' : `${folder.files.toLocaleString('en-US')} files`}. <code>{folder.path}</code></span></span></label>
        ))}
      </div>
      <p className="small muted">Folders come with all their files, also <code>.env</code> and <code>.git</code>.{skipped ? ' Links and node_modules folders are left out.' : ''} Without its folder, a run keeps its page and its records, as if you had cleared it.</p>
      {data.missing.length ? <p className="small">Not there now, so not included: {data.missing.map((folder, index) => <span key={folder}>{index ? ', ' : ''}<code>{folder}</code></span>)}</p> : null}
      {data.variables.length ? <p className="small">These keys are environment variables, so set them on the other computer too: {data.variables.map((name, index) => <span key={name}>{index ? ', ' : ''}<code>{name}</code></span>)}</p> : null}
      {data.tools.length ? <p className="small">Your tools ({data.tools.join(', ')}) are programs on this computer. Install and add them there again.</p> : null}
      <div className="row wrap">
        {busy ? <button className="btn primary" disabled>Download</button> : <a className="btn primary" download href={`/api/move/file${query && `?${query}`}`}>Download</a>}
        <span className="small muted">About {size(total)} before packing.</span>
      </div>
      <h3>Then</h3>
      <ol>
        <li>Install Togetherness on the other computer, at least the version you have here, and open it.</li>
        <li>In its Settings, choose <strong>Bring everything in</strong> and pick the file.</li>
        <li>Work there from then on. The two copies know nothing of each other, so what you still do here is not over there.</li>
      </ol>
    </div>
  );
}

function BringIn({ busy }: { busy: boolean }) {
  const host = useHost();
  const { data, error } = useLive<Here>('/move/here', []);
  const [file, setFile] = useState<File | null>(null);
  const [into, setInto] = useState<string | null>(null);
  const [replace, setReplace] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [done, setDone] = useState<Arrival | null>(null);
  const sending = useRef<XMLHttpRequest | null>(null);
  const action = useAction();
  useEffect(() => () => sending.current?.abort(), []);
  if (done) return <Arrived arrival={done} restarts={data?.restarts ?? false} />;
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  if (!data.allowed) return <p>This can only be done from a device at home, or on the server itself.</p>;
  const holds = data.runs || data.agents;
  const folder = into ?? data.into;
  // fetch() cannot say how much has been sent.
  const send = () => action.run(() => new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    sending.current = request;
    request.open('POST', `/api/move?${new URLSearchParams({ into: folder, ...(replace ? { replace: '1' } : {}) })}`);
    request.setRequestHeader('Content-Type', 'application/gzip');
    request.upload.onprogress = (event) => setProgress(event.total ? event.loaded / event.total : null);
    request.onload = () => {
      let answer: (Arrival & { error?: string }) | null = null;
      try { answer = JSON.parse(request.responseText); } catch { /* said below */ }
      if (request.status === 200 && answer) {
        setDone(answer);
        resolve();
      } else reject(new Error(answer?.error ?? `Request failed (${request.status}).`));
    };
    request.onerror = () => reject(new Error('The connection broke off. Nothing was changed.'));
    request.onabort = () => reject(new Error('Stopped. Nothing was changed.'));
    setProgress(0);
    request.send(file);
  })).then(() => { setProgress(null); sending.current = null; });
  return (
    <form className="card form" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <label className="full">The file from the other computer
        <input type="file" accept=".gz,application/gzip" disabled={action.busy} onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
      </label>
      <label className="full">Folder on {host} for the files that come with it
        <input value={folder} disabled={action.busy} spellCheck={false} onChange={(event) => setInto(event.target.value)} />
        <span className="hint">It becomes the home folder, where new runs get theirs. Nothing in it is replaced.</span>
      </label>
      {holds ? <label className="check"><input type="checkbox" checked={replace} disabled={action.busy} onChange={(event) => setReplace(event.target.checked)} /> Replace what is here now: {data.runs === 1 ? '1 run' : `${data.runs} runs`} and {data.agents === 1 ? '1 agent' : `${data.agents} agents`}. A copy is kept in the app's data folder.</label> : null}
      {action.error ? <p className="error" role="alert">{action.error}</p> : null}
      <div className="row wrap">
        <button className="btn primary" disabled={busy || action.busy || !file || !folder.trim() || (!!holds && !replace)}>Bring everything in</button>
        {action.busy ? <button type="button" className="btn" onClick={() => sending.current?.abort()}>Stop</button> : null}
        {action.busy && progress !== null ? <span role="status">{progress < 1 ? `Sending, ${Math.floor(progress * 100)}%` : 'Unpacking and checking…'}</span> : null}
      </div>
      <p className="small muted">Your password and signed-in devices here stay as they are.</p>
    </form>
  );
}

/** The app is on its way to a restart, after which this page has to load everything anew. */
function Arrived({ arrival, restarts }: { arrival: Arrival; restarts: boolean }) {
  const [back, setBack] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => {
      // The restart can be over before anybody notices that the app was gone, so ask it.
      api<Here>('GET', '/move/here').then((here) => { if (!here.arrived) setBack(true); }, () => undefined);
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className="card form" role="status">
      <h3>{back ? 'Everything is here' : 'Everything has arrived'}</h3>
      <p>{arrival.runs === 1 ? '1 run' : `${arrival.runs} runs`}, {arrival.agents === 1 ? '1 agent' : `${arrival.agents} agents`} and {arrival.folders === 1 ? '1 folder' : `${arrival.folders} folders`}.</p>
      {arrival.needKeys.length ? <p>Enter the API key again under Providers for: <strong>{arrival.needKeys.join(', ')}</strong>.</p> : null}
      {arrival.local?.length ? (
        <div>
          <p>These connections reached a program on the other computer, such as Ollama. The connections came along. The models did not: install them here, or point the connection at the other computer, and test it under Providers. Until then a run or a setup that needs one says so.</p>
          <ul>{arrival.local.map((one) => <li key={one.connection}><strong>{one.connection}</strong>: {one.models.join(', ') || 'no models'}{one.decision.length ? <> (decision model{one.decision.length === 1 ? '' : 's'}: {one.decision.join(', ')})</> : null}</li>)}</ul>
        </div>
      ) : null}
      {arrival.notMoved.length ? <p className="small">Folders that did not come along: {arrival.notMoved.map((folder, index) => <span key={folder}>{index ? ', ' : ''}<code>{folder}</code></span>)}. Their runs keep their pages and records.</p> : null}
      <p className="small">Now delete the file{arrival.keys ? ', which has your API keys in it,' : ''} on both computers.</p>
      {back ? <button className="btn primary" onClick={() => { window.location.hash = '/runs'; window.location.reload(); }}>Open it</button>
        : <p>{restarts ? 'Togetherness is restarting.' : 'Togetherness has stopped. Start it again the way you did before; it then opens with everything that arrived.'}</p>}
    </div>
  );
}
