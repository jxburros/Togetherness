import { AgentPicker } from './AgentPicker';
import { Hint } from './ui';
import type { AgentView } from './Agents';
import type { CapabilityView } from './Capabilities';
import { freeOf } from './Free';
import type { ConnectionView } from './Providers';
import { DEFAULT_CERTAINTY, type DecisionSetup, type ProfileView, type Reserved, type TakeoverChoice, type TakeoverSetup, type UseMode } from './draft';

/**
 * The parts of New run that are about who is on a run and what becomes of
 * their work: standby agents, what agents see of profiles, what only leaders
 * can do, takeovers and decision models. All of it is off until chosen.
 */

/** Models that answer from fixed options, on any connection. */
export function decisionModels(connections: ConnectionView[]) {
  return connections.flatMap((connection) => connection.models.filter((model) => model.enabled && model.decision).map((model) => ({ key: JSON.stringify({ connectionId: connection.id, model: model.model }), text: `${model.model} on ${connection.name}`, ref: { connectionId: connection.id, model: model.model } })));
}

export function StandbyChoice({ agents, connections, team, chosen, freeOnly, onChange }: { agents: AgentView[]; connections: ConnectionView[]; team: string[]; chosen: string[]; /** The run uses only what is free. */ freeOnly: boolean; onChange: (ids: string[]) => void }) {
  // An agent is on the team or stands by. One that does a single thing can only stand by.
  // On a run that only uses what is free, one without free usage could never be activated.
  const hasFree = (agent: AgentView) => freeOf(connections.find((connection) => connection.id === agent.connectionId), agent.model) !== null;
  const offered = agents.filter((agent) => !team.includes(agent.id) && (!freeOnly || hasFree(agent) || chosen.includes(agent.id)));
  if (!offered.length && !chosen.length) return <p className="small muted">Every agent is on the team already, so nobody is left to stand by.</p>;
  return (
    <>
      <div className="helped"><strong>Standby agents</strong><Hint>Standby agents make no calls and get no posts until an agent on the team activates one, with a task. Until then the run goes as if they were not there. The roster cannot be changed once the run has started. You can activate one yourself from the run. Decision models, and those that make pictures or read recordings and documents, can only stand by: they do what they are asked and nothing else.{freeOnly ? ' This run uses only what is free, so only agents with free usage are offered, and one whose free usage is gone cannot be activated until it starts again.' : ''}</Hint></div>
      <AgentPicker agents={offered} connections={connections} chosen={chosen} onChange={onChange} />
    </>
  );
}

const PARTS = [['description', 'Description'], ['skills', 'Skills and languages'], ['capabilities', 'Capabilities']] as const;

/** Who sees which part of profiles. For capabilities, the first two rows are the choice there always was. */
export function ProfileGrid({ profiles, capabilityView, standby, onChange }: { profiles: ProfileView; capabilityView: CapabilityView; standby: boolean; onChange: (next: { profiles?: ProfileView; capabilityView?: CapabilityView }) => void }) {
  const rows: Array<['own' | 'mates' | 'standby', string]> = [['own', 'Their own'], ['mates', "Their teammates'"], ['standby', "Standby agents'"]];
  const checked = (row: 'own' | 'mates' | 'standby', part: (typeof PARTS)[number][0]): boolean => {
    if (part !== 'capabilities') return profiles[row][part];
    return row === 'own' ? capabilityView !== 'hidden' : row === 'mates' ? capabilityView === 'all' : profiles.standby.capabilities;
  };
  const set = (row: 'own' | 'mates' | 'standby', part: (typeof PARTS)[number][0], on: boolean) => {
    if (part !== 'capabilities' || row === 'standby') return onChange({ profiles: { ...profiles, [row]: { ...profiles[row], [part]: on } } });
    // Teammates are only told what an agent can do if it is told itself.
    onChange({ capabilityView: row === 'own' ? (on ? 'own' : 'hidden') : on ? 'all' : 'own' });
  };
  const nothingForStandby = standby && !profiles.standby.description && !profiles.standby.skills && !profiles.standby.capabilities;
  return (
    <div className="run-choice">
      <table className="table dense grid-choice">
        <caption>What agents see of profiles</caption>
        <thead><tr><td />{PARTS.map(([, title]) => <th key={title} scope="col">{title}</th>)}</tr></thead>
        <tbody>{rows.map(([row, title]) => (
          <tr key={row}>
            <th scope="row">{title}</th>
            {PARTS.map(([part, name]) => <td key={part}><input type="checkbox" aria-label={`${title} ${name.toLowerCase()}`} disabled={row === 'standby' && !standby} checked={checked(row, part)} onChange={(event) => set(row, part, event.target.checked)} /></td>)}
          </tr>
        ))}</tbody>
      </table>
      <Hint>
        You write descriptions, skills and languages on each agent's page; nothing fills them in. Only those with a score are shown. An agent is told its own at the start. A teammate's opens with a small tool, which is only there if there is something to see, and a standby agent's is part of the roster. Agents are not told who wrote a profile.
        {capabilityView === 'all' ? " With capabilities on for teammates, agents look them up instead of being told at the start." : ''}
        {nothingForStandby ? ' With everything off for standby agents, the team sees only their names.' : ''}
        {standby ? '' : ' The last row is for runs with standby agents.'}
      </Hint>
    </div>
  );
}

