import { useState } from 'react';
import { AgentPicker } from './AgentPicker';
import type { AgentView } from './Agents';
import { api, count, money, useAction, useLive } from './api';
import { DEFAULT_KEYS, LimitFields, RUN_LIMIT_KEYS, filled, type DefaultValues } from './Limits';
import type { GlobalBoardSummary } from './GlobalBoard';
import type { MachineView } from './Workspaces';
import { siteList, STARTER_SITES, WEB_LEVELS, type WebLevel } from './Internet';
import type { LibrariesState } from './Libraries';
import { Place, placeReady, type FoldersState } from './Folders';
import type { ConnectionView } from './Providers';
import { change, changeForm, finishDraft, useDraft } from './draft';
import { SpendingChoice } from './Free';
import { useHost } from './session';
import { SetupTools } from './Setups';
import { ToolChoice, toolsGiven, type ToolsState } from './Tools';
import { Choice, Hint, Tabs, type TabItem } from './ui';
import { DecisionChoices, ProfileGrid, ReservedChoice, StandbyChoice, TakeoverChoices, decisionModels } from './Team';

interface Meta {
  defaults: DefaultValues;
  browser: string | null;
}

const MAIN_LIMITS = ['maxCalls', 'maxMinutes', 'costSoft', 'costHard'] as const;
const OTHER_LIMITS = RUN_LIMIT_KEYS.filter((key) => !(MAIN_LIMITS as readonly string[]).includes(key));

type Part = 'limits' | 'standby' | 'abilities' | 'talk' | 'decisions' | 'tuning';
const PARTS: Part[] = ['limits', 'standby', 'abilities', 'talk', 'decisions', 'tuning'];

/** The selected agents that still exist. */
const chosenIds = (ids: string[], agents: AgentView[]) => ids.filter((id) => agents.some((agent) => agent.id === id));

