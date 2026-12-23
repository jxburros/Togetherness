import { useEffect, useRef, useState } from 'react';
import { api, count, day, useAction, useLive } from './api';

export interface DesignatedFolder {
  id: string;
  name: string;
  note: string;
  path: string;
  exists: boolean;
  runs: number;
  lastRunAt: number | null;
}

export interface FoldersState {
  home: { path: string; exists: boolean } | null;
  folders: DesignatedFolder[];
}

interface Listing {
  path: string;
  parent: string | null;
  dirs: string[];
  files: number;
  drives: string[];
  home: string;
}

/** Whether a run could start with this choice of folder. */
export function placeReady(place: string, folder: string, state: FoldersState | null): boolean {
  if (place === 'other') return !!folder.trim();
  if (place === 'new') return !!state?.home?.exists;
  return !!state?.folders.some((candidate) => candidate.id === place && candidate.exists);
}

/** Where a new run works: a new folder, a designated one, or any other. */
export function Place({ place, onPlace, folder, onFolder, folders }: { place: string; onPlace: (place: string) => void; folder: string; onFolder: (path: string) => void; folders: FoldersState | null }) {
  const designated = folders?.folders.find((candidate) => candidate.id === place);
  return (
    <>
      <select className="place" aria-labelledby="folder-label" value={place} onChange={(event) => onPlace(event.target.value)}>
        <option value="new">A new folder for this run</option>
        {folders?.folders.length ? (
          <optgroup label="Designated folders">
            {folders.folders.map((candidate) => <option key={candidate.id} value={candidate.id} disabled={!candidate.exists}>{candidate.name}{candidate.exists ? '' : ' (not found)'}</option>)}
          </optgroup>
        ) : null}
        <option value="other">Another folder…</option>
      </select>
      {place === 'new' && folders ? (
        folders.home?.exists
          ? <p className="small muted">Made in <code>{folders.home.path}</code>. When the run has ended you can keep it, designate it for more runs, or clear it.</p>
          : <HomeForm state={folders} />
      ) : null}
      {designated ? (
        <>
          {designated.exists ? null : <p className="error">This folder is not where it was. You can take it off the list in <a href="#/settings">Settings</a>.</p>}
          {designated.note ? <p className="small">{designated.note}</p> : null}
          <p className="small muted"><code>{designated.path}</code> {designated.runs ? `${count(designated.runs, 'run')} so far. Agents find what earlier runs left there.` : 'No run has worked here yet.'}</p>
        </>
      ) : null}
      {place === 'other' ? <PathField labelledBy="folder-label" value={folder} placeholder="Absolute path to the folder the agents will work in" onChange={onFolder} /> : null}
    </>
  );
}

/** Choosing the folder that new folders are made in. */
function HomeForm({ state, onDone }: { state: FoldersState; onDone?: () => void }) {
  const [path, setPath] = useState(state.home?.path ?? '');
  const action = useAction();
  return (
    <div className="card form home-form">
      <p id="home-label"><strong>{state.home && !state.home.exists ? 'Your home folder is not where it was. Where should new folders go?' : 'Where should new folders go?'}</strong> Choose a folder you already have. Each run can then get its own folder inside it.</p>
      <PathField labelledBy="home-label" value={path} placeholder="Absolute path to your home folder" onChange={setPath} />
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy || !path.trim()} onClick={() => action.run(async () => { await api('PUT', '/folders/home', { path }); onDone?.(); })}>Use as home folder</button>
        {onDone ? <button className="btn" onClick={onDone}>Cancel</button> : null}
      </div>
    </div>
  );
}

/** A folder's path, typed or picked. */
function PathField({ labelledBy, value, placeholder, onChange }: { labelledBy: string; value: string; placeholder: string; onChange: (path: string) => void }) {
  const [browsing, setBrowsing] = useState(false);
  const picking = useAction();
  /** Counts the folder windows opened, so that one replaced by a second press of Browse is ignored. */
  const asked = useRef(0);
  const [asking, setAsking] = useState(false);
  const browse = () => picking.run(async () => {
    const mine = asked.current += 1;
    setAsking(true);
    try {
      const picked = await api<{ path?: string; unavailable?: true }>('POST', '/fs/pick', { start: value });
      if (mine !== asked.current) return;
      if (picked.path) onChange(picked.path);
      setBrowsing(!!picked.unavailable);
    } finally {
      if (mine === asked.current) setAsking(false);
    }
  });
  return (
    <>
      <div className="row">
        <input className="grow" aria-labelledby={labelledBy} value={value} placeholder={placeholder} onChange={(event) => onChange(event.target.value)} />
        <button type="button" className="btn" onClick={browse}>Browse…</button>
      </div>
      {asking ? <p className="small" role="status">Choose a folder in the window that opened. If you do not see it, look behind this one or press Browse again.</p> : null}
      {picking.error ? <p className="error">{picking.error}</p> : null}
      {browsing ? <FolderBrowser start={value} onPick={(path) => { onChange(path); setBrowsing(false); }} onClose={() => setBrowsing(false)} /> : null}
    </>
  );
}

