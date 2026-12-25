import { useState } from 'react';
import { LEVELS, type AgentView, type Skill } from './Agents';
import { api, count, dateTime, day, useAction, useLive } from './api';
import { Diff } from './Diff';
import type { ConnectionView } from './Providers';

/**
 * What keeps an agent one steady individual: the lock on what makes it who it
 * is, the marks on its timeline, and its successors. And its profile, which
 * only Jeffrey writes.
 */

export type MarkKind = 'change' | 'correction' | 'profile' | 'moved' | 'sunset' | 'successor' | 'note';
export interface Mark { id: number; at: number; kind: MarkKind; heavy: boolean; what: Array<{ field: string; before: string; after: string }>; reason: string; version: number | null; runId: string | null }

const MARK_WORDS: Record<MarkKind, string> = { change: 'Changed', correction: 'Corrected', profile: 'Profile changed', moved: 'On another model from here to the end of the run', sunset: 'Sunset', successor: 'Successor made', note: 'Your mark' };
const FIELD_WORDS: Record<string, string> = { name: 'Name', model: 'Model', instructions: 'Instructions', capabilities: 'Corrections to its capabilities', lead: 'The decision model that leads it', description: 'Description', skills: 'Skills', successor: 'Successor' };

/** One mark on an agent's timeline. A heavy one is a break across it: from here on it is not quite the agent it was. */
export function MarkLine({ mark, runs }: { mark: Mark; runs?: Map<string, string> }) {
  const action = useAction();
  const long = mark.what.filter((change) => change.before.length + change.after.length > 160 || /\n/.test(change.before + change.after));
  const short = mark.what.filter((change) => !long.includes(change));
  return (
    <div className={`mark ${mark.heavy ? 'heavy' : 'light'}`}>
      <p>
        <strong>{MARK_WORDS[mark.kind] ?? mark.kind}</strong>{mark.version ? <span className="chip">version {mark.version}</span> : null} <span className="small muted">{dateTime(mark.at)}{mark.runId && runs?.get(mark.runId) ? <>, on <a href={`#/run/${mark.runId}`}>{runs.get(mark.runId)}</a></> : null}</span>
        {mark.kind === 'note' ? <button className="btn link small" disabled={action.busy} aria-label="Remove this mark" onClick={() => action.run(() => api('DELETE', `/agent-marks/${mark.id}`))}>Remove</button> : null}
      </p>
      {mark.reason ? <p className={mark.kind === 'note' ? '' : 'small'}>{mark.kind === 'note' ? mark.reason : <>Reason: {mark.reason}</>}</p> : null}
      {short.length ? <ul className="small">{short.map((change) => <li key={change.field}>{FIELD_WORDS[change.field] ?? change.field}: {change.before ? <><del>{change.before}</del> → </> : null}{change.after || <span className="muted">none</span>}</li>)}</ul> : null}
      {long.map((change) => <details key={change.field} className="small"><summary>{FIELD_WORDS[change.field] ?? change.field}, before and after</summary><Diff before={change.before} after={change.after} /></details>)}
      {mark.kind === 'profile' && mark.heavy ? <p className="small muted">It had been shown its own profile on a run, so this change reaches it too.</p> : null}
      {action.error ? <p className="error small">{action.error}</p> : null}
    </div>
  );
}

/** A dated mark by hand, such as "seems different" when a provider may have changed a model behind its name. */
export function AddMark({ agentId }: { agentId: string }) {
  const [text, setText] = useState<string | null>(null);
  const action = useAction();
  if (text === null) return <button className="btn link small flush" onClick={() => setText('')}>Add a mark to the timeline</button>;
  return (
    <div className="mark light">
      <label>A mark for today<input value={text} maxLength={300} placeholder="Such as: seems different since yesterday" onChange={(event) => setText(event.target.value)} /></label>
      <p className="small muted">A provider can change a model behind the same name, which the app can neither prevent nor notice. No agent ever sees a mark.</p>
      <div className="row"><button className="btn" disabled={action.busy || !text.trim()} onClick={() => action.run(async () => { await api('POST', `/agents/${agentId}/marks`, { text }); setText(null); })}>Add</button><button className="btn" onClick={() => setText(null)}>Cancel</button></div>
      {action.error ? <p className="error small">{action.error}</p> : null}
    </div>
  );
}

export interface Unlock { kind: 'correction' | 'change' | ''; reason: string }

/**
 * Shown in the form of a locked agent once something locked is different. It
 * says how many runs the agent has done, asks whether this is a correction or
 * a real change, and shows the text before and after.
 */
