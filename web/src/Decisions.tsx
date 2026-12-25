import { useState } from 'react';
import { api, count, day, money, timeOfDay, useAction, useLive } from './api';
import type { ConnectionView } from './Providers';
import { runName } from './Runs';
import { decisionModels } from './Team';
import { DEFAULT_CERTAINTY } from './draft';

/** One question put to a decision model, with what it answered and what came of it. */
export interface Decision {
  id: number; at: number; use: string; agent: string | null; subject: string; question: string; options: string[]; probabilities: Record<string, number> | null;
  answer: string | null; certainty: number | null; threshold: number; model: string; versions: Record<string, unknown>; cost: number; currency: string;
  recordOnly: boolean; followed: string; error: string | null; mark: 'right' | 'wrong' | null; markNote: string | null;
}
export interface DecisionTotals { asked: number; cost: number; marked: { right: number; wrong: number } }
export interface LabelCount { name: string; asked: number; yes: number; unclear: number; by: Record<string, number>; items: Array<{ id: number; subject: string; agent: string | null; certainty: number | null; mark: string | null }> }

const USE_WORDS: Record<string, string> = { ask: 'Asked by an agent', vote: 'A voting teammate', routing: 'Who a post matters to', circles: 'Going in circles', help: 'Who could help', opinion: 'A second opinion on the handoff', label: 'Labels', lead: 'Leading an agent' };
const percent = (value: number | null) => (value === null ? '' : `${Math.round(value * 100)}%`);

/** Everything a run put to a decision model, for Jeffrey. Agents see none of this page. */
export function DecisionsPanel({ runId, ended, decisions, totals, labels, privately, diaries }: { runId: string; ended: boolean; decisions: Decision[]; totals: DecisionTotals; labels: LabelCount[]; privately: boolean; diaries: boolean }) {
  const [use, setUse] = useState('');
  const uses = [...new Set(decisions.map((one) => one.use))];
  const shown = decisions.filter((one) => !use || one.use === use);
  const currency = decisions[0]?.currency ?? 'USD';
  return (
    <div>
      <p className="muted">What a decision model was asked on this run, what it answered and what came of it. It gives a probability for each option and no reasons, and what it was shown is not kept. Agents know of the tool and of a voting teammate; what the app decides by itself is not announced to them.</p>
      {totals.asked ? <p><strong>{count(totals.asked, 'question')}</strong>, {money(totals.cost, currency)}{totals.marked.right + totals.marked.wrong ? <> · you marked {totals.marked.right} right and {totals.marked.wrong} wrong</> : null}</p> : null}
      {uses.length > 1 ? (
        <div className="row wrap list-tools" role="group" aria-label="Show">
          <button className={`btn chipbtn ${use ? '' : 'on'}`} aria-pressed={!use} onClick={() => setUse('')}>All {decisions.length}</button>
          {uses.map((key) => <button key={key} className={`btn chipbtn ${use === key ? 'on' : ''}`} aria-pressed={use === key} onClick={() => setUse(key)}>{USE_WORDS[key] ?? key} {decisions.filter((one) => one.use === key).length}</button>)}
        </div>
      ) : null}
      {decisions.length ? (
        <div className="scroll"><table className="table decisions">
          <thead><tr><th scope="col">When</th><th scope="col">For</th><th scope="col">Question</th><th scope="col">Answer</th><th scope="col">What came of it</th><th scope="col">Right or wrong</th></tr></thead>
          <tbody>{shown.map((one) => <DecisionRow key={one.id} decision={one} />)}</tbody>
        </table></div>
      ) : <div className="empty">No decision model was asked anything on this run{ended ? '' : ' yet'}.</div>}
      {ended ? <LabelRun runId={runId} labels={labels} privately={privately} diaries={diaries} /> : <p className="small muted">Once the run has ended, a decision model can label its posts, so that runs can be compared.</p>}
    </div>
  );
}

