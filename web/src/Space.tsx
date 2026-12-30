import { useState } from 'react';
import { count, timeOfDay } from './api';
import { AgentIcon, clothColor, type Look } from './Blocks';
import { Markdown, type FileRef } from './Markdown';

type Block = 'object' | 'entry' | 'condition' | 'action' | 'watch' | 'view' | 'link' | 'sealed' | 'timer' | 'quantity';
type Value = string | number | boolean;
interface Field { name: string; type: string; choices?: string[]; total?: number }
interface Entry { id: number; by: string; at: number; changedBy: string; changedAt: number; rev: number; values: Record<string, Value> }
interface SpaceObject {
  name: string; about: string; by: string; at: number; seal: 'none' | 'sealed' | 'opened'; anonymous: boolean; fields: Field[]; pool: Record<string, number>; entries: Entry[];
  rules: Array<{ block: Block; name: string; by: string; used: number; text: string }>;
}

export interface SpaceState {
  /** Watches on files that belong to no object. */
  files: Array<{ block: Block; name: string; by: string; used: number; text: string }>;
  objects: SpaceObject[];
  uses: Array<{ block: Block; count: number; agents: string[] }>;
  events: Array<{ id: number; at: number; agent: string | null; verb: string; blocks: Block[]; object: string; entry: number | null; text: string }>;
}

type Member = Look & { name: string };

/** Every block a team can use, in the order of the row at the top. */
const BLOCKS: Array<[Block, string, string]> = [
  ['object', 'Objects', 'Something they made, with fields of their choosing'],
  ['entry', 'Entries', 'One item in an object'],
  ['condition', 'Conditions', 'A change made only if something was still true, including those that were held back'],
  ['action', 'Actions', 'Steps saved under a name for anyone to use'],
  ['watch', 'Watches', 'Wakes agents when something comes about, or when a file changes'],
  ['view', 'Views', 'A saved selection'],
  ['link', 'Links', 'Points at a file, a post or an entry'],
  ['sealed', 'Sealed entries', 'Hidden from teammates until everyone has added one'],
  ['timer', 'Timers', 'Acts when an entry has been left alone for some turns'],
  ['quantity', 'Quantities', 'An amount that can be moved but not made or lost'],
];
const RULE: Partial<Record<Block, string>> = { action: 'Action', watch: 'Watch', timer: 'Timer', view: 'View' };

function Face({ name, agents, size = 20 }: { name: string; agents: Member[]; size?: number }) {
  const agent = agents.find((candidate) => candidate.name === name);
  return <span className="face">{agent ? <AgentIcon agent={agent} size={size} /> : null}{name}</span>;
}