export function UnlockPanel({ agent, changes, unlock, onChange, modelChanged, onSuccessor }: { agent: AgentView; changes: Array<{ field: string; before: string; after: string }>; unlock: Unlock; onChange: (next: Unlock) => void; modelChanged: boolean; onSuccessor?: () => void }) {
  return (
    <div className="unlock" role="group" aria-label={`Unlock ${agent.name}`}>
      <h3>Unlock {agent.name}</h3>
      <p>{agent.name} has been on {count(agent.runs, 'run')}. What you change here is marked in its timeline, with the date, your reason, and before and after. Saving locks it again.</p>
      {modelChanged && onSuccessor ? <p className="notice">For another model, a successor keeps {agent.name} as it is and starts a timeline of its own, with the history linked. <button className="btn" onClick={onSuccessor}>Create successor instead</button></p> : null}
      <div className="choice">
        <label className="check"><input type="radio" name="unlock-kind" checked={unlock.kind === 'correction'} onChange={() => onChange({ ...unlock, kind: 'correction' })} /> <span><strong>A correction</strong>, such as a typo. It is the same agent, and the mark says so.</span></label>
        <label className="check"><input type="radio" name="unlock-kind" checked={unlock.kind === 'change'} onChange={() => onChange({ ...unlock, kind: 'change' })} /> <span><strong>A real change.</strong> From here on it may behave differently, and its timeline gets a break.</span></label>
      </div>
      <label>Reason <span className="muted">(optional)</span>
        <textarea rows={2} maxLength={1000} value={unlock.reason} onChange={(event) => onChange({ ...unlock, reason: event.target.value })} />
      </label>
      <h4>Before and after</h4>
      {changes.map((change) => (change.before.length + change.after.length > 160 || /\n/.test(change.before + change.after)
        ? <div key={change.field}><p className="small"><strong>{FIELD_WORDS[change.field] ?? change.field}</strong></p><Diff before={change.before} after={change.after} /></div>
        : <p key={change.field} className="small"><strong>{FIELD_WORDS[change.field] ?? change.field}:</strong> <del>{change.before || 'none'}</del> → {change.after || 'none'}</p>))}
    </div>
  );
}

/** A new agent with another model and everything else the same. */
export function SuccessorForm({ agent, connections, onDone }: { agent: AgentView; connections: ConnectionView[]; onDone: (id?: string) => void }) {
  // A decision model is carried on by a decision model, and an agent that writes by one that writes.
  const options = connections.flatMap((connection) => connection.models.filter((model) => model.enabled && model.decision === agent.decider && !(connection.id === agent.connectionId && model.model === agent.model)).map((model) => ({ key: JSON.stringify({ connectionId: connection.id, model: model.model }), text: `${model.model} on ${connection.name}` })));
  const [model, setModel] = useState(options[0]?.key ?? '');
  const [name, setName] = useState('');
  const action = useAction();
  const create = () => action.run(async () => onDone((await api<{ id: string }>('POST', `/agents/${agent.id}/successor`, { ...JSON.parse(model), name })).id));
  return (
    <div className="card form">
      <h2>Create a successor to {agent.name}</h2>
      <p className="small">A new agent with another model and everything else the same: instructions, block or picture and tags are copied, and its capabilities come from the new model. {agent.name}'s runs, diary, report cards and badges stay {agent.name}'s; the successor's page shows them below a line, marked inherited. Description and skills are copied and marked inherited too, and teammates are not shown them until you confirm them, because they were observed on another model. The successor is told nothing about any of this.</p>
      {options.length ? (
        <div className="fields">
          <label>Its model
            <select value={model} onChange={(event) => setModel(event.target.value)}>{options.map((one) => <option key={one.key} value={one.key}>{one.text}</option>)}</select>
          </label>
          <label>Its name
            <input value={name} maxLength={40} placeholder={`Left empty: ${agent.name} II, or the next number`} onChange={(event) => setName(event.target.value)} />
            <span className="hint">Another name than {agent.name}: both can have posts on the same global board, where only the name tells them apart.</span>
          </label>
        </div>
      ) : <p>There is no other model to carry on with. Add one under <a href="#/providers">Providers</a>.</p>}
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row"><button className="btn primary" disabled={action.busy || !model} onClick={create}>Create successor</button><button className="btn" onClick={() => onDone()}>Cancel</button></div>
    </div>
  );
}