/** The home folder and the list of designated ones, on the Settings page. */
export function FolderSettings() {
  const { data } = useLive<FoldersState>('/folders', ['folders', 'runs']);
  const [moving, setMoving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const action = useAction();
  if (!data) return null;
  return (
    <section className="your-data">
      <h2>Folders</h2>
      {data.home?.exists && !moving
        ? <p>New folders for runs are made in <code>{data.home.path}</code>. <button className="btn link flush" onClick={() => setMoving(true)}>Change</button></p>
        : <HomeForm state={data} onDone={moving ? () => setMoving(false) : undefined} />}
      <h3>Designated folders</h3>
      <p className="muted">For work that spans many runs, such as a project, a kind of task or a lounge. Pick one on New run. Agents are not told that a folder is designated, but they find what earlier runs left in it.</p>
      {data.folders.length ? (
        <ul className="list">
          {data.folders.map((folder) => (
            <li key={folder.id} className="list-row folder-row">
              {editing === folder.id
                ? <FolderWords name={folder.name} note={folder.note} submit="Save" onCancel={() => setEditing(null)} hint="The folder keeps its name on disk."
                    onSubmit={async (words) => { await api('PATCH', `/folders/${folder.id}`, words); setEditing(null); }} />
                : <>
                  <div>
                    <strong>{folder.name}</strong>{folder.exists ? null : <span className="chip stop"> not found</span>}
                    {folder.note ? <div>{folder.note}</div> : null}
                    <div className="small muted"><code>{folder.path}</code></div>
                  </div>
                  <span className="small muted">{folder.lastRunAt ? `${count(folder.runs, 'run')}, last ${day(folder.lastRunAt)}` : 'No runs yet'}</span>
                  <div className="row wrap">
                    <button className="btn" onClick={() => setEditing(folder.id)}>Edit</button>
                    <button className="btn" disabled={action.busy} onClick={() => { if (window.confirm(`Take "${folder.name}" off the list? The folder and its files stay where they are.`)) void action.run(() => api('DELETE', `/folders/${folder.id}`)); }}>Take off the list</button>
                  </div>
                </>}
            </li>
          ))}
        </ul>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      {adding
        ? <FolderWords withPath submit="Add folder" onCancel={() => setAdding(false)} onSubmit={async (words) => { await api('POST', '/folders', words); setAdding(false); }} />
        : <button className="btn" onClick={() => setAdding(true)}>Add a designated folder</button>}
    </section>
  );
}

/** Name and note of a designated folder and, for one being added, where it is. */
export function FolderWords({ name: startName = '', note: startNote = '', withPath, hint, submit, onSubmit, onCancel }: {
  name?: string; note?: string; withPath?: boolean; hint?: string; submit: string;
  onSubmit: (words: { name: string; note: string; path?: string }) => Promise<unknown>; onCancel: () => void;
}) {
  const [name, setName] = useState(startName);
  const [note, setNote] = useState(startNote);
  const [path, setPath] = useState('');
  const action = useAction();
  return (
    <form className="card form folder-words" onSubmit={(event) => { event.preventDefault(); void action.run(() => onSubmit({ name, note, ...(withPath ? { path } : {}) })); }}>
      <div className="fields">
        <label>Name<input autoFocus value={name} maxLength={60} onChange={(event) => setName(event.target.value)} /></label>
        <label className="wide">Note for yourself, if you like<input value={note} maxLength={300} onChange={(event) => setNote(event.target.value)} /></label>
      </div>
      {withPath ? (
        <>
          <p id="existing-label"><strong>An existing folder</strong> <span className="muted">Leave this empty to make a new one in your home folder.</span></p>
          <PathField labelledBy="existing-label" value={path} placeholder="Absolute path" onChange={setPath} />
        </>
      ) : null}
      {hint ? <p className="small muted">{hint}</p> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy || !name.trim()}>{submit}</button>
        <button type="button" className="btn" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

export interface RunPlace {
  /** The name of the designated folder the run worked in. */
  designated: string | null;
  /** The app made this folder for the run. */
  own: boolean;
  clearedAt: number | null;
  canDesignate: boolean;
  canClear: boolean;
}

interface ClearPlan {
  lost: Array<{ path: string; bytes: number; why: 'added' | 'changed' }>;
  lostCount: number;
  kept: number;
  token: string;
}

/** A finished run's folder, and deciding what becomes of it. */
export function RunFolder({ runId, folder, place }: { runId: string; folder: string; place: RunPlace }) {
  const [naming, setNaming] = useState(false);
  const [plan, setPlan] = useState<ClearPlan | null>(null);
  const action = useAction();
  if (place.clearedAt !== null) {
    return <div><h2>Folder</h2><p>Cleared {day(place.clearedAt)}. The run's records and its export are still here. Bringing the team back makes the folder again from them.</p></div>;
  }
  const look = () => action.run(async () => { setNaming(false); setPlan(await api<ClearPlan>('GET', `/runs/${runId}/clear`)); });
  return (
    <div className="run-folder">
      <h2>Folder</h2>
      <p>{place.designated ? <>Designated as <strong>{place.designated}</strong>.</> : place.own ? 'Made for this run. It stays unless you clear it.' : null} <code className="small">{folder}</code></p>
      {naming ? (
        <FolderWords submit="Designate" hint={place.own ? 'The folder is renamed on disk to match.' : 'The folder stays where it is and keeps its name on disk.'} onCancel={() => setNaming(false)}
          onSubmit={async (words) => { await api('POST', `/runs/${runId}/designate`, words); setNaming(false); }} />
      ) : null}
      {plan ? (
        <div className="card form">
          <p><strong>Delete this folder?</strong> {plan.kept ? `${plan.kept === 1 ? 'The one file' : `All ${plan.kept} files`} the team left ${plan.kept === 1 ? 'is' : 'are'} in the run's records and its export.` : 'It holds nothing the team left.'}</p>
          {plan.lostCount ? (
            <>
              <p className="error">{plan.lostCount === 1 ? 'One file would be lost for good:' : `${plan.lostCount} files would be lost for good:`}</p>
              <ul className="plain lost">
                {plan.lost.map((file) => <li key={file.path}><code>{file.path}</code> <span className="small muted">{file.why === 'changed' ? 'changed after the run' : 'not made by the team'}</span></li>)}
                {plan.lostCount > plan.lost.length ? <li>and {plan.lostCount - plan.lost.length} more</li> : null}
              </ul>
            </>
          ) : null}
          <div className="row wrap">
            <button className="btn danger" disabled={action.busy} onClick={() => action.run(async () => {
              try { await api('POST', `/runs/${runId}/clear`, { token: plan.token }); } finally { setPlan(null); }
            })}>{plan.lostCount ? 'Delete the folder and these files' : 'Delete the folder'}</button>
            <button className="btn" onClick={() => setPlan(null)}>Keep it</button>
          </div>
        </div>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      {!naming && !plan ? (
        <div className="row wrap">
          {place.canDesignate ? <button className="btn" onClick={() => { action.clear(); setNaming(true); }}>Designate…</button> : null}
          {place.canClear ? <button className="btn" disabled={action.busy} onClick={look}>Clear…</button> : null}
        </div>
      ) : null}
    </div>
  );
}

/** Stands in for the system's folder window on a computer that cannot show one. */
function FolderBrowser({ start, onPick, onClose }: { start: string; onPick: (path: string) => void; onClose: () => void }) {
  const [listing, setListing] = useState<Listing | null>(null);
  const [name, setName] = useState('');
  const action = useAction();
  const open = (path?: string) => action.run(async () => setListing(await api<Listing>('GET', `/fs${path ? `?path=${encodeURIComponent(path)}` : ''}`)));
  useEffect(() => {
    void (async () => {
      const ok = start.trim() ? await open(start.trim()) : false;
      if (!ok) await open();
    })();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  if (!listing) return <div className="browser">{action.error ? <span className="error">{action.error}</span> : 'Loading…'}</div>;
  const separator = listing.path.includes('\\') ? '\\' : '/';
  const join = (dir: string) => (listing.path.endsWith(separator) ? `${listing.path}${dir}` : `${listing.path}${separator}${dir}`);
  return (
    <div className="browser">
      <div className="row between">
        <code>{listing.path}</code>
        <div className="row">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={() => onPick(listing.path)}>Use this folder</button>
        </div>
      </div>
      {listing.drives.length > 1 ? (
        <label className="row">Drive
          <select value={listing.drives.find((drive) => listing.path.toLowerCase().startsWith(drive.toLowerCase())) ?? ''} onChange={(event) => void open(event.target.value)}>
            {listing.drives.map((drive) => <option key={drive} value={drive}>{drive}</option>)}
          </select>
        </label>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      <ul className="dirs">
        {listing.parent ? <li><button onClick={() => open(listing.parent!)}>↑ Up one folder</button></li> : null}
        {listing.dirs.map((dir) => <li key={dir}><button onClick={() => open(join(dir))}>{dir}</button></li>)}
        {listing.dirs.length === 0 ? <li className="muted">No folders in here.</li> : null}
      </ul>
      <div className="row">
        <input value={name} placeholder="New folder name" onChange={(event) => setName(event.target.value)} />
        <button className="btn" disabled={!name.trim()} onClick={() => action.run(async () => { const made = await api<{ path: string }>('POST', '/fs/mkdir', { path: listing.path, name }); setName(''); await open(made.path); })}>Create folder</button>
      </div>
    </div>
  );
}