/** What only leadership can do. Each one requires a hierarchy instead of allowing one. */
export function ReservedChoice({ reserved, standby, onChange }: { reserved: Reserved; standby: boolean; onChange: (next: Reserved) => void }) {
  const box = (key: keyof Reserved, text: string) => <label className="check small"><input type="checkbox" checked={reserved[key]} onChange={(event) => onChange({ ...reserved, [key]: event.target.checked })} /> {text}</label>;
  return (
    <div className="reserved">
      <span className="small">Only leadership can:</span>
      {standby ? box('activate', 'activate a standby agent (the power "standby")') : null}
      {box('handoff', 'propose the handoff (the power over the handoff)')}
      {box('rules', 'make rules: no single rule by a vote without a leader')}
      <Hint>Left off, anyone can{standby ? ' activate a standby agent and' : ''} propose a handoff, and a vote can make a single rule. Each one you tick requires a hierarchy instead of allowing one. Nobody can ever be kept from posting, writing privately, voting or reviewing.</Hint>
    </div>
  );
}

const MODES: Array<[TakeoverChoice['mode'], string]> = [['wait', 'It waits, as before'], ['team', 'Goes to the team'], ['agent', 'Goes to a chosen agent']];

function ChoiceFields({ choice, others, label, onChange, inherit }: { choice: TakeoverChoice | null; others: AgentView[]; label: string; onChange: (next: TakeoverChoice | null) => void; inherit?: boolean }) {
  const mode = choice?.mode ?? '';
  const pick = (key: 'to' | 'then', title: string, none: string) => (
    <label>{title}
      <select value={choice?.[key] ?? ''} onChange={(event) => onChange({ ...choice!, [key]: event.target.value || null })}>
        <option value="">{none}</option>
        {others.filter((agent) => (key === 'to' ? true : agent.id !== choice?.to)).map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}
      </select>
    </label>
  );
  return (
    <>
      <label>{label}
        <select value={mode} onChange={(event) => onChange(event.target.value ? { mode: event.target.value as TakeoverChoice['mode'], to: null, then: null } : null)}>
          {inherit ? <option value="">As for everyone</option> : null}
          {MODES.map(([key, title]) => <option key={key} value={key}>{title}</option>)}
        </select>
      </label>
      {choice?.mode === 'agent' ? <>{pick('to', 'To', 'Choose an agent')}{choice.to ? pick('then', 'If that one cannot go on either', 'Then to the team') : null}</> : null}
    </>
  );
}