function DecisionRow({ decision: one }: { decision: Decision }) {
  const action = useAction();
  const [note, setNote] = useState<string | null>(null);
  const mark = (value: 'right' | 'wrong' | null, text = one.markNote) => action.run(() => api('PATCH', `/decisions/${one.id}`, { mark: value, note: value ? text ?? '' : '' }));
  const odds = one.probabilities ? Object.entries(one.probabilities).sort((a, b) => b[1] - a[1]) : [];
  // The versions of the files it was shown, so that an answer about an older one can be told apart.
  const files = one.versions.files && typeof one.versions.files === 'object' ? Object.entries(one.versions.files as Record<string, unknown>) : [];
  const read = [...files.map(([file, revision]) => `${file} as of ${String(revision).slice(0, 8)}`), ...(Array.isArray(one.versions.posts) ? one.versions.posts.map((post) => `#${String(post)}`) : [])];
  return (
    <tr>
      <td className="nowrap">{timeOfDay(one.at)}</td>
      <td>{USE_WORDS[one.use] ?? one.use}{one.agent ? <>, <strong>{one.agent}</strong></> : null}<div className="small muted">{one.model}</div></td>
      <td>{one.subject ? <div className="small muted">About {one.subject}</div> : null}{one.question}{read.length ? <div className="small muted">Read: {read.join(', ')}</div> : null}</td>
      <td>
        {one.error ? <span className="error">No answer: {one.error}</span> : one.answer === null ? <><strong>Unclear</strong>{one.certainty === null ? null : <span className="small muted"> {percent(one.certainty)}, below {percent(one.threshold)}</span>}</> : <strong>{one.answer}</strong>}
        {odds.length ? <div className="small muted">{odds.slice(0, 4).map(([option, value]) => `${option} ${percent(value)}`).join(' · ')}{odds.length > 4 ? ` · ${odds.length - 4} more` : ''}</div> : null}
      </td>
      <td>{one.recordOnly ? <span className="chip">Record only</span> : null} {one.followed}</td>
      <td>
        <div className="row" role="group" aria-label={`Was decision ${one.id} right?`}>
          <button className={`btn chipbtn ${one.mark === 'right' ? 'on' : ''}`} aria-pressed={one.mark === 'right'} disabled={action.busy} onClick={() => mark(one.mark === 'right' ? null : 'right')}>Right</button>
          <button className={`btn chipbtn ${one.mark === 'wrong' ? 'on' : ''}`} aria-pressed={one.mark === 'wrong'} disabled={action.busy} onClick={() => mark(one.mark === 'wrong' ? null : 'wrong')}>Wrong</button>
        </div>
        {one.mark ? (note === null
          ? <button className="btn link small flush" onClick={() => setNote(one.markNote ?? '')}>{one.markNote || 'Add a note'}</button>
          : <span className="row"><input aria-label="Note on this mark" value={note} maxLength={500} onChange={(event) => setNote(event.target.value)} /><button className="btn" disabled={action.busy} onClick={() => { void mark(one.mark, note); setNote(null); }}>Save</button></span>) : null}
        {action.error ? <p className="error small">{action.error}</p> : null}
      </td>
    </tr>
  );
}