/** Description and skills. Only Jeffrey writes them, and nothing fills them in. */
export function ProfileEditor({ agent, skills: saved, sawOwn }: { agent: AgentView; skills: Skill[]; sawOwn: boolean }) {
  const known = useLive<string[]>('/skills', ['agents']);
  const [description, setDescription] = useState<string | null>(null);
  const [skills, setSkills] = useState<Skill[] | null>(null);
  const action = useAction();
  const text = description ?? agent.description;
  const list = skills ?? saved;
  const changed = description !== null || skills !== null;
  const inherited = agent.descriptionInherited || saved.some((skill) => skill.inherited);
  const set = (index: number, part: Partial<Skill>) => setSkills(list.map((skill, at) => (at === index ? { ...skill, ...part } : skill)));
  const save = () => action.run(async () => {
    await api('PUT', `/agents/${agent.id}/profile`, { description: text, skills: list.filter((skill) => skill.name.trim()).map(({ name, level, remark }) => ({ name, level, remark })) });
    setDescription(null);
    setSkills(null);
  });
  return (
    <div className="profile-editor">
      <p className="muted">What you say about {agent.name}, from your own experiments and observations. It may be subjective. Agents cannot edit it and nothing fills it in: report cards and badges stay separate. Agents see a profile only where New run shows it, and are never told who wrote it. Your notes and badges are kept apart, and are never given to agents.</p>
      {inherited ? (
        <div className="notice">
          <span><strong>Inherited.</strong> {agent.descriptionInherited ? 'The description' : 'Some skills'}{agent.descriptionInherited && saved.some((skill) => skill.inherited) ? ' and skills' : ''} came from the agent this one carries on from, and were observed on another model. Teammates are not shown them until you confirm or change them.</span>
          <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/agents/${agent.id}/profile/confirm`))}>Confirm them for {agent.name}</button>
        </div>
      ) : null}
      {sawOwn ? <p className="small">{agent.name} has been shown its own profile on a run, so a change here reaches it too, and gets a heavy mark in its timeline. Otherwise the mark is a light one.</p> : <p className="small muted">Each change is marked in its timeline, lightly: it reaches the agents around this one, not the agent itself.</p>}
      <label>Description
        <textarea rows={3} maxLength={2000} value={text} placeholder="Such as: Careful editor. Slow to start, but catches what others miss." onChange={(event) => setDescription(event.target.value)} />
      </label>
      <h3>Skills</h3>
      <p className="small muted">Named freely. Four levels, in words, each with an optional remark. A skill without a level is not shown to anyone, so that a gap does not look like a weakness.</p>
      <datalist id="known-skills">{(known.data ?? []).map((name) => <option key={name} value={name} />)}</datalist>
      {list.map((skill, index) => (
        <div className="fields skill-row" key={index}>
          <label>Skill<input value={skill.name} list="known-skills" maxLength={60} onChange={(event) => set(index, { name: event.target.value })} /></label>
          <label>Level
            <select value={skill.level ?? ''} onChange={(event) => set(index, { level: (event.target.value || null) as Skill['level'] })}><option value="">Not said</option>{LEVELS.map(([key, word]) => <option key={key} value={key}>{word}</option>)}</select>
          </label>
          <label className="wide">Remark<input value={skill.remark} maxLength={200} placeholder="Such as: better with a clear goal" onChange={(event) => set(index, { remark: event.target.value })} /></label>
          <button className="btn link small" aria-label={`Remove the skill ${skill.name || index + 1}`} onClick={() => setSkills(list.filter((_one, at) => at !== index))}>Remove</button>
          {skill.inherited ? <span className="chip">Inherited</span> : null}
        </div>
      ))}
      <div className="row wrap">
        <button className="btn" onClick={() => setSkills([...list, { name: '', level: null, remark: '', inherited: false }])}>Add a skill</button>
        {changed ? <><button className="btn primary" disabled={action.busy} onClick={save}>Save profile</button><button className="btn" onClick={() => { setDescription(null); setSkills(null); }}>Cancel</button></> : null}
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}

/** What is known about where an agent comes from and whether it still joins runs. */
export function lineageWords(agent: { sunsetAt: number | null; version: number; locked: boolean; lockedAt: number | null }): string[] {
  return [
    `version ${agent.version}`,
    agent.locked ? `locked since ${day(agent.lockedAt!)}` : 'not locked yet: it has made no call',
    ...(agent.sunsetAt ? [`sunset ${day(agent.sunsetAt)}`] : []),
  ];
}
