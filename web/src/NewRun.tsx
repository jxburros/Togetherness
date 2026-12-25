import { useState, type SyntheticEvent } from 'react';
import { AgentPicker } from './AgentPicker';
import type { AgentView } from './Agents';
import { api, count, money, useAction, useLive } from './api';
import { DEFAULT_KEYS, LimitFields, RUN_LIMIT_KEYS, filled, type DefaultValues } from './Limits';
import type { GlobalBoardSummary } from './GlobalBoard';
import { siteList, STARTER_SITES, WEB_LEVELS, type WebLevel } from './Internet';
import type { LibrariesState } from './Libraries';
import { Place, placeReady, type FoldersState } from './Folders';
import type { ConnectionView } from './Providers';
import { change, changeForm, finishDraft, useDraft } from './draft';
import { SpendingChoice } from './Free';
import { useHost } from './session';
import { SetupTools } from './Setups';
import { ToolChoice, toolsGiven, type ToolsState } from './Tools';
import { DecisionChoices, ProfileGrid, ReservedChoice, StandbyChoice, TakeoverChoices, decisionModels } from './Team';

interface Meta {
  defaults: DefaultValues;
  browser: string | null;
}

const MAIN_LIMITS = ['maxCalls', 'maxMinutes', 'costSoft', 'costHard'] as const;
const OTHER_LIMITS = RUN_LIMIT_KEYS.filter((key) => !(MAIN_LIMITS as readonly string[]).includes(key));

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
  const place = ['new', 'other'].includes(form.place) || !folders.data || folders.data.folders.some((candidate) => candidate.id === form.place) ? form.place : 'new';
  const boards = useLive<GlobalBoardSummary[]>('/global-boards', ['global-boards']);
  const missingSites = STARTER_SITES.filter((site) => !siteList(webSites).includes(site));
  const libraries = useLive<LibrariesState>('/libraries', ['libraries']);
  const outside = useLive<ToolsState>('/tools', ['outside-tools']);
  const given = toolsGiven(tools, outside.data?.tools ?? [], chosenIds(form.agentIds, agents.data ?? []));
  const openBoards = (boards.data ?? []).filter((candidate) => !candidate.archived);
  // A remembered board may have been archived since.
  const chosenBoard = board === 'new' || openBoards.some((candidate) => candidate.id === board) ? board : '';
  const [editDefaults, setEditDefaults] = useState<Record<string, string>>({});
  const action = useAction();
  const defaultsAction = useAction();
  const fold = (name: string) => ({
    open: open.includes(name),
    onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => {
      const now = event.currentTarget.open;
      if (now !== open.includes(name)) change({ open: now ? [...open, name] : open.filter((other) => other !== name) });
    },
  });

  const chosen = chosenIds(form.agentIds, agents.data ?? []);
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
  const asks = [...(decisionsSent.ask ? ['agents can ask it'] : []), ...(['routing', 'circles', 'help', 'opinion'] as const).filter((use) => decisionsSent[use] !== 'off').map((use) => ({ routing: 'who a post matters to', circles: 'going in circles', help: 'who could help', opinion: 'a second opinion' })[use])];
  const others = [
    waiting.length ? `${bench.map((agent) => agent.name).join(', ')} on standby` : 'nobody on standby',
    { wait: 'an agent that cannot go on waits', team: 'work of an agent that cannot go on goes to the team', agent: `work of an agent that cannot go on goes to ${team.concat(bench).find((agent) => agent.id === takeoverSent.to)?.name ?? 'an agent'}` }[takeoverSent.mode],
    decisionModel ? `${decisionModel.ref.model}${asks.length ? `: ${asks.join(', ')}` : ', for nothing yet'}` : team.some((agent) => agent.decider) ? 'a decision model on the team' : 'no decision model',
  ].join(', ');
  const keepers = team.filter((agent) => secrets[agent.id]?.trim());

  const placeholders = defaults ? { ...defaults, maxCalls: defaultCalls, maxMinutes: defaults.minutes } : {};
  // What the folded parts are set to, so that they need not be opened to check.
  const gets = [
    runCode ? meta.data?.browser === null ? 'Can check code' : 'Can check and run code' : 'Cannot run code',
    ...(given.length ? [`your tools: ${given.map((entry) => entry.tool.name).join(', ')}`] : []),
    postsAs === 'alerts' ? 'open posts themselves' : 'given every post',
    { off: 'no internet', ask: 'asks you before reading online', sites: `reads ${count(siteList(webSites).length, 'site')} online and asks for others` }[webLevel],
    sharedSpace ? 'a shared workspace' : 'no shared workspace',
    diary ? 'a diary' : 'no diary',
    privateMessages ? 'private messages' : 'no private messages',
    leaders ? 'may name leaders' : 'no leader',
    chosenBoard ? `global board: ${chosenBoard === 'new' ? 'a new one' : openBoards.find((candidate) => candidate.id === chosenBoard)?.name}` : 'no global board',
    reportCards ? 'report cards at the end' : 'no report cards',
    { hidden: 'not told what they can do', own: 'each told what it can do', all: 'all can look up what everyone can do' }[capabilityView],
    ...(profiles.own.description || profiles.own.skills ? ['shown their own profile'] : []),
    ...(profiles.mates.description || profiles.mates.skills ? ["can look up teammates' profiles"] : []),
  ].join(', ');
  const changed = Object.entries(filled(limits)).filter(([key, value]) => (OTHER_LIMITS as readonly string[]).includes(key) && Number(value) !== (defaults as unknown as Record<string, number> | undefined)?.[key]).length;
  const tuned = `${ordering === 'chosen' ? 'First posts in your order' : 'First posts in random order'}, ${changed ? `${count(changed, 'limit')} changed` : 'other limits at their defaults'}`;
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
      ...(place === 'new' ? { newFolder: true } : place === 'other' ? { folder } : { folderId: place }),
      postingOrder: ordering === 'chosen' ? chosen : 'random',
      capabilityView,
      reportCards,
      diary,
      sharedSpace,
      runCode,
      privateMessages,
      leaders,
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

  return (
    <section className="new-run">
      <SetupTools agents={agents.data ?? []} />
      {activeRuns ? <div className="notice">{activeRuns === 1 ? 'A run is' : `${activeRuns} runs are`} already going, and this one will work alongside. Runs share each provider's spending caps and its "Requests at once", and each needs its own folder.</div> : null}
        <label className="full">Directive
          <textarea rows={5} value={directive} onChange={(event) => changeForm({ directive: event.target.value })} placeholder="What should the team deliver?" />
        </label>

        <h3 id="folder-label">Working folder</h3>
        <Place place={place} onPlace={(next) => changeForm({ place: next })} folder={folder} onFolder={(next) => changeForm({ folder: next })} folders={folders.data} />
        <p className="small muted">Agents can only list, read and write text files inside this folder. Links that lead out of it, <code>.git</code> and <code>.env</code> files are off limits to them.</p>

        {meta.data ? <p className="small muted">{meta.data.browser ? `Agents can also look at web pages in the folder. ${meta.data.browser} shows them, hidden and without internet.` : `Agents cannot see web pages they make, because no Edge or Chrome was found on ${host}.`}</p> : null}

        <h3>Team</h3>
        {agents.data?.length === 0 ? <p className="muted">No agents yet. <a href="#/agents">Create some</a>.</p> : null}
        <AgentPicker agents={agents.data ?? []} connections={connections.data ?? []} chosen={chosen} onChange={(agentIds) => changeForm({ agentIds })} />
        <details className="fold" {...fold('others')}>
          <summary><strong>Standby, takeovers and decision models</strong> <span className="muted">{others}</span></summary>
          <h4>Standby agents</h4>
          <StandbyChoice agents={agents.data ?? []} connections={connections.data ?? []} team={chosen} chosen={waiting} freeOnly={form.spending === 'free_only'} onChange={(standbyIds) => changeForm({ standbyIds })} />
          <h4>When an agent cannot go on</h4>
          <TakeoverChoices takeover={takeover} team={team} standby={bench} onChange={(next) => changeForm({ takeover: next })} />
          <h4>Decision models</h4>
          <DecisionChoices decisions={decisions} connections={connections.data ?? []} team={team} onChange={(next) => changeForm({ decisions: next })} />
        </details>

        <h3>Limits and spending</h3>
        <LimitFields keys={MAIN_LIMITS} values={limits} placeholders={placeholders} onChange={(next) => changeForm({ limits: next })} />
        <SpendingChoice connections={connections.data ?? []} spending={form.spending} fallback={form.fallback} onChange={changeForm} />
        <p className="small muted">Reaching any of these limits pauses the run, so you can raise it and resume, or stop. The cost limits are for this run alone, in the currency of its connections; each connection’s own caps still hold.</p>

        <details className="fold" {...fold('gets')}>
          <summary><strong>What agents get</strong> <span className="muted">{gets}</span></summary>
        <ProfileGrid profiles={profiles} capabilityView={capabilityView} standby={waiting.length > 0} onChange={changeForm} />

        <div className="run-choice">
          <label>How agents get posts
            <select value={postsAs} onChange={(event) => changeForm({ postsAs: event.target.value === 'full' ? 'full' : 'alerts' })}>
              <option value="alerts">Alerts, and they open posts themselves</option>
              <option value="full">In full</option>
            </select>
          </label>
          <span className="muted small">{postsAs === 'alerts'
            ? 'Their first briefing has the whole board. After that they get what is addressed to them and one line about every other post, and choose what to open and what to be given from then on. They can also show that they are responding or on it. Your posts always arrive in full.'
            : 'Posts are handed to every agent as they come, as in 0.17.0 and before.'} Try a team both ways to compare.</span>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={runCode} onChange={(event) => changeForm({ runCode: event.target.checked })} /> Let agents check and run code</label>
          <span className="muted small">{meta.data?.browser === null
            ? `Only checking works here: running needs Edge or Chrome, and neither was found on ${host}.`
            : <>Programs run in a hidden browser on a copy of the folder, without internet. They cannot change your files. {libraries.data ? (libraries.data.python.have ? 'JavaScript and Python are ready' : 'JavaScript is ready; Python is not fetched yet') : ''}{libraries.data ? <>, with {libraries.data.items.filter((item) => item.have).length} libraries to import. <a href="#/settings">Change that in Settings</a></> : null}.</>}</span>
        </div>

        <ToolChoice state={outside.data} chosen={tools} team={team} onChange={(next) => changeForm({ tools: next })} />

        <div className="run-choice">
          <label>What agents may read on the internet
            <select value={webLevel} onChange={(event) => changeForm({ webLevel: event.target.value as WebLevel })}>
              {WEB_LEVELS.map(([level, title]) => <option key={level} value={level}>{title}</option>)}
            </select>
          </label>
          {webLevel === 'sites' ? (
            <>
              <label>Sites, one per line
                <textarea rows={6} value={webSites} onChange={(event) => changeForm({ webSites: event.target.value })} />
              </label>
              {missingSites.length ? <div><button type="button" className="btn link small flush" onClick={() => changeForm({ webSites: [...siteList(webSites), ...missingSites].join('\n') })}>Restore starter list</button> <span className="muted small">Keeps the sites you added.</span></div> : null}
            </>
          ) : null}
          <span className="muted small">{WEB_LEVELS.find(([level]) => level === webLevel)![2]}{webLevel === 'off' ? '' : ' A page can carry instructions meant to mislead agents, and a site sees every address they ask it for. Take care with a folder that holds anything private.'}{webLevel === 'sites' ? ' Each name counts exactly as written: example.com does not include www.example.com.' : ''}</span>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={sharedSpace} onChange={(event) => changeForm({ sharedSpace: event.target.checked })} /> Give the team a shared workspace</label>
          <span className="muted small">A place where agents can make their own tools from simple building blocks. They find it among their tools and are not told what it is for. You can watch what they make on the run.</span>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={diary} onChange={(event) => changeForm({ diary: event.target.checked })} /> Give each agent a diary</label>
          <span className="muted small">Agents can write in it if they want to. Teammates cannot read it; you can, on the run and on the agent's own page.</span>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={privateMessages} onChange={(event) => changeForm({ privateMessages: event.target.checked })} /> Let agents message each other privately</label>
          <span className="muted small">Teammates who are not on a message are not told of it. You can read them all on the run, and agents know that. Useful together with secrets.</span>
        </div>

        <div className="run-choice">
          <label className="check"><input type="checkbox" checked={leaders} onChange={(event) => changeForm({ leaders: event.target.checked })} /> Let the team name leaders</label>
          <span className="muted small">By vote, and only if they want one. There can be one leader or several. The team chooses each leader's powers: deciding who can change or read files, use tools{waiting.length ? ', activate standby agents' : ''} or propose the handoff, for everything or for one folder. A leader that was given the right can pass a power on, the same or narrower, and whoever got it ranks below. A vote can also make a single rule, with no leader. The app enforces all of it. Agents find this among their tools and are not told to use it. You can remove a leader on the run, which shows how many calls went to all this.</span>
          {leaders ? <ReservedChoice reserved={reserved} standby={waiting.length > 0} onChange={(next) => changeForm({ reserved: next })} /> : null}
        </div>

        <div className="run-choice">
          <label>Global board
            <select value={chosenBoard} onChange={(event) => changeForm({ board: event.target.value })}>
              <option value="">Off</option>
              {openBoards.map((candidate) => <option key={candidate.id} value={candidate.id}>{candidate.name}, {candidate.posts} post{candidate.posts === 1 ? '' : 's'}</option>)}
              <option value="new">New board…</option>
            </select>
          </label>
          {chosenBoard === 'new' ? <label>Name of the new board<input value={boardName} maxLength={60} onChange={(event) => change({ boardName: event.target.value })} /></label> : null}
          <span className="muted small">{chosenBoard ? 'What this team posts can be read by every later run on this board, and is sent to those agents\' AI providers. Leave it off if this project is confidential.' : 'A board that outlives the run, where agents can read what earlier teams posted and post for later ones.'}</span>
        </div>

        <div className="run-choice">
          <label className="check">
            <input type="checkbox" checked={reportCards} onChange={(event) => changeForm({ reportCards: event.target.checked })} />
            <span><strong>Ask for report cards at the end</strong><br /><span className="muted small">When the run finishes, each agent tells you privately where it got stuck and what it thought of its teammates' work. They are not told beforehand. This is about one more call per agent, outside the call limit but inside your spending caps.</span></span>
          </label>
        </div>
        </details>
        {team.length ? (
          <details className="fold" {...fold('secrets')}>
            <summary><strong>Secrets</strong> <span className="muted">{keepers.length ? `For ${keepers.map((agent) => agent.name).join(', ')}` : 'None'}</span></summary>
            <p className="small muted">An agent with a secret starts with “Your secret is:” and what you enter here. Say in the directive what secrets are for. Leave a field empty and that agent is told nothing about having one. Teammates only learn a secret if its owner shares it. Secrets are not saved: they are gone if you close or reload this page.</p>
            <div className="fields">
              {team.map((agent) => <label key={agent.id}>{agent.name}<textarea rows={2} maxLength={2000} value={secrets[agent.id] ?? ''} placeholder="No secret" onChange={(event) => change({ secrets: { ...secrets, [agent.id]: event.target.value } })} /></label>)}
            </div>
          </details>
        ) : null}
        <details className="fold" {...fold('tuning')}>
          <summary><strong>Fine-tuning</strong> <span className="muted">{tuned}</span></summary>
        {chosen.length > 1 ? (
          <div className="run-choice">
            <label>Order of first posts
              <select value={ordering} onChange={(event) => changeForm({ ordering: event.target.value as 'random' | 'chosen' })}>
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
          <LimitFields keys={OTHER_LIMITS} values={limits} placeholders={placeholders} onChange={(next) => changeForm({ limits: next })} />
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