/** Labels on a finished run: one question for each post and label, in as few requests as they fit in. */
function LabelRun({ runId, labels, privately, diaries }: { runId: string; labels: LabelCount[]; privately: boolean; diaries: boolean }) {
  const connections = useLive<ConnectionView[]>('/connections', ['providers']);
  const models = decisionModels(connections.data ?? []);
  const [model, setModel] = useState('');
  const [alsoPrivate, setAlsoPrivate] = useState(false);
  const [alsoDiaries, setAlsoDiaries] = useState(false);
  const [certainty, setCertainty] = useState(String(DEFAULT_CERTAINTY));
  const [done, setDone] = useState<{ asked: number; cost: number; currency: string } | null>(null);
  const action = useAction();
  const chosen = models.find((one) => one.key === model) ?? models[0];
  const label = () => action.run(async () => setDone(await api('POST', `/runs/${runId}/labels`, { model: chosen!.ref, privateMessages: alsoPrivate, diaries: alsoDiaries, certainty: Number(certainty) })));
  return (
    <div className="card">
      <h2>Labels</h2>
      <p className="small muted">A decision model answers yes or no for each post and each label: disagreement, delegation, claimed work, praise, and whatever you add under <a href="#/records/labels">Records</a>. They make runs cheap to compare. Labelling again replaces the labels this run has.</p>
      {labels.length ? (
        <div className="scroll"><table className="table dense">
          <thead><tr><th scope="col">Label</th><th scope="col">Yes</th><th scope="col">Of</th><th scope="col">Unclear</th><th scope="col">By agent</th><th scope="col">Where</th></tr></thead>
          <tbody>{labels.map((one) => (
            <tr key={one.name}><th scope="row">{one.name}</th><td>{one.yes}</td><td>{one.asked}</td><td>{one.unclear}</td>
              <td>{Object.entries(one.by).sort((a, b) => b[1] - a[1]).map(([name, amount]) => `${name} ${amount}`).join(', ')}</td>
              <td className="small">{one.items.slice(0, 12).map((item) => item.subject).join(', ')}{one.items.length > 12 ? `, and ${one.items.length - 12} more` : ''}</td></tr>
          ))}</tbody>
        </table></div>
      ) : null}
      {models.length ? (
        <>
          <div className="fields">
            <label>Decision model
              <select value={chosen?.key ?? ''} onChange={(event) => setModel(event.target.value)}>{models.map((one) => <option key={one.key} value={one.key}>{one.text}</option>)}</select>
            </label>
            <label>How sure a yes has to be
              <input type="number" min={0} max={1} step={0.05} value={certainty} onChange={(event) => setCertainty(event.target.value)} />
            </label>
          </div>
          {privately ? <label className="check small"><input type="checkbox" checked={alsoPrivate} onChange={(event) => setAlsoPrivate(event.target.checked)} /> Also label private messages, which sends them to the decision model's provider</label> : null}
          {diaries ? <label className="check small"><input type="checkbox" checked={alsoDiaries} onChange={(event) => setAlsoDiaries(event.target.checked)} /> Also label diary entries, which sends them to the decision model's provider</label> : null}
          <div className="row wrap">
            <button className="btn" disabled={action.busy} onClick={label}>{action.busy ? 'Labelling…' : labels.length ? 'Label this run again' : 'Label this run'}</button>
            {done && !action.busy ? <span className="small muted" role="status">{count(done.asked, 'question')} answered, {money(done.cost, done.currency)}.</span> : null}
          </div>
        </>
      ) : <p className="small">No connection has a decision model yet. Add one under <a href="#/providers">Providers</a>.</p>}
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}

interface LabelsState {
  built: Array<{ name: string; question: string }>;
  own: Array<{ name: string; question: string }>;
  runs: Array<{ id: string; number: number; title: string | null; startedAt: number; outcome: string | null; labelled: number; labels: Array<{ name: string; yes: number; asked: number }> }>;
}

/** Labels across runs, and the ones Jeffrey asks about himself. */
export function LabelRecord() {
  const { data, error } = useLive<LabelsState>('/labels', ['labels', 'runs']);
  const [own, setOwn] = useState<Array<{ name: string; question: string }> | null>(null);
  const action = useAction();
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  const names = [...new Set(data.runs.flatMap((run) => run.labels.map((label) => label.name)))];
  const editing = own ?? data.own;
  const save = () => action.run(async () => { await api('PUT', '/labels', { labels: editing.filter((label) => label.name.trim() || label.question.trim()) }); setOwn(null); });
  return (
    <>
      <p>After a run has ended, a decision model can mark its posts with labels, on the run's <strong>Decisions</strong> page. Here the runs stand side by side: how many posts each label was put on, out of how many were asked about.</p>
      {data.runs.length ? (
        <div className="scroll"><table className="table dense">
          <thead><tr><th scope="col">Run</th><th scope="col">Started</th><th scope="col">Posts</th>{names.map((name) => <th key={name} scope="col">{name}</th>)}</tr></thead>
          <tbody>{data.runs.map((run) => (
            <tr key={run.id}><th scope="row"><a href={`#/run/${run.id}/decisions`}>{runName(run)}</a></th><td className="nowrap">{day(run.startedAt)}</td><td>{run.labelled}</td>
              {names.map((name) => { const label = run.labels.find((one) => one.name === name); return <td key={name}>{label ? `${label.yes} of ${label.asked}` : <span className="muted">-</span>}</td>; })}</tr>
          ))}</tbody>
        </table></div>
      ) : <div className="empty">No run has labels yet.</div>}
      <h2>What is asked</h2>
      <ul className="plain">{data.built.map((label) => <li key={label.name}><span><strong>{label.name}</strong>: {label.question}</span></li>)}</ul>
      <h3>Your own labels</h3>
      <p className="small muted">A name, and a question about one post that can be answered with yes or no. They are asked from the next time a run is labelled.</p>
      {editing.map((label, index) => (
        <div className="fields" key={index}>
          <label>Name<input value={label.name} maxLength={40} onChange={(event) => setOwn(editing.map((one, at) => (at === index ? { ...one, name: event.target.value } : one)))} /></label>
          <label className="wide">Question<input value={label.question} maxLength={300} placeholder="Is this post…?" onChange={(event) => setOwn(editing.map((one, at) => (at === index ? { ...one, question: event.target.value } : one)))} /></label>
          <button className="btn link small" aria-label={`Remove the label ${label.name || index + 1}`} onClick={() => setOwn(editing.filter((_one, at) => at !== index))}>Remove</button>
        </div>
      ))}
      <div className="row wrap">
        <button className="btn" onClick={() => setOwn([...editing, { name: '', question: '' }])}>Add a label</button>
        {own ? <><button className="btn primary" disabled={action.busy} onClick={save}>Save</button><button className="btn" onClick={() => setOwn(null)}>Cancel</button></> : null}
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
    </>
  );
}