/** What becomes of the work of an agent that cannot go on. */
export function TakeoverChoices({ takeover, team, standby, onChange }: { takeover: TakeoverSetup; team: AgentView[]; standby: AgentView[]; onChange: (next: TakeoverSetup) => void }) {
  // A decision model cannot take work.
  const everyone = [...team, ...standby].filter((agent) => !agent.kind);
  const different = Object.keys(takeover.agents).filter((id) => team.some((agent) => agent.id === id));
  const passes = takeover.mode !== 'wait' || different.some((id) => takeover.agents[id]!.mode !== 'wait');
  return (
    <div className="run-choice">
      <div className="fields">
        <ChoiceFields label="Work of one that cannot go on" choice={takeover} others={everyone} onChange={(next) => onChange({ ...takeover, ...(next ?? { mode: 'wait', to: null, then: null }) })} />
        {passes ? (
          <label>Minutes away before it is passed on
            <input type="number" min={0} step={1} value={takeover.awayMinutes} onChange={(event) => onChange({ ...takeover, awayMinutes: Number(event.target.value) })} />
            <Hint>Only for a provider that does not answer. Free usage or a cap that is used up, and a conversation that no longer fits, pass it on at once.</Hint>
          </label>
        ) : null}
      </div>
      <span className="muted small">
        {takeover.mode === 'wait' ? 'The board says that it cannot continue and why, and nothing else happens.' : takeover.mode === 'team' ? 'What it was doing is posted on the board as a package, for anyone to pick up.' : 'What it was doing goes to that agent as a package. A standby agent is activated for it, limited as if the agent it takes over from had activated it.'}
        {passes ? ' The agent writes the package itself if a few calls are left; otherwise the app puts it together from the record, without a model. An agent that is only waiting, queued or slow is not away. Votes, badges and a leader\'s powers do not move.' : ''}
      </span>
      {team.length > 1 ? (
        <details>
          <summary className="small">{different.length ? `Different for ${different.map((id) => team.find((agent) => agent.id === id)!.name).join(', ')}` : 'Different for one agent'}</summary>
          {team.filter((agent) => !agent.decider).map((agent) => (
            <div className="fields" key={agent.id}>
              <ChoiceFields inherit label={`${agent.name}'s work`} choice={takeover.agents[agent.id] ?? null} others={everyone.filter((other) => other.id !== agent.id)}
                onChange={(next) => { const { [agent.id]: _old, ...rest } = takeover.agents; onChange({ ...takeover, agents: next ? { ...rest, [agent.id]: next } : rest }); }} />
            </div>
          ))}
        </details>
      ) : null}
    </div>
  );
}

const USES: Array<['routing' | 'circles' | 'help' | 'opinion', string, string]> = [
  ['routing', 'Who a post matters to', 'A post that mentions nobody goes straight to those it concerns. For everyone else it waits as it does now, so nobody misses it.'],
  ['circles', 'Going in circles', 'Notices an agent that repeats itself, and tells whoever you choose.'],
  ['help', 'Who could help', 'When work needs taking over, suggests the teammate or standby agent that fits best, from the profiles.'],
  ['opinion', 'A second opinion on the handoff', 'Scores how well a proposed handoff meets each part of the directive.'],
];
const USE_MODES: Array<[UseMode, string]> = [['off', 'Off'], ['record', 'Record only'], ['act', 'On']];

