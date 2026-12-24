import { useEffect, useState } from 'react';
import { AgentPicker } from './AgentPicker';
import type { AgentView } from './Agents';
import { CAPABILITY_VIEWS, type CapabilityView } from './Capabilities';
import { api, count, money, useAction, useLive } from './api';
import { DEFAULT_KEYS, LimitFields, RUN_LIMIT_KEYS, filled, type DefaultValues } from './Limits';
import type { GlobalBoardSummary } from './GlobalBoard';
import { siteList, STARTER_SITES, WEB_LEVELS, type WebLevel } from './Internet';
import type { LibrariesState } from './Libraries';
import { Place, placeReady, type FoldersState } from './Folders';
import type { ConnectionView } from './Providers';
import { useHost } from './session';

interface Meta {
  defaults: DefaultValues;
  browser: string | null;
}

const MAIN_LIMITS = ['maxCalls', 'maxMinutes'] as const;
const OTHER_LIMITS = RUN_LIMIT_KEYS.filter((key) => key !== 'maxCalls' && key !== 'maxMinutes');

const STORAGE_KEY = 'togetherness.newRun';

export function NewRun({ activeRuns, onStarted }: { activeRuns: number; onStarted: (id: string) => void }) {
  const host = useHost();
  const meta = useLive<Meta>('/meta', ['providers']);
  const agents = useLive<AgentView[]>('/agents', ['agents']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers', 'usage']);
  const saved = (() => { try { return JSON.parse(window.localStorage.getItem(STORAGE_KEY) ?? '{}'); } catch { return {}; } })();
  const [directive, setDirective] = useState<string>(saved.directive ?? '');
  const [selected, setSelected] = useState<string[]>(saved.selected ?? []);
  const folders = useLive<FoldersState>('/folders', ['folders', 'runs']);
  /** 'new' for a new folder in the home folder, 'other' for the path in `folder`, or a designated folder's id. */
  const [wantedPlace, setPlace] = useState<string>(typeof saved.place === 'string' ? saved.place : 'new');
  const [folder, setFolder] = useState<string>(saved.folder ?? '');
  // A remembered designated folder may have been taken off the list since.
  const place = ['new', 'other'].includes(wantedPlace) || !folders.data || folders.data.folders.some((candidate) => candidate.id === wantedPlace) ? wantedPlace : 'new';
  const [ordering, setOrdering] = useState<'random' | 'chosen'>(saved.ordering === 'chosen' ? 'chosen' : 'random');
  const [capabilityView, setCapabilityView] = useState<CapabilityView>(CAPABILITY_VIEWS.some(([id]) => id === saved.capabilityView) ? saved.capabilityView : 'hidden');
  const [reportCards, setReportCards] = useState<boolean>(saved.reportCards === true);
  const boards = useLive<GlobalBoardSummary[]>('/global-boards', ['global-boards']);
  const [diary, setDiary] = useState<boolean>(saved.diary === true);
  const [sharedSpace, setSharedSpace] = useState<boolean>(saved.sharedSpace === true);
  const [privateMessages, setPrivateMessages] = useState<boolean>(saved.privateMessages === true);
  const [leaders, setLeaders] = useState<boolean>(saved.leaders === true);
  const [runCode, setRunCode] = useState<boolean>(saved.runCode !== false);
  const [webLevel, setWebLevel] = useState<WebLevel>(WEB_LEVELS.some(([level]) => level === saved.webLevel) ? saved.webLevel : 'off');
  const [webSites, setWebSites] = useState<string>(typeof saved.webSites === 'string' ? saved.webSites : STARTER_SITES.join('\n'));
  const missingSites = STARTER_SITES.filter((site) => !siteList(webSites).includes(site));
  const libraries = useLive<LibrariesState>('/libraries', ['libraries']);
  /** A board's id, '' for none, or 'new'. */
  /** By agent. Not remembered: a secret left over from the last run would be easy to miss. */
  const [secrets, setSecrets] = useState<Record<string, string>>({});
  const [board, setBoard] = useState<string>(typeof saved.board === 'string' ? saved.board : '');
  const [boardName, setBoardName] = useState('');
  const openBoards = (boards.data ?? []).filter((candidate) => !candidate.archived);
  // A remembered board may have been archived since.
  const chosenBoard = board === 'new' || openBoards.some((candidate) => candidate.id === board) ? board : '';
  const [limits, setLimits] = useState<Record<string, string>>({});
  const [editDefaults, setEditDefaults] = useState<Record<string, string>>({});
  const action = useAction();
  const defaultsAction = useAction();

  useEffect(() => {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify({ directive, selected, place: wantedPlace, folder, ordering, capabilityView, reportCards, diary, sharedSpace, runCode, privateMessages, leaders, webLevel, webSites, board: board === 'new' ? '' : board }));
  }, [directive, selected, wantedPlace, folder, ordering, capabilityView, reportCards, diary, sharedSpace, runCode, privateMessages, leaders, webLevel, webSites, board]);

  const known = new Set((agents.data ?? []).map((agent) => agent.id));
  const chosen = selected.filter((id) => known.has(id));
  // The order agents are selected in is also the chosen posting order.
  const move = (index: number, by: number) => {
    const next = [...chosen];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    setSelected(next);
  };
  const defaults = meta.data?.defaults;
  const defaultCalls = defaults?.calls ?? 0;
  const byId = new Map((connections.data ?? []).map((connection) => [connection.id, connection]));
  const usedConnections = [...new Set((agents.data ?? []).filter((agent) => chosen.includes(agent.id)).map((agent) => agent.connectionId))]
    .map((id) => byId.get(id)).filter((connection): connection is ConnectionView => !!connection);

  const team = chosen.map((id) => agents.data!.find((agent) => agent.id === id)!);
  const keepers = team.filter((agent) => secrets[agent.id]?.trim());

  const placeholders = defaults ? { ...defaults, maxCalls: defaultCalls, maxMinutes: defaults.minutes } : {};
  // What the folded parts are set to, so that they need not be opened to check.
  const gets = [
    runCode ? meta.data?.browser === null ? 'Can check code' : 'Can check and run code' : 'Cannot run code',
    { off: 'no internet', ask: 'asks you before reading online', sites: `reads ${count(siteList(webSites).length, 'site')} online and asks for others` }[webLevel],
    sharedSpace ? 'a shared workspace' : 'no shared workspace',
    diary ? 'a diary' : 'no diary',
    privateMessages ? 'private messages' : 'no private messages',
    leaders ? 'may name a leader' : 'no leader',
    chosenBoard ? `global board: ${chosenBoard === 'new' ? 'a new one' : openBoards.find((candidate) => candidate.id === chosenBoard)?.name}` : 'no global board',
    reportCards ? 'report cards at the end' : 'no report cards',
    { hidden: 'not told what they can do', own: 'each told what it can do', all: 'all told what everyone can do' }[capabilityView],
  ].join(', ');
  const changed = Object.keys(filled(limits)).filter((key) => (OTHER_LIMITS as readonly string[]).includes(key)).length;
  const tuned = `${ordering === 'chosen' ? 'First posts in your order' : 'First posts in random order'}, ${changed ? `${count(changed, 'limit')} changed` : 'other limits at their defaults'}`;
  const needs = [...(directive.trim() ? [] : ['a directive']), ...(placeReady(place, folder, folders.data) ? [] : ['a folder']), ...(chosen.length ? [] : ['at least one agent']), ...(webLevel !== 'sites' || siteList(webSites).length ? [] : ['a site agents may read'])];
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
      ...(place === 'new' ? { newFolder: true } : place === 'other' ? { folder } : { folderId: place }),
      postingOrder: ordering === 'chosen' ? chosen : 'random',
      capabilityView,
      reportCards,
      diary,
      sharedSpace,
      runCode,
      privateMessages,
      leaders,
      web: { level: webLevel, sites: siteList(webSites) },
      globalBoardId,
      secrets: Object.fromEntries(keepers.map((agent) => [agent.id, secrets[agent.id]])),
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
        <Place place={place} onPlace={setPlace} folder={folder} onFolder={setFolder} folders={folders.data} />
        <p className="small muted">Agents can only list, read and write text files inside this folder. Links that lead out of it, <code>.git</code> and <code>.env</code> files are off limits to them.</p>

        {meta.data ? <p className="small muted">{meta.data.browser ? `Agents can also look at web pages in the folder. ${meta.data.browser} shows them, hidden and without internet.` : `Agents cannot see web pages they make, because no Edge or Chrome was found on ${host}.`}</p> : null}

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
          <label className="check"><input type="checkbox" checked={runCode} onChange={(event) => setRunCode(event.target.checked)} /> Let agents check and run code</label>
          <span className="muted small">{meta.data?.browser === null
            ? `Only checking works here: running needs Edge or Chrome, and neither was found on ${host}.`
            : <>Programs run in a hidden browser on a copy of the folder, without internet. They cannot change your files. {libraries.data ? (libraries.data.python.have ? 'JavaScript and Python are ready' : 'JavaScript is ready; Python is not fetched yet') : ''}{libraries.data ? <>, with {libraries.data.items.filter((item) => item.have).length} libraries to import. <a href="#/settings">Change that in Settings</a></> : null}.</>}</span>
        </div>

        <div className="run-choice">
          <label>What agents may read on the internet
            <select value={webLevel} onChange={(event) => setWebLevel(event.target.value as WebLevel)}>
              {WEB_LEVELS.map(([level, title]) => <option key={level} value={level}>{title}</option>)}
            </select>
          </label>
          {webLevel === 'sites' ? (
            <>
              <label>Sites, one per line
                <textarea rows={6} value={webSites} onChange={(event) => setWebSites(event.target.value)} />
              </label>
              {missingSites.length ? <div><button type="button" className="btn link small flush" onClick={() => setWebSites([...siteList(webSites), ...missingSites].join('\n'))}>Restore starter list</button> <span className="muted small">Keeps the sites you added.</span></div> : null}
            </>
          ) : null}
          <span className="muted small">{WEB_LEVELS.find(([level]) => level === webLevel)![2]}{webLevel === 'off' ? '' : ' A page can carry instructions meant to mislead agents, and a site sees every address they ask it for. Take care with a folder that holds anything private.'}{webLevel === 'sites' ? ' Each name counts exactly as written: example.com does not include www.example.com.' : ''}</span>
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
          <label className="check"><input type="checkbox" checked={privateMessages} onChange={(event) => setPrivateMessages(event.target.checked)} /> Let agents message each other privately</label>
          <span className="muted small">Teammates who are not on a message are not told of it. You can read them all on the run, and agents know that. Useful together with secrets.</span>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={leaders} onChange={(event) => setLeaders(event.target.checked)} /> Let the team name a leader</label>
          <span className="muted small">By vote, and only if they want one. The team chooses the leader's powers: deciding who can change or read files, use tools or propose the handoff. The app enforces them. Agents find this among their tools and are not told to use it. You can remove a leader on the run.</span>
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
        {team.length ? (
          <details className="fold">
            <summary><strong>Secrets</strong> <span className="muted">{keepers.length ? `For ${keepers.map((agent) => agent.name).join(', ')}` : 'None'}</span></summary>
            <p className="small muted">An agent with a secret starts with “Your secret is:” and what you enter here. Say in the directive what secrets are for. Leave a field empty and that agent is told nothing about having one. Teammates only learn a secret if its owner shares it.</p>
            <div className="fields">
              {team.map((agent) => <label key={agent.id}>{agent.name}<textarea rows={2} maxLength={2000} value={secrets[agent.id] ?? ''} placeholder="No secret" onChange={(event) => setSecrets({ ...secrets, [agent.id]: event.target.value })} /></label>)}
            </div>
          </details>
        ) : null}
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
