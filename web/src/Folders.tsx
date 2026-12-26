import { useEffect, useRef, useState } from 'react';
import { api, count, day, useAction, useLive } from './api';
import { runName } from './Runs';
import { WorkspaceSettings } from './Workspaces';

export interface DesignatedFolder {
  id: string;
  name: string;
  note: string;
  path: string;
  exists: boolean;
  /** The workspace it is in, if any. */
  workspaceId: string | null;
  runs: number;
  lastRunAt: number | null;
}

export interface WorkspaceView { id: string; name: string; path: string | null; exists: boolean; main: boolean; machineId: string | null; runs: number }

export interface FoldersState {
  workspaces: WorkspaceView[];
  home: { path: string; exists: boolean } | null;
  folders: DesignatedFolder[];
  /** How many folders made for runs are still there undecided. */
  leftovers: number;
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
  if (place.startsWith('in:')) return !!state?.workspaces.some((space) => space.id === place.slice(3) && space.exists);
  return !!state?.folders.some((candidate) => candidate.id === place && candidate.exists);
}

/** Where a new run works: a new folder, a designated one, or any other. */
export function Place({ place, onPlace, folder, onFolder, folders }: { place: string; onPlace: (place: string) => void; folder: string; onFolder: (path: string) => void; folders: FoldersState | null }) {
  const designated = folders?.folders.find((candidate) => candidate.id === place);
  const space = folders?.workspaces.find((candidate) => `in:${candidate.id}` === place);
  return (
    <>
      <select className="place" aria-labelledby="folder-label" value={place} onChange={(event) => onPlace(event.target.value)}>
        {folders && folders.workspaces.length > 1 ? (
          <optgroup label="A new folder in a workspace">
            {folders.workspaces.map((space) => <option key={space.id} value={space.main ? 'new' : `in:${space.id}`} disabled={!space.exists && !space.main}>New folder in {space.name}{space.exists || space.main ? '' : ' (not found)'}</option>)}
          </optgroup>
        ) : <option value="new">A new folder for this run</option>}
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
      {space ? <p className="small muted">A new folder in <code>{space.path}</code>.</p> : null}
      {designated ? (
        <>
          {designated.exists ? null : <p className="error">This folder is not where it was. You can take it off the list in <a href="#/settings/workspaces">Settings</a>.</p>}
          {designated.note ? <p className="small">{designated.note}</p> : null}
          <p className="small muted"><code>{designated.path}</code> {designated.runs ? `${count(designated.runs, 'run')} so far. Agents find what earlier runs left there.` : 'No run has worked here yet.'}</p>
        </>
      ) : null}
      {place === 'other' ? <PathField labelledBy="folder-label" value={folder} placeholder="Absolute path to the folder the agents will work in" onChange={onFolder} /> : null}
    </>
  );
}

