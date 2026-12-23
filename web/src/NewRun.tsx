import { useEffect, useRef, useState } from 'react';
import { capabilitiesOf, type AgentView } from './Agents';
import { CAPABILITY_VIEWS, CapabilityList, type CapabilityView } from './Capabilities';
import { api, money, useAction, useLive } from './api';
import { DEFAULT_KEYS, LimitFields, RUN_LIMIT_KEYS, filled, type DefaultValues } from './Limits';
import { AgentIcon } from './Blocks';
import type { GlobalBoardSummary } from './GlobalBoard';
import type { ConnectionView } from './Providers';

interface Meta {
  defaults: DefaultValues;
  browser: string | null;
}

interface Listing {
  path: string;
  parent: string | null;
  dirs: string[];
  files: number;
  drives: string[];
  home: string;
}

const STORAGE_KEY = 'togetherness.newRun';

export function NewRun({ activeRuns, onStarted }: { activeRuns: number; onStarted: (id: string) => void }) {
  const meta = useLive<Meta>('/meta', ['providers']);
  const agents = useLive<AgentView[]>('/agents', ['agents']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers', 'usage']);
  const saved = (() => { try { return JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'); } catch { return {}; } })();
  const [directive, setDirective] = useState<string>(saved.directive ?? '');
  const [selected, setSelected] = useState<string[]>(saved.selected ?? []);
  const [folder, setFolder] = useState<string>(saved.folder ?? '');
  const [ordering, setOrdering] = useState<'random' | 'chosen'>(saved.ordering === 'chosen' ? 'chosen' : 'random');
  const [capabilityView, setCapabilityView] = useState<CapabilityView>(CAPABILITY_VIEWS.some(([id]) => id === saved.capabilityView) ? saved.capabilityView : 'hidden');
  const [reportCards, setReportCards] = useState<boolean>(saved.reportCards === true);
  const boards = useLive<GlobalBoardSummary[]>('/global-boards', ['global-boards']);
  const [diary, setDiary] = useState<boolean>(saved.diary === true);
  /** A board's id, '' for none, or 'new'. */
  const [board, setBoard] = useState<string>(typeof saved.board === 'string' ? saved.board : '');
  const [boardName, setBoardName] = useState('');
  const openBoards = (boards.data ?? []).filter((candidate) => !candidate.archived);
  // A remembered board may have been archived since.
  const chosenBoard = board === 'new' || openBoards.some((candidate) => candidate.id === board) ? board : '';
  const [browsing, setBrowsing] = useState(false);
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [editDefaults, setEditDefaults] = useState<Record<string, string>>({});
  const action = useAction();
  const defaultsAction = useAction();
  const picking = useAction();
  /** Counts the folder windows opened, so that one replaced by a second press of Browse is ignored. */
  const asked = useRef(0);
  const [asking, setAsking] = useState(false);
  const browse = () => picking.run(async () => {
    const mine = asked.current += 1;
    setAsking(true);
    try {
      const picked = await api<{ path?: string; unavailable?: true }>('POST', '/fs/pick', { start: folder });
      if (mine !== asked.current) return;
      if (picked.path) setFolder(picked.path);
      setBrowsing(!!picked.unavailable);
    } finally {
      if (mine === asked.current) setAsking(false);
    }
  });

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ directive, selected, folder, ordering, capabilityView, reportCards, diary, board: board === 'new' ? '' : board }));
  }, [directive, selected, folder, ordering, capabilityView, reportCards, diary, board]);

  const known = new Set((agents.data ?? []).map((agent) => agent.id));
  const chosen = selected.filter((id) => known.has(id));
  // The order agents are selected in is also the chosen posting order.
  const move = (index: number, by: number) => {
    const next = [...chosen];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    setSelected(next);
  };
  const defaults = meta.data?.defaults;
  const defaultCalls = defaults ? defaults.callsPerAgent * Math.max(1, chosen.length) : 0;
  const byId = new Map((connections.data ?? []).map((connection) => [connection.id, connection]));
  const usedConnections = [...new Set((agents.data ?? []).filter((agent) => chosen.includes(agent.id)).map((agent) => agent.connectionId))]
    .map((id) => byId.get(id)).filter((connection): connection is ConnectionView => !!connection);

  const start = () => action.run(async () => {
    let globalBoardId: string | null = chosenBoard || null;
    if (chosenBoard === 'new') {
      globalBoardId = (await api<{ id: string }>('POST', '/global-boards', { name: boardName })).id;
      // If the run is then refused, trying again uses the board that was just made.
      boards.reload();
      setBoard(globalBoardId);
    }
    const result = await api<{ id: string }>('POST', '/runs', {
      directive,
      agentIds: chosen,
      folder,
      postingOrder: ordering === 'chosen' ? chosen : 'random',
      capabilityView,
      reportCards,
      diary,
      globalBoardId,
      ...filled(limits),
    });
    onStarted(result.id);
  });

  return (
    <section>
      <h1>New Run</h1>
      {activeRuns ? <div className="notice">{activeRuns === 1 ? 'A run is' : `${activeRuns} runs are`} already going, and this one will work alongside. Runs share each provider's spending caps and its "Requests at once", and each needs its own folder.</div> : null}
      <div className="card form">
        <label className="full">Directive <span className="muted">(shared by every agent on the run)</span>
          <textarea rows={7} value={directive} onChange={(event) => setDirective(event.target.value)} placeholder="What should the team deliver?" />
        </label>

        <h3>Agents</h3>
        {agents.data?.length === 0 ? <p className="muted">No agents yet. <a href="#/agents">Create some</a>.</p> : null}
        <div className="checks">
          {agents.data?.map((agent) => {
            const connection = byId.get(agent.connectionId);
            return (
              <label key={agent.id} className="check">
                <input type="checkbox" checked={chosen.includes(agent.id)} onChange={(event) => setSelected(event.target.checked ? [...chosen, agent.id] : chosen.filter((id) => id !== agent.id))} />
                <AgentIcon agent={agent} size={40} />
                <span><strong>{agent.name}</strong> <span className="muted small">{connection?.name ?? 'missing connection'} · {agent.model}<br /><CapabilityList capabilities={capabilitiesOf(agent, connection)} /></span></span>
              </label>
            );
          })}
        </div>

        {chosen.length > 1 ? (
          <div className="run-choice">
            <label>Order of first posts
              <select value={ordering} onChange={(event) => setOrdering(event.target.value as 'random' | 'chosen')}>
                <option value="random">Random</option>
                <option value="chosen">Choose the order</option>
              </select>
              <span className="muted small">Agents post one at a time, each reading the posts before it. Nobody can post again or change files until the round is over.</span>
            </label>
            {ordering === 'chosen' ? (
              <ol>
                {chosen.map((id, index) => {
                  const name = agents.data?.find((agent) => agent.id === id)?.name ?? id;
                  return (
                    <li key={id}>
                      <div className="row">
                        <span className="grow">{name}</span>
                        <button className="btn" aria-label={`Move ${name} earlier`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
                        <button className="btn" aria-label={`Move ${name} later`} disabled={index === chosen.length - 1} onClick={() => move(index, 1)}>↓</button>
                      </div>
                    </li>
                  );
                })}
              </ol>
            ) : null}
          </div>
        ) : null}

        <div className="run-choice">
          <label>Who knows what the agents can do
            <select value={capabilityView} onChange={(event) => setCapabilityView(event.target.value as CapabilityView)}>
              {CAPABILITY_VIEWS.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
            <span className="muted small">{CAPABILITY_VIEWS.find(([id]) => id === capabilityView)![2]}</span>
          </label>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={diary} onChange={(event) => setDiary(event.target.checked)} /> Give each agent a diary</label>
          <span className="muted small">Agents can write in it if they want to. Teammates cannot read it; you can, on the Run page.</span>
        </div>

        <div className="run-choice">
          <label>Global board
            <select value={chosenBoard} onChange={(event) => setBoard(event.target.value)}>
              <option value="">Off</option>
              {openBoards.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}, {candidate.posts} post{candidate.posts === 1 ? '' : 's'}</option>)}
              <option value="new">New board…</option>
            </select>
          </label>
          {chosenBoard === 'new' ? <label>Name of the new board<input value={boardName} maxLength={60} onChange={(event) => setBoardName(event.target.value)} /></label> : null}
          <span className="muted small">{chosenBoard ? 'What this team posts can be read by every later run on this board, and is sent to those agents\' AI providers. Leave it off if this project is confidential.' : 'A board that outlives the run, where agents can read what earlier teams posted and post for later ones.'}</span>
        </div>

        <div className="run-choice">
          <label className="check">
            <input type="checkbox" checked={reportCards} onChange={(event) => setReportCards(event.target.checked)} />
            <span><strong>Ask for report cards at the end</strong><br /><span className="muted small">When the run finishes, each agent tells you privately where it got stuck and what it thought of its teammates' work. They are not told beforehand. This is about one more call per agent, outside the call limit but inside your spending caps.</span></span>
          </label>
        </div>

        <h3>Working folder</h3>
        <div className="row">
          <input className="grow" value={folder} placeholder="Absolute path to the folder the agents will work in" onChange={(event) => setFolder(event.target.value)} />
          <button className="btn" onClick={browse}>Browse…</button>
        </div>
        {asking ? <p className="small" role="status">Choose a folder in the window that opened. If you do not see it, look behind this one or press Browse again.</p> : null}
        {picking.error ? <p className="error">{picking.error}</p> : null}
        {browsing ? <FolderBrowser start={folder} onPick={(path) => { setFolder(path); setBrowsing(false); }} onClose={() => setBrowsing(false)} /> : null}
        <p className="small muted">Agents can only list, read and write text files inside this folder. Links that lead out of it, <code>.git</code> and <code>.env</code> files are off limits to them.</p>

        {meta.data ? <p className="small muted">{meta.data.browser ? `Agents can also look at web pages in the folder. ${meta.data.browser} shows them, hidden and without internet.` : 'Agents cannot see web pages they make, because no Edge or Chrome was found on this computer.'}</p> : null}

        <h3>Limits</h3>
        <p className="small muted">
          Leave a field empty to use the default shown in it. Every limit can also be changed while the run is going. Reaching the call or time limit pauses the run so you can raise it and resume, or stop.
        </p>
        <LimitFields
          keys={RUN_LIMIT_KEYS}
          values={limits}
          placeholders={defaults ? { ...defaults, maxCalls: defaultCalls, maxMinutes: defaults.minutes } : {}}
          onChange={setLimits}
        />
        <details>
          <summary className="muted small">Change the defaults for new runs</summary>
          <LimitFields keys={DEFAULT_KEYS} values={editDefaults} placeholders={defaults ? { ...defaults } : {}} onChange={setEditDefaults} />
          {defaultsAction.error ? <p className="error">{defaultsAction.error}</p> : null}
          <button
            className="btn"
            disabled={defaultsAction.busy || Object.keys(filled(editDefaults)).length === 0}
            onClick={() => defaultsAction.run(async () => { await api('PUT', '/settings', { runDefaults: filled(editDefaults) }); setEditDefaults({}); })}
          >Save defaults</button>
        </details>

        <h3>This run will use</h3>
        {chosen.length === 0 ? <p className="muted small">Select agents to see the folder and providers.</p> : (
          <table className="table small">
            <tbody>
              <tr><th>Folder</th><td><code>{folder || 'not chosen'}</code></td></tr>
              {usedConnections.map((connection) => (
                <tr key={connection.id}>
                  <th>{connection.name}</th>
                  <td>
                    {connection.kind} · {money(connection.cap.tally, connection.currency)} of {money(connection.capNoMore, connection.currency)} / {money(connection.capStop, connection.currency)} caps
                    {connection.cap.noMore ? <span className="chip nomore"> at cap: will not accept calls</span> : null}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {action.error ? <p className="error">{action.error}</p> : null}
        <button className="btn primary big" disabled={action.busy || chosen.length === 0 || !directive.trim() || !folder.trim()} onClick={start}>Start</button>
      </div>
    </section>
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
