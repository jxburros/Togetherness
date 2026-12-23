import { useEffect, useRef, useState } from 'react';
import { AgentPicker } from './AgentPicker';
import type { AgentView } from './Agents';
import { CAPABILITY_VIEWS, type CapabilityView } from './Capabilities';
import { api, count, money, useAction, useLive } from './api';
import { DEFAULT_KEYS, LimitFields, RUN_LIMIT_KEYS, filled, type DefaultValues } from './Limits';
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

const MAIN_LIMITS = ['maxCalls', 'maxMinutes'] as const;
const OTHER_LIMITS = RUN_LIMIT_KEYS.filter((key) => key !== 'maxCalls' && key !== 'maxMinutes');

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
  const [sharedSpace, setSharedSpace] = useState<boolean>(saved.sharedSpace === true);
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
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ directive, selected, folder, ordering, capabilityView, reportCards, diary, sharedSpace, board: board === 'new' ? '' : board }));
  }, [directive, selected, folder, ordering, capabilityView, reportCards, diary, sharedSpace, board]);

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

  const placeholders = defaults ? { ...defaults, maxCalls: defaultCalls, maxMinutes: defaults.minutes } : {};
  // What the folded parts are set to, so that they need not be opened to check.
  const gets = [
    sharedSpace ? 'A shared workspace' : 'No shared workspace',
    diary ? 'a diary' : 'no diary',
    chosenBoard ? `global board: ${chosenBoard === 'new' ? 'a new one' : openBoards.find((candidate) => candidate.id === chosenBoard)?.name}` : 'no global board',
    reportCards ? 'report cards at the end' : 'no report cards',
    { hidden: 'not told what they can do', own: 'each told what it can do', all: 'all told what everyone can do' }[capabilityView],
  ].join(', ');
  const changed = Object.keys(filled(limits)).filter((key) => (OTHER_LIMITS as readonly string[]).includes(key)).length;
  const tuned = `${ordering === 'chosen' ? 'First posts in your order' : 'First posts in random order'}, ${changed ? `${count(changed, 'limit')} changed` : 'other limits at their defaults'}`;
  const needs = [...(directive.trim() ? [] : ['a directive']), ...(folder.trim() ? [] : ['a folder']), ...(chosen.length ? [] : ['at least one agent'])];
  const missing = needs.length ? `Still needs ${needs.length > 1 ? `${needs.slice(0, -1).join(', ')} and ${needs.at(-1)}` : needs[0]}.` : '';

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
      sharedSpace,
      globalBoardId,
      ...filled(limits),
    });
    onStarted(result.id);
  });

  return (
    <section className="new-run">
      <h1>New run</h1>
      {activeRuns ? <div className="notice">{activeRuns === 1 ? 'A run is' : `${activeRuns} runs are`} already going, and this one will work alongside. Runs share each provider's spending caps and its "Requests at once", and each needs its own folder.</div> : null}
        <label className="full">Directive
          <textarea rows={5} value={directive} onChange={(event) => setDirective(event.target.value)} placeholder="What should the team deliver?" />
        </label>

        <h3 id="folder-label">Working folder</h3>
        <div className="row">
          <input className="grow" aria-labelledby="folder-label" value={folder} placeholder="Absolute path to the folder the agents will work in" onChange={(event) => setFolder(event.target.value)} />
          <button className="btn" onClick={browse}>Browse…</button>
        </div>
        {asking ? <p className="small" role="status">Choose a folder in the window that opened. If you do not see it, look behind this one or press Browse again.</p> : null}
        {picking.error ? <p className="error">{picking.error}</p> : null}
        {browsing ? <FolderBrowser start={folder} onPick={(path) => { setFolder(path); setBrowsing(false); }} onClose={() => setBrowsing(false)} /> : null}
        <p className="small muted">Agents can only list, read and write text files inside this folder. Links that lead out of it, <code>.git</code> and <code>.env</code> files are off limits to them.</p>

        {meta.data ? <p className="small muted">{meta.data.browser ? `Agents can also look at web pages in the folder. ${meta.data.browser} shows them, hidden and without internet.` : 'Agents cannot see web pages they make, because no Edge or Chrome was found on this computer.'}</p> : null}

        <h3>Team</h3>
        {agents.data?.length === 0 ? <p className="muted">No agents yet. <a href="#/agents">Create some</a>.</p> : null}
        <AgentPicker agents={agents.data ?? []} connectionName={(agent) => byId.get(agent.connectionId)?.name ?? ''} chosen={chosen} onChange={setSelected} />

        <h3>Limits</h3>
        <LimitFields keys={MAIN_LIMITS} values={limits} placeholders={placeholders} onChange={setLimits} />
        <p className="small muted">Reaching either pauses the run, so you can raise it and resume, or stop.</p>

        <details className="fold">
          <summary><strong>What agents get</strong> <span className="muted">{gets}</span></summary>
        <div className="run-choice">
          <label>Who knows what the agents can do
            <select value={capabilityView} onChange={(event) => setCapabilityView(event.target.value as CapabilityView)}>
              {CAPABILITY_VIEWS.map(([id, title]) => <option key={id} value={id}>{title}</option>)}
            </select>
            <span className="muted small">{CAPABILITY_VIEWS.find(([id]) => id === capabilityView)![2]}</span>
          </label>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={sharedSpace} onChange={(event) => setSharedSpace(event.target.checked)} /> Give the team a shared workspace</label>
          <span className="muted small">A place where agents can make their own tools from simple building blocks. They find it among their tools and are not told what it is for. You can watch what they make on the run.</span>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={diary} onChange={(event) => setDiary(event.target.checked)} /> Give each agent a diary</label>
          <span className="muted small">Agents can write in it if they want to. Teammates cannot read it; you can, on the run and on the agent's own page.</span>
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
        </details>
        <details className="fold">
          <summary><strong>Fine-tuning</strong> <span className="muted">{tuned}</span></summary>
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

          <p className="small muted">Leave a field empty to use the default shown in it. Every limit can also be changed while the run is going.</p>
          <LimitFields keys={OTHER_LIMITS} values={limits} placeholders={placeholders} onChange={setLimits} />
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
        </details>

        <div className="start-bar">
          <div className="grow">
            {chosen.length ? <strong>{count(chosen.length, 'agent')}, up to {limits.maxCalls?.trim() || defaultCalls} calls</strong> : <span className="muted">{missing}</span>}
            {usedConnections.map((connection) => (
              <div key={connection.id} className="small muted">
                {connection.name}: {money(connection.cap.tally, connection.currency)} spent, stops at {money(connection.capStop, connection.currency)}
                {connection.cap.noMore ? <span className="chip nomore"> at cap: will not accept calls</span> : null}
              </div>
            ))}
            {chosen.length && missing ? <div className="small">{missing}</div> : null}
          </div>
          <button className="btn primary big" disabled={action.busy || !!missing} onClick={start}>Start</button>
        </div>
        {action.error ? <p className="error">{action.error}</p> : null}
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