export function NewRun({ activeRuns, onStarted }: { activeRuns: number; onStarted: (id: string) => void }) {
  const host = useHost();
  const meta = useLive<Meta>('/meta', ['providers']);
  const agents = useLive<AgentView[]>('/agents', ['agents']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers', 'usage']);
  const { draft: { form, boardName, open, secrets, setup } } = useDraft();
  const { directive, folder, ordering, capabilityView, reportCards, diary, sharedSpace, privateMessages, leaders, runCode, postsAs, webLevel, webSites, tools, limits, board } = form;
  const folders = useLive<FoldersState>('/folders', ['folders', 'runs']);
  // A remembered designated folder may have been taken off the list since.
  const place = ['new', 'other'].includes(form.place) || !folders.data || folders.data.workspaces.some((space) => `in:${space.id}` === form.place) || folders.data.folders.some((candidate) => candidate.id === form.place) ? form.place : 'new';
  const boards = useLive<GlobalBoardSummary[]>('/global-boards', ['global-boards']);
  const machines = useLive<MachineView[]>('/machines', ['folders']);
  const missingSites = STARTER_SITES.filter((site) => !siteList(webSites).includes(site));
  const libraries = useLive<LibrariesState>('/libraries', ['libraries']);
  const outside = useLive<ToolsState>('/tools', ['outside-tools']);
  const openBoards = (boards.data ?? []).filter((candidate) => !candidate.archived);
  // A remembered board may have been archived since.
  const chosenBoard = board === 'new' || openBoards.some((candidate) => candidate.id === board) ? board : '';
  const [editDefaults, setEditDefaults] = useState<Record<string, string>>({});
  const action = useAction();
  const defaultsAction = useAction();
  const tab: Part = PARTS.find((part) => part === open[0]) ?? 'limits';

  // One that does a single thing only stands by.
  const limited = new Set((agents.data ?? []).filter((agent) => agent.kind).map((agent) => agent.id));
  const chosen = chosenIds(form.agentIds, agents.data ?? []).filter((id) => !limited.has(id));
  // An agent that was put on the team since is not also standing by.
  const waiting = chosenIds(form.standbyIds, agents.data ?? []).filter((id) => !chosen.includes(id));
  // The order agents are selected in is also the chosen posting order.
  const move = (index: number, by: number) => {
    const next = [...chosen];
    [next[index], next[index + by]] = [next[index + by]!, next[index]!];
    changeForm({ agentIds: next });
  };
  const defaults = meta.data?.defaults;
  const defaultCalls = defaults?.calls ?? 0;
  const byId = new Map((connections.data ?? []).map((connection) => [connection.id, connection]));
  const usedConnections = [...new Set((agents.data ?? []).filter((agent) => chosen.includes(agent.id)).map((agent) => agent.connectionId))]
    .map((id) => byId.get(id)).filter((connection): connection is ConnectionView => !!connection);

  const team = chosen.map((id) => agents.data!.find((agent) => agent.id === id)!);
  const bench = waiting.map((id) => agents.data!.find((agent) => agent.id === id)!);
  const { profiles, reserved, takeover, decisions } = form;
  const decisionModel = decisionModels(connections.data ?? []).find((one) => JSON.stringify(one.ref) === JSON.stringify(decisions.model)) ?? null;
  // What is left of the takeover and the decision model when agents or models they named are gone.
  const onRun = [...chosen, ...waiting];
  const still = (id: string | null) => (id !== null && onRun.includes(id) ? id : null);
  const kept = <T extends { mode: 'wait' | 'team' | 'agent'; to: string | null; then: string | null }>(choice: T): T => (choice.mode !== 'agent' ? choice : still(choice.to) ? { ...choice, then: still(choice.then) } : { ...choice, mode: 'team', to: null, then: null });
  const takeoverSent = { ...kept(takeover), agents: Object.fromEntries(Object.entries(takeover.agents).filter(([id]) => chosen.includes(id)).map(([id, choice]) => [id, kept(choice)])) };
  const decisionsSent = { ...decisions, model: decisionModel?.ref ?? null, ...(decisionModel ? {} : { ask: false, routing: 'off' as const, circles: 'off' as const, help: 'off' as const, opinion: 'off' as const }) };
  // Which workspace the folder is in decides which machine there is. For a folder by its path, the server knows best; here its beginning does.
  const spaces = folders.data?.workspaces ?? [];
  const space = place === 'new' ? spaces.find((one) => one.main) : place.startsWith('in:') ? spaces.find((one) => `in:${one.id}` === place)
    : place === 'other' ? [...spaces].filter((one) => one.path && (folder === one.path || folder.startsWith(`${one.path}/`) || folder.startsWith(`${one.path}\\`))).sort((a, b) => b.path!.length - a.path!.length)[0]
      : spaces.find((one) => one.id === folders.data?.folders.find((candidate) => candidate.id === place)?.workspaceId);
  const machine = machines.data?.find((one) => one.id === space?.machineId) ?? null;
  const eligible = (outside.data?.tools ?? []).filter(t=>!t.catalog || (t.catalog.location==='Host' ? webLevel!=='off' : (form.commands || ['networkx','numpy','pint'].includes(t.catalog.id)) && t.catalog.machineId===machine?.id));
  const given = toolsGiven(tools, eligible, chosenIds(form.agentIds, agents.data ?? []));
  const keepers = team.filter((agent) => secrets[agent.id]?.trim());

  const placeholders = defaults ? { ...defaults, maxCalls: defaultCalls, maxMinutes: defaults.minutes } : {};
  const changedLimits = Object.entries(filled(limits)).filter(([key, value]) => (OTHER_LIMITS as readonly string[]).includes(key) && Number(value) !== (defaults as unknown as Record<string, number> | undefined)?.[key]).length;
  const needs = [...(directive.trim() ? [] : ['a directive']), ...(placeReady(place, folder, folders.data) ? [] : ['a folder']), ...(chosen.length ? [] : ['at least one agent']), ...(webLevel !== 'sites' || siteList(webSites).length ? [] : ['a site agents may read'])];
  const missing = needs.length ? `Still needs ${needs.length > 1 ? `${needs.slice(0, -1).join(', ')} and ${needs.at(-1)}` : needs[0]}.` : '';

  const start = () => action.run(async () => {
    let globalBoardId: string | null = chosenBoard || null;
    if (chosenBoard === 'new') {
      globalBoardId = (await api<{ id: string }>('POST', '/global-boards', { name: boardName })).id;
      // If the run is then refused, trying again uses the board that was just made.
      boards.reload();
      changeForm({ board: globalBoardId });
    }
    const result = await api<{ id: string }>('POST', '/runs', {
      directive,
      agentIds: chosen,
      ...(place === 'new' ? { newFolder: true } : place.startsWith('in:') ? { newFolder: true, workspaceId: place.slice(3) } : place === 'other' ? { folder } : { folderId: place }),
      postingOrder: ordering === 'chosen' ? chosen : 'random',
      capabilityView,
      reportCards,
      diary,
      sharedSpace,
      runCode,
      commands: !!machine && form.commands,
      privateMessages,
      leaders,
      descriptions: form.descriptions,
      postsAs,
      web: { level: webLevel, sites: siteList(webSites) },
      tools: Object.fromEntries(given.map((entry) => [entry.tool.id, entry.who])),
      globalBoardId,
      secrets: Object.fromEntries(keepers.map((agent) => [agent.id, secrets[agent.id]])),
      spending: form.spending,
      fallback: form.fallback && form.spending !== 'free_first' ? JSON.parse(form.fallback) : null,
      standbyIds: waiting,
      profiles,
      reserved: leaders ? { ...reserved, activate: reserved.activate && waiting.length > 0 } : { activate: false, handoff: false, rules: false },
      takeover: takeoverSent,
      decisions: decisionsSent,
      ...filled(limits),
    });
    if (setup) await api('PATCH', `/setups/${setup.id}`, { used: true }).catch(() => undefined);
    finishDraft();
    onStarted(result.id);
  });

  const abilities = (
    <>
      {machine ? (
        <Choice title={`Run commands on ${machine.name}`} on={form.commands} onToggle={(on) => changeForm({ commands: on })} hint={<>Builds, tests and any other command, in each agent's own copy of the folder on that machine. What a command changes in files of the folder is saved here as the agent's change, with the usual checks; new files only if the agent asks for them. Files shows each command and its output. Media and PDFs over 25 MiB requested by exact filename appear there as separate downloads up to 512 MiB each. <a href="#/settings/workspaces">Machines in Settings</a></>}>
          {machine.problem ? <p className="small error">{machine.problem}</p> : <p className="small muted">{Object.keys(machine.info?.tools ?? {}).join(', ') || 'No development tools were found on it.'}</p>}
        </Choice>
      ) : (
        <div className="run-choice"><span className="choice-title">Run commands</span><Hint about="running commands">Builds, tests, Go, Rust and anything else that needs a real computer. They run on a machine set apart for it: a virtual machine, or a PC next to this one.</Hint>
          <p className="small muted">This folder's workspace has no machine. <a href="#/settings/workspaces">Add one in Settings</a>.</p></div>
      )}
      <Choice title="Check and run code" on={runCode} onToggle={(on) => changeForm({ runCode: on })} hint={meta.data?.browser === null
        ? `Only checking works here: running needs Edge or Chrome, and neither was found on ${host}.`
        : <>Programs run in a hidden browser on a copy of the folder, without internet. They cannot change your files. {libraries.data ? <>{libraries.data.python.have ? 'JavaScript and Python are ready' : 'JavaScript is ready; Python is not fetched yet'}, with {libraries.data.items.filter((item) => item.have).length} libraries to import. <a href="#/settings/libraries">Change that in Settings</a>.</> : null}</>} />
      {given.length > 0 && <label>Descriptions of your tools
        <select value={form.descriptions ?? 'auto'} onChange={e=>changeForm({descriptions:e.target.value as typeof form.descriptions})}>
          <option value="auto">Automatic (on demand above about 3,000 tokens per agent)</option>
          <option value="full">Always in full</option><option value="demand">On demand</option>
        </select>
      </label>}
      {eligible.length !== (outside.data?.tools.length ?? 0) && <p className="small muted">Most workspace tools require commands on their paired machine. With commands off, NumPy, NetworkX and Pint offer fixed operations only. Research tools need internet access. Unavailable tools are left out.</p>}
      <ToolChoice state={outside.data ? {...outside.data,tools:eligible} : null} chosen={tools} team={team} onChange={(next) => changeForm({ tools: next })} />
      <div className="run-choice">
        <label>What agents may read on the internet
          <select value={webLevel} onChange={(event) => changeForm({ webLevel: event.target.value as WebLevel })}>{WEB_LEVELS.map(([level, title]) => <option key={level} value={level}>{title}</option>)}</select>
        </label>
        <Hint about="reading on the internet">{WEB_LEVELS.find(([level]) => level === webLevel)![2]}{webLevel === 'off' ? '' : ' A page can carry instructions meant to mislead agents, and a site sees every address they ask it for. Take care with a folder that holds anything private.'}{webLevel === 'sites' ? ' Each name counts exactly as written: example.com does not include www.example.com. Write *.example.com for a site and everything under it.' : ''}</Hint>
        {webLevel === 'sites' ? (
          <>
            <label>Sites, one per line<textarea rows={5} value={webSites} onChange={(event) => changeForm({ webSites: event.target.value })} /></label>
            {missingSites.length ? <div><button type="button" className="btn link small flush" onClick={() => changeForm({ webSites: [...siteList(webSites), ...missingSites].join('\n') })}>Restore starter list</button> <span className="muted small">Keeps the sites you added.</span></div> : null}
          </>
        ) : null}
      </div>
      <Choice title="A shared workspace" on={sharedSpace} onToggle={(on) => changeForm({ sharedSpace: on })} hint="A place where agents can make their own tools from simple building blocks. They find it among their tools and are not told what it is for. You can watch what they make on the run." />
      <ProfileGrid profiles={profiles} capabilityView={capabilityView} standby={waiting.length > 0} onChange={changeForm} />
    </>
  );

  const talk = (
    <>
      <div className="run-choice">
        <label>How agents get posts
          <select value={postsAs} onChange={(event) => changeForm({ postsAs: event.target.value === 'full' ? 'full' : 'alerts' })}><option value="alerts">Alerts, and they open posts themselves</option><option value="full">In full</option></select>
        </label>
        <Hint about="how agents get posts">{postsAs === 'alerts'
          ? 'Their first briefing has the whole board. After that they get what is addressed to them and one line about every other post, and choose what to open and what to be given from then on. They can also show that they are responding or on it. Your posts always arrive in full.'
          : 'Posts are handed to every agent as they come, as in 0.17.0 and before.'} Try a team both ways to compare.</Hint>
      </div>
      <Choice title="Private messages between agents" on={privateMessages} onToggle={(on) => changeForm({ privateMessages: on })} hint="Teammates who are not on a message are not told of it. You can read them all on the run, and agents know that. Useful together with secrets." />
      <Choice title="A diary for each agent" on={diary} onToggle={(on) => changeForm({ diary: on })} hint="Agents can write in it if they want to. Teammates cannot read it; you can, on the run and on the agent's own page." />
      <Choice title="The team may name leaders" on={leaders} onToggle={(on) => changeForm({ leaders: on })} hint={<>By vote, and only if they want one. There can be one leader or several. The team chooses each leader's powers: deciding who can change or read files, use tools{waiting.length ? ', activate standby agents' : ''} or propose the handoff, for everything or for one folder. A leader that was given the right can pass a power on, the same or narrower, and whoever got it ranks below. A vote can also make a single rule, with no leader. The app enforces all of it. Agents find this among their tools and are not told to use it. You can remove a leader on the run, which shows how many calls went to all this.</>}>
        {leaders ? <ReservedChoice reserved={reserved} standby={waiting.length > 0} onChange={(next) => changeForm({ reserved: next })} /> : null}
      </Choice>
      <Choice title="Report cards at the end" on={reportCards} onToggle={(on) => changeForm({ reportCards: on })} hint="When the run finishes, each agent tells you privately where it got stuck and what it thought of its teammates' work. They are not told beforehand. This is about one more call per agent, outside the call limit but inside your spending caps." />
      <div className="run-choice">
        <label>Global board
          <select value={chosenBoard} onChange={(event) => changeForm({ board: event.target.value })}>
            <option value="">Off</option>
            {openBoards.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}, {candidate.posts} post{candidate.posts === 1 ? '' : 's'}</option>)}
            <option value="new">New board…</option>
          </select>
        </label>
        <Hint about="the global board">{chosenBoard ? 'What this team posts can be read by every later run on this board, and is sent to those agents\' AI providers. Leave it off if this project is confidential.' : 'A board that outlives the run, where agents can read what earlier teams posted and post for later ones.'}</Hint>
        {chosenBoard === 'new' ? <label>Name of the new board<input value={boardName} maxLength={60} onChange={(event) => change({ boardName: event.target.value })} /></label> : null}
      </div>
      <div className="run-choice">
        <span className="choice-title">Secrets</span>
        <Hint about="secrets">An agent with a secret starts with “Your secret is:” and what you enter here. Say in the directive what secrets are for. Leave a field empty and that agent is told nothing about having one. Teammates only learn a secret if its owner shares it. Secrets are not saved: they are gone if you close or reload this page.</Hint>
        {team.length ? <div className="fields">{team.map((agent) => <label key={agent.id}>{agent.name}<textarea rows={1} maxLength={2000} value={secrets[agent.id] ?? ''} placeholder="No secret" onChange={(event) => change({ secrets: { ...secrets, [agent.id]: event.target.value } })} /></label>)}</div> : <p className="small muted">Choose the team first.</p>}
      </div>
    </>
  );

  const tuning = (
    <>
      {chosen.length > 1 ? (
        <div className="run-choice">
          <label>Order of first posts
            <select value={ordering} onChange={(event) => changeForm({ ordering: event.target.value as 'random' | 'chosen' })}><option value="random">Random</option><option value="chosen">Choose the order</option></select>
          </label>
          <Hint about="the order of first posts">Agents post one at a time, each reading the posts before it. Nobody can post again or change files until the round is over.</Hint>
          {ordering === 'chosen' ? (
            <ol>
              {chosen.map((id, index) => {
                const name = agents.data?.find((agent) => agent.id === id)?.name ?? id;
                return (
                  <li key={id}><div className="row"><span className="grow">{name}</span>
                    <button className="btn icon-btn" aria-label={`Move ${name} earlier`} disabled={index === 0} onClick={() => move(index, -1)}>↑</button>
                    <button className="btn icon-btn" aria-label={`Move ${name} later`} disabled={index === chosen.length - 1} onClick={() => move(index, 1)}>↓</button>
                  </div></li>
                );
              })}
            </ol>
          ) : null}
        </div>
      ) : null}
      <LimitFields keys={OTHER_LIMITS} values={limits} placeholders={placeholders} onChange={(next) => changeForm({ limits: next })} />
      <p className="small muted">An empty field uses the default shown in it. Every limit can also be changed while the run is going.</p>
      <details>
        <summary className="small">Change the defaults for new runs</summary>
        <LimitFields keys={DEFAULT_KEYS} values={editDefaults} placeholders={defaults ? { ...defaults } : {}} onChange={setEditDefaults} />
        {defaultsAction.error ? <p className="error">{defaultsAction.error}</p> : null}
        <button className="btn" disabled={defaultsAction.busy || Object.keys(filled(editDefaults)).length === 0} onClick={() => defaultsAction.run(async () => { await api('PUT', '/settings', { runDefaults: filled(editDefaults) }); setEditDefaults({}); })}>Save defaults</button>
      </details>
    </>
  );

  const uses = [decisionsSent.ask, decisionsSent.routing !== 'off', decisionsSent.circles !== 'off', decisionsSent.help !== 'off', decisionsSent.opinion !== 'off'].filter(Boolean).length;
  const tabs: Array<TabItem<Part>> = [
    { key: 'limits', title: 'Limits', marked: Object.keys(filled(limits)).some((key) => (MAIN_LIMITS as readonly string[]).includes(key)) || form.spending !== 'as_set' },
    { key: 'standby', title: 'Standby', ...(waiting.length ? { count: waiting.length } : {}), marked: takeoverSent.mode !== 'wait' || Object.keys(takeoverSent.agents).length > 0 },
    { key: 'abilities', title: 'Abilities', marked: !runCode || (!!machine && !form.commands) || given.length > 0 || webLevel !== 'off' || sharedSpace || capabilityView !== 'hidden' || Object.values(profiles).some((group) => Object.values(group).some(Boolean)) },
    { key: 'talk', title: 'Talking', marked: postsAs !== 'alerts' || privateMessages || diary || leaders || reportCards || !!chosenBoard || keepers.length > 0 },
    { key: 'decisions', title: 'Decisions', ...(uses ? { count: uses } : {}) },
    { key: 'tuning', title: 'Fine-tuning', marked: ordering === 'chosen' || changedLimits > 0 },
  ];

  return (
    <section className="new-run fit">
      <div className="page-top">
        <SetupTools agents={agents.data ?? []} />
        {activeRuns ? <div className="notice">{activeRuns === 1 ? 'A run is' : `${activeRuns} runs are`} already going, and this one will work alongside. Runs share each provider's spending caps and its "Requests at once", and each needs its own folder.</div> : null}
      </div>
      <div className="panes halves-wide">
        <div className="pane">
          <label>Directive<textarea rows={4} value={directive} onChange={(event) => changeForm({ directive: event.target.value })} placeholder="What should the team deliver?" /></label>
          <div className="helped">
            <h3 id="folder-label">Working folder</h3>
            <Hint about="the working folder">Agents can only list, read and write text files inside this folder. Links that lead out of it, <code>.git</code> and <code>.env</code> files are off limits to them. {meta.data ? meta.data.browser ? `They can also look at web pages in it. ${meta.data.browser} shows them, hidden and without internet.` : `They cannot see web pages they make, because no Edge or Chrome was found on ${host}.` : ''}</Hint>
          </div>
          <Place place={place} onPlace={(next) => changeForm({ place: next })} folder={folder} onFolder={(next) => changeForm({ folder: next })} folders={folders.data} />
          <h3>Team{chosen.length ? <span className="muted"> {chosen.length}</span> : null}</h3>
          {agents.data?.length === 0 ? <p className="muted">No agents yet. <a href="#/agents">Create some</a>.</p> : null}
          <AgentPicker agents={(agents.data ?? []).filter((agent) => !agent.kind)} connections={connections.data ?? []} chosen={chosen} onChange={(agentIds) => changeForm({ agentIds })} />
        </div>
        <div className="pane-stack">
          <Tabs items={tabs} at={tab} onPick={(key) => change({ open: [key] })} label="Settings of the run" />
          <div className="pane" key={tab}>
            {tab === 'limits' ? (
              <>
                <LimitFields keys={MAIN_LIMITS} values={limits} placeholders={placeholders} onChange={(next) => changeForm({ limits: next })} />
                <SpendingChoice connections={connections.data ?? []} spending={form.spending} fallback={form.fallback} onChange={changeForm} />
                <p className="small muted">Reaching a limit pauses the run, so you can raise it and resume, or stop. The cost limits are for this run alone; each connection's own caps still hold.</p>
                {usedConnections.length ? <ul className="plain">{usedConnections.map((connection) => (
                  <li key={connection.id}><span>{connection.name}{connection.cap.noMore ? <span className="chip nomore"> at its cap: takes no calls</span> : null}</span><span className="small muted">{money(connection.cap.tally, connection.currency)} spent, stops at {money(connection.capStop, connection.currency)}</span></li>
                ))}</ul> : null}
              </>
            ) : tab === 'standby' ? (
              <>
                <StandbyChoice agents={agents.data ?? []} connections={connections.data ?? []} team={chosen} chosen={waiting} freeOnly={form.spending === 'free_only'} onChange={(standbyIds) => changeForm({ standbyIds })} />
                <TakeoverChoices takeover={takeover} team={team} standby={bench} onChange={(next) => changeForm({ takeover: next })} />
              </>
            ) : tab === 'abilities' ? abilities : tab === 'talk' ? talk
              : tab === 'decisions' ? <DecisionChoices decisions={decisions} connections={connections.data ?? []} team={[...team, ...bench]} onChange={(next) => changeForm({ decisions: next })} /> : tuning}
          </div>
        </div>
      </div>
      <div className="start-bar">
        <div className="grow">
          {chosen.length ? <strong>{count(chosen.length, 'agent')}{waiting.length ? ` and ${waiting.length} on standby` : ''}, up to {limits.maxCalls?.trim() || defaultCalls} calls{limits.costHard?.trim() && Number(limits.costHard) ? ` and ${money(Number(limits.costHard))}` : ''}</strong> : null} <span className="muted">{missing}</span>
          {action.error ? <div className="error" role="alert">{action.error}</div> : null}
        </div>
        <button className="btn primary big" disabled={action.busy || !!missing} onClick={start}>Start</button>
      </div>
    </section>
  );
}