function Cell({ field, value, agents, onView }: { field: Field; value: Value | undefined; agents: Member[]; onView: (ref: FileRef) => void }) {
  if (value === undefined) return null;
  if (field.type === 'agent') return <Face name={String(value)} agents={agents} />;
  if (field.type === 'yes_no') return <>{value ? '✓ Yes' : 'No'}</>;
  if (field.type === 'choice') return <span className="chip">{String(value)}</span>;
  if (field.type === 'link' && !/^(#|E)\d+$/.test(String(value))) {
    const place = /^(.+?)(?::(\d+)(?:-(\d+))?)?$/.exec(String(value))!;
    const start = place[2] ? Number(place[2]) : null;
    return <button className="code-link" onClick={() => onView({ path: place[1]!, start, end: place[3] ? Number(place[3]) : start, revision: null })}><code>{String(value)}</code></button>;
  }
  return field.type === 'text' ? <div className="space-text">{String(value)}</div> : <>{String(value)}</>;
}

/** Who holds how much of a quantity: one bar for the total, with the pool as the empty part. */
function Holdings({ object, field, agents }: { object: SpaceObject; field: Field; agents: Member[] }) {
  const holder = object.fields.find((candidate) => candidate.type === 'agent');
  const total = field.total ?? 0;
  const parts = object.entries.map((entry) => ({ entry, amount: Number(entry.values[field.name] ?? 0), name: String((holder && entry.values[holder.name]) ?? entry.by) })).filter((part) => part.amount > 0);
  return (
    <div className="holdings">
      <div className="small"><strong>{field.name}</strong> <span className="muted">{total} in all, {object.pool[field.name] ?? 0} in the pool</span></div>
      <div className="holdings-bar" role="img" aria-label={`${field.name}: ${[...parts.map((part) => `E${part.entry.id} ${part.amount}`), `pool ${object.pool[field.name] ?? 0}`].join(', ')}`}>
        {parts.map(({ entry, amount, name }) => <span key={entry.id} title={`E${entry.id}, ${name}: ${amount}`} style={{ width: `${(amount / total) * 100}%`, background: clothColor(agents.find((agent) => agent.name === name)?.look ?? 4) }} />)}
      </div>
    </div>
  );
}

function ObjectView({ object, agents, since, onView }: { object: SpaceObject; agents: Member[]; since: number; onView: (ref: FileRef) => void }) {
  // Changed while this page was open: lights up for a moment.
  const fresh = (entry: Entry) => (entry.changedAt > since ? 'fresh' : undefined);
  const notes = object.fields.length === 1 && object.fields[0]!.type === 'text';
  const who = (entry: Entry) => <><Face name={entry.by} agents={agents} />{entry.changedBy === entry.by ? null : <div className="small muted">changed by {entry.changedBy}</div>}</>;
  return (
    <article className="space-object">
      <header>
        <h2>{object.name}</h2>
        {object.seal === 'sealed' ? <span className="chip idle">Sealed: teammates cannot read each other's entries yet</span> : object.seal === 'opened' ? <span className="chip">Was sealed, now open</span> : null}
        {object.anonymous ? <span className="chip" title="Only you see who added which entry">Anonymous to agents</span> : null}
        <span className="small muted">made by <Face name={object.by} agents={agents} /> at {timeOfDay(object.at)}</span>
      </header>
      {object.about ? <p>{object.about}</p> : null}
      {object.fields.filter((field) => field.type === 'quantity').map((field) => <Holdings key={field.name} object={object} field={field} agents={agents} />)}
      {object.entries.length === 0 ? <p className="muted small">No entries. Its fields: {object.fields.map((field) => field.name).join(', ')}.</p> : notes ? (
        <div className="entries">{object.entries.map((entry) => (
          <div key={`${entry.id}:${entry.rev}`} className={`entry ${fresh(entry) ?? ''}`}>
            <div className="post-head"><span className="muted small">E{entry.id}</span>{who(entry)}</div>
            <Markdown body={String(entry.values[object.fields[0]!.name] ?? '')} />
          </div>
        ))}</div>
      ) : (
        <div className="scroll"><table className="table">
          <thead><tr><th scope="col"><span className="visually-hidden">Entry</span></th>{object.fields.map((field) => <th key={field.name} scope="col">{field.name}</th>)}<th scope="col">Added by</th></tr></thead>
          <tbody>{object.entries.map((entry) => (
            <tr key={`${entry.id}:${entry.rev}`} className={fresh(entry)}>
              <td className="muted small">E{entry.id}</td>
              {object.fields.map((field) => <td key={field.name}><Cell field={field} value={entry.values[field.name]} agents={agents} onView={onView} /></td>)}
              <td>{who(entry)}</td>
            </tr>
          ))}</tbody>
        </table></div>
      )}
      <Rules rules={object.rules} />
    </article>
  );
}

function Rules({ rules }: { rules: SpaceObject['rules'] }) {
  return rules.length ? <ul className="space-rules">{rules.map((rule) => (
        <li key={rule.name}><span className="chip">{RULE[rule.block]}</span><span><strong>{rule.name}</strong> {rule.text}. <span className="muted small">{rule.by}, {rule.used ? `${rule.block === 'watch' || rule.block === 'timer' ? 'went off' : 'used'} ${count(rule.used, 'time')}` : rule.block === 'watch' || rule.block === 'timer' ? 'has not gone off' : 'not used yet'}</span></span></li>
      ))}</ul> : null;
}

const FEW_EVENTS = 40;

/** The team's shared workspace: which blocks are in use, what has been made of them, and everything that happened. */
export function SpacePanel({ space, agents, live, onView }: { space: SpaceState; agents: Member[]; live: boolean; onView: (ref: FileRef) => void }) {
  const [since] = useState(() => Date.now());
  const [all, setAll] = useState(false);
  const [only, setOnly] = useState<Block | null>(null);
  // What a timer changed is said where it went off.
  const events = space.events.filter((event) => event.agent !== null || event.verb !== 'changed').filter((event) => only === null || event.blocks.includes(only)).reverse();
  return (
    <div>
      <div className="space-blocks" role="group" aria-label="Show what happened with one kind of block">
        {BLOCKS.map(([block, label, about]) => {
          const use = space.uses.find((candidate) => candidate.block === block);
          return (
            <button key={block} title={about} className={`space-block ${use ? 'used' : ''}`} disabled={!use} aria-pressed={only === block} onClick={() => setOnly(only === block ? null : block)}>
              <strong>{label}</strong>
              <span className="small">{use ? count(use.count, 'time') : 'Not used'}</span>
              <span className="space-faces">{use?.agents.map((name) => { const agent = agents.find((candidate) => candidate.name === name); return agent ? <span key={name} title={name}><AgentIcon agent={agent} size={18} /><span className="visually-hidden">{name}</span></span> : null; })}</span>
            </button>
          );
        })}
      </div>
      <div className="with-aside">
        <div>
          {space.files.length ? <article className="space-object"><header><h2>Watches on files</h2></header><Rules rules={space.files} /></article> : null}
          {space.objects.length ? space.objects.map((object) => <ObjectView key={`${object.name}:${object.at}`} object={object} agents={agents} since={since} onView={onView} />)
            : space.files.length ? null : <div className="empty">{space.events.some((event) => event.verb === 'made') ? 'Everything the team made here has been removed.' : live ? 'The team has not made anything here yet.' : 'The team did not make anything here.'}</div>}
        </div>
        <aside>
          <div>
            <h2>What happened</h2>
            {only ? <p className="small">Only {BLOCKS.find(([block]) => block === only)![1].toLowerCase()}. <button className="btn link small flush" onClick={() => setOnly(null)}>Show everything</button></p> : null}
            {events.length === 0 ? <p className="muted small">Nothing yet.</p> : null}
            <ol className="space-events">{(all ? events : events.slice(0, FEW_EVENTS)).map((event) => (
              <li key={event.id} className={`${event.verb === 'held' ? 'held' : ''} ${event.at > since ? 'fresh' : ''}`}>
                <div className="small muted">{timeOfDay(event.at)}</div>
                {event.agent ? <><Face name={event.agent} agents={agents} size={18} /> {event.text}</> : event.text.charAt(0).toUpperCase() + event.text.slice(1)}
              </li>
            ))}</ol>
            {events.length > FEW_EVENTS ? <button className="btn link small flush" onClick={() => setAll(!all)}>{all ? 'Show recent' : `Show all ${events.length}`}</button> : null}
          </div>
        </aside>
      </div>
    </div>
  );
}