/** Choosing the folder that new folders are made in. */
export function HomeForm({ state, onDone }: { state: FoldersState; onDone?: () => void }) {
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
export function PathField({ labelledBy, value, placeholder, onChange }: { labelledBy: string; value: string; placeholder: string; onChange: (path: string) => void }) {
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
  const { data, error } = useLive<FoldersState>('/folders', ['folders', 'runs']);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const action = useAction();
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  return (
    <section>
      <WorkspaceSettings folders={data} />
      <h2>Designated folders</h2>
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
                    {folder.exists ? <OpenFolder of={`/folders/${folder.id}`} button /> : null}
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
      <Leftovers amount={data.leftovers} />
    </section>
  );
}

/** Opens a folder in the system's file manager. Not there when the computer has none. */
export function OpenFolder({ of, button }: { of: string; button?: boolean }) {
  const able = useLive<{ canOpenFolders: boolean }>('/meta', []).data?.canOpenFolders;
  const action = useAction();
  if (!able) return null;
  return (
    <>
      <button className={button ? 'btn' : 'btn link flush'} disabled={action.busy} onClick={() => action.run(() => api('POST', `${of}/open`))}>Open folder</button>
      {action.error ? <span className="error">{action.error}</span> : null}
    </>
  );
}

interface Leftover {
  id: string;
  number: number;
  title: string | null;
  folder: string;
  endedAt: number | null;
  plan: ClearPlan | null;
  problem: string | null;
}

const size = (bytes: number) => (bytes < 1024 ? count(bytes, 'byte') : bytes < 1024 ** 2 ? `${Math.round(bytes / 1024)} KB` : bytes < 1024 ** 3 ? `${(bytes / 1024 ** 2).toFixed(1)} MB` : `${(bytes / 1024 ** 3).toFixed(1)} GB`);

/** Folders made for runs that are still there, to clear several at once. */
function Leftovers({ amount }: { amount: number }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <h2>Folders of finished runs</h2>
      <p className="muted">{amount ? `${count(amount, 'folder')} made for a run and neither designated nor cleared.` : 'None are waiting to be designated or cleared.'}</p>
      {open && amount ? <LeftoverList /> : null}
      {amount ? <button className="btn" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Close' : 'Look through them'}</button> : null}
    </>
  );
}

function LeftoverList() {
  const { data, error, reload } = useLive<Leftover[]>('/folders/leftovers', ['folders']);
  const [ticked, setTicked] = useState<string[]>([]);
  const [asking, setAsking] = useState(false);
  const [failed, setFailed] = useState<Array<{ name: string; error: string }>>([]);
  const action = useAction();
  if (error && !data) return <p className="error">{error}</p>;
  if (!data) return <p className="muted">Looking…</p>;
  const chosen = data.filter((entry): entry is Leftover & { plan: ClearPlan } => ticked.includes(entry.id) && entry.plan !== null);
  const safe = data.filter((entry) => entry.plan?.lostCount === 0).map((entry) => entry.id);
  const losing = chosen.filter((entry) => entry.plan.lostCount);
  const pick = (ids: string[]) => { setTicked(ids); setAsking(false); };
  const clear = () => action.run(async () => {
    const { results } = await api<{ results: Array<{ id: string; error: string | null }> }>('POST', '/folders/leftovers/clear', { runs: chosen.map((entry) => ({ id: entry.id, token: entry.plan.token })) });
    setFailed(results.flatMap((result) => (result.error ? [{ name: runName(data.find((entry) => entry.id === result.id)!), error: result.error }] : [])));
    pick([]);
    reload();
  });
  return (
    <>
      <ul className="list">
        {data.map((entry) => (
          <li key={entry.id} className="list-row folder-row leftover">
            <div>
              <label className="check"><input type="checkbox" disabled={!entry.plan} checked={ticked.includes(entry.id)} onChange={(event) => pick(event.target.checked ? [...ticked, entry.id] : ticked.filter((id) => id !== entry.id))} /> {runName(entry)}</label>
              <div className="small muted"><code>{entry.folder}</code></div>
              {entry.problem ? <div className="small error">{entry.problem}</div> : null}
              {entry.plan?.lostCount ? <div className="small">{count(entry.plan.lostCount, 'file')} the run has no record of</div> : null}
            </div>
            <span className="small muted">{entry.plan ? size(entry.plan.bytes) : ''}{entry.endedAt ? `, ended ${day(entry.endedAt)}` : ''}</span>
            <div className="row wrap"><OpenFolder of={`/runs/${entry.id}`} button /><a className="btn" href={`#/run/${entry.id}`}>See the run</a></div>
          </li>
        ))}
      </ul>
      {failed.map((entry) => <p key={entry.name} className="error">{entry.name}: {entry.error}</p>)}
      {action.error ? <p className="error">{action.error}</p> : null}
      {asking && chosen.length ? (
        <div className="card form">
          <p><strong>Delete {count(chosen.length, 'folder')}?</strong> The runs and their exports stay.</p>
          {losing.length ? (
            <>
              <p className="error">These files would be lost for good:</p>
              <ul className="plain lost">
                {losing.flatMap((entry) => [
                  ...entry.plan.lost.map((file) => <li key={`${entry.id}:${file.path}`}><code>{file.path}</code> <span className="small muted">{runName(entry)}, {WHY_LOST[file.why]}</span></li>),
                  ...(entry.plan.lostCount > entry.plan.lost.length ? [<li key={entry.id}>and {entry.plan.lostCount - entry.plan.lost.length} more in {runName(entry)}</li>] : []),
                ])}
              </ul>
            </>
          ) : null}
          <div className="row wrap">
            <button className="btn danger" disabled={action.busy} onClick={clear}>{losing.length ? 'Delete the folders and these files' : 'Delete'}</button>
            <button className="btn" onClick={() => setAsking(false)}>Keep them</button>
          </div>
        </div>
      ) : (
        <div className="row wrap">
          {safe.length ? <button className="btn" onClick={() => pick(safe)}>Select all with nothing to lose</button> : null}
          <button className="btn" disabled={!chosen.length} onClick={() => { setFailed([]); setAsking(true); }}>{chosen.length ? `Clear ${count(chosen.length, 'folder')}…` : 'Clear…'}</button>
        </div>
      )}
    </>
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

const WHY_LOST = { changed: 'changed after the run', made: 'made by a program, so there is no copy', added: 'not made by the team' };

interface ClearPlan {
  bytes: number;
  lost: Array<{ path: string; bytes: number; why: keyof typeof WHY_LOST }>;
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
                {plan.lost.map((file) => <li key={file.path}><code>{file.path}</code> <span className="small muted">{WHY_LOST[file.why]}</span></li>)}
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
          <OpenFolder of={`/runs/${runId}`} button />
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
      <div className="row">
        <input value={name} placeholder="New folder name" onChange={(event) => setName(event.target.value)} />
        <button className="btn" disabled={!name.trim()} onClick={() => action.run(async () => { const made = await api<{ path: string }>('POST', '/fs/mkdir', { path: listing.path, name }); setName(''); await open(made.path); })}>Create folder</button>
      </div>
      <ul className="dirs">
        {listing.parent ? <li><button onClick={() => open(listing.parent!)}>↑ Up one folder</button></li> : null}
        {listing.dirs.map((dir) => <li key={dir}><button onClick={() => open(join(dir))}>{dir}</button></li>)}
        {listing.dirs.length === 0 ? <li className="muted">No folders in here.</li> : null}
      </ul>
    </div>
  );
}