/** What decision models are used for on this run. */
export function DecisionChoices({ decisions, connections, team, onChange }: { decisions: DecisionSetup; connections: ConnectionView[]; team: AgentView[]; onChange: (next: DecisionSetup) => void }) {
  const models = decisionModels(connections);
  const key = decisions.model ? JSON.stringify(decisions.model) : '';
  const chosen = models.some((one) => one.key === key) ? key : '';
  const voters = team.filter((agent) => agent.decider);
  const led = team.filter((agent) => agent.lead);
  const set = (part: Partial<DecisionSetup>) => onChange({ ...decisions, ...part });
  const sure = (use: string, title: string) => (
    <label key={use}>{title}
      <input type="number" min={0} max={1} step={0.05} value={decisions.certainty[use] ?? DEFAULT_CERTAINTY} onChange={(event) => set({ certainty: { ...decisions.certainty, [use]: Number(event.target.value) } })} />
    </label>
  );
  const inUse = [...(decisions.ask ? [['ask', 'Asked by an agent']] : []), ...(voters.length ? [['vote', 'A voting teammate']] : []), ...USES.filter(([use]) => decisions[use] !== 'off').map(([use, title]) => [use, title]), ...(led.length ? [['lead', 'Leading an agent']] : [])] as Array<[string, string]>;
  return (
    <>
      <div className="helped"><strong>Decision models</strong><Hint>A decision model reads a text and answers a question about it from fixed options, with a probability for each. It writes nothing and gives no reasons, which makes it quick and cheap enough for many small questions. Everything it is asked and answers is on the run's <strong>Decisions</strong> page, where you can mark each as right or wrong. Private messages, diaries, your notes and badges are never sent to one.</Hint></div>
      {models.length ? (
        <div className="run-choice">
          <label>The model this run asks
            <select value={chosen} onChange={(event) => set({ model: event.target.value ? JSON.parse(event.target.value) : null })}>
              <option value="">None</option>
              {models.map((one) => <option key={one.key} value={one.key}>{one.text}</option>)}
            </select>
          </label>
        </div>
      ) : <p className="small">No connection has a decision model yet. Add one under <a href="#/providers">Providers</a>, and tick that it is a decision model.</p>}
      {chosen ? (
        <>
          <div className="run-choice">
            <label className="check"><input type="checkbox" checked={decisions.ask} onChange={(event) => set({ ask: event.target.checked })} /> Give agents a tool to ask it</label>
            <Hint>An agent points at files and posts and puts a question with fixed options. The app puts the files in, so the agent need not have read them. It can only be asked about what the agent may read.</Hint>
          </div>
          {USES.map(([use, title, about]) => (
            <div className="run-choice" key={use}>
              <div className="fields">
                <label>{title}
                  <select value={decisions[use]} onChange={(event) => set({ [use]: event.target.value as UseMode })}>{USE_MODES.map(([mode, word]) => <option key={mode} value={mode}>{word}</option>)}</select>
                </label>
                {use === 'circles' && decisions.circles !== 'off' ? (
                  <label>Who is told
                    <select value={decisions.circlesTell} onChange={(event) => set({ circlesTell: event.target.value as DecisionSetup['circlesTell'] })}><option value="jeffrey">Only you</option><option value="agent">The agent</option><option value="team">The team</option></select>
                  </label>
                ) : null}
                {use === 'opinion' && decisions.opinion !== 'off' ? (
                  <label>Who sees it
                    <select value={decisions.opinionFor} onChange={(event) => set({ opinionFor: event.target.value as DecisionSetup['opinionFor'] })}><option value="jeffrey">Only you</option><option value="reviewers">The reviewers</option></select>
                  </label>
                ) : null}
              </div>
              <Hint>{about}{decisions[use] === 'record' ? ' Record only: the app notes what it would have done, and does nothing.' : ''}</Hint>
            </div>
          ))}
        </>
      ) : null}
      {voters.length ? (
        <div className="run-choice">
          <label>What the answers of {voters.map((agent) => agent.name).join(', ')} count for
            <select value={decisions.voter} onChange={(event) => set({ voter: event.target.value as DecisionSetup['voter'] })}><option value="posts">Answers to posts</option><option value="votes">Votes about leaders and rules</option><option value="both">Both</option></select>
          </label>
          <Hint>{voters.length === 1 ? `${voters[0]!.name} is a decision model on standby` : 'These are decision models on standby'}. Once activated, it acknowledges posts, answers yes or no and picks from choices, with its probability shown. It cannot post, change files, lead or make the handoff, and teammates are told so. Below the certainty set for it, it abstains.</Hint>
        </div>
      ) : null}
      {led.length ? <p className="small muted">{led.map((agent) => agent.name).join(', ')}: a decision model chooses each next step, and the agent's own model writes what the step needs. Compare it with the same model working alone.</p> : null}
      {chosen || voters.length || led.length ? (
        <div className="run-choice">
          <div className="fields">
            <label>Most requests to decision models
              <input type="number" min={0} step={1} value={decisions.maxCalls} onChange={(event) => set({ maxCalls: Number(event.target.value) })} />
              <Hint>A limit of their own, so that hundreds of small questions do not use up the agents' calls. What they cost counts towards the run's cost limits and the connection's caps.</Hint>
            </label>
          </div>
          {inUse.length ? (
            <details>
              <summary className="small">How sure an answer has to be</summary>
              <div className="fields">{inUse.map(([use, title]) => sure(use, title))}</div>
              <p className="small muted">From 0 to 1. Below it the answer counts as unclear, and nothing is done.</p>
            </details>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
