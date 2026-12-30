import { CatalogPicker, type CatalogItem } from './CatalogPicker';
import { useState } from 'react';
import { Hint } from './ui';
import type { AgentView } from './Agents';
import { api, count, timeOfDay, useAction, useLive } from './api';
import { useHost } from './session';

export interface OutsideTool {
  catalog?: CatalogItem;
  id: string;
  name: string;
  command: string;
  args: string[];
  endings: string[];
  version: string;
  checkedAt: number;
  /** The program is not where it was. */
  missing: boolean;
  tools: Array<{ name: string; description: string; on: boolean }>;
  tokens: number;
}
type Entry = Pick<OutsideTool, 'name' | 'command' | 'args' | 'endings'>;

export interface ToolsState {
  tools: OutsideTool[];
  blocksNetwork: boolean;
  /** Vixl, if it is installed and not on the list. */
  vixl: Entry | null;
  canChange: boolean;
}

type Given = Record<string, true | string[]>;

/** What a run would get: tools still on the list, for agents still on the team. */
export function toolsGiven(chosen: Given, tools: OutsideTool[], team: string[]): Array<{ tool: OutsideTool; who: true | string[] }> {
  return tools.flatMap((tool) => {
    const who = chosen[tool.id];
    if (who === undefined) return [];
    const agents = who === true ? true : who.filter((id) => team.includes(id));
    return agents === true || agents.length ? [{ tool, who: agents }] : [];
  });
}

/** On New run: which of the user's tools agents get, and which agents. */
export function ToolChoice({ state, chosen, team, onChange }: { state: ToolsState | null; chosen: Given; team: AgentView[]; onChange: (next: Given) => void }) {
  if (!state) return null;
  const set = (id: string, who: true | string[] | null) => {
    const { [id]: _before, ...rest } = chosen;
    onChange(who === null ? rest : { ...rest, [id]: who });
  };
  return (
    <div className="run-choice">
      <span className="choice-title">Your tools</span>
      {state.tools.map((tool) => {
        const who = chosen[tool.id];
        return (
          <div key={tool.id} className="tool-choice">
            <div className="row wrap">
              <label className="check"><input type="checkbox" checked={who !== undefined} disabled={tool.missing && who === undefined} onChange={(event) => set(tool.id, event.target.checked ? true : null)} /> {tool.name}</label>
              {who !== undefined && team.length > 1 ? (
                <select aria-label={`Who gets ${tool.name}`} value={who === true ? 'all' : 'some'} onChange={(event) => set(tool.id, event.target.value === 'all' ? true : team.map((agent) => agent.id))}>
                  <option value="all">For everyone</option>
                  <option value="some">Only for some</option>
                </select>
              ) : null}
              <span className="muted small">{tool.missing ? (tool.catalog?.action || 'The program is not where it was. Change it in Settings.') : `${count(tool.tools.filter((one) => one.on).length, 'tool')}, about ${tool.tokens.toLocaleString('en-US')} tokens in full`}</span>
            </div>
            {Array.isArray(who) && team.length > 1 ? (
              <div className="row wrap">
                {team.map((agent) => (
                  <label key={agent.id} className="check"><input type="checkbox" checked={who.includes(agent.id)} onChange={(event) => set(tool.id, event.target.checked ? [...who, agent.id] : who.filter((id) => id !== agent.id))} /> {agent.name}</label>
                ))}
                {team.some((agent) => who.includes(agent.id)) ? null : <span className="small">Nobody gets it.</span>}
              </div>
            ) : null}
          </div>
        );
      })}
      <Hint about="your tools">{state.tools.length ? 'Workspace programs work on a copy of the folder. Research tools use this run’s web permissions. Agents without a tool are not told that others have it. ' : state.vixl ? 'Programs of yours that agents can use. Vixl is installed and can be added. ' : 'Programs of yours that agents can use. None are added yet. '}<a href="#/settings/tools">{state.tools.length ? 'Change the list in Settings' : 'Add one in Settings'}</a>.</Hint>
    </div>
  );
}

const EMPTY: Entry = { name: '', command: '', args: [], endings: [] };

/** In Settings: the programs that agents can be given. */
export function ToolSettings() {
  const host = useHost();
  const { data } = useLive<ToolsState>('/tools', ['outside-tools']);
  const [editing, setEditing] = useState<{ id: string | null; entry: Entry } | null>(null);
  if (!data) return null;
  return (
    <section className="tool-settings">
      <h2>Your tools</h2>
      <p>Adding a tool makes it available on New run. Choose which agents get it there.</p>
      {data.canChange && <CatalogPicker installed={data.tools}/>}
      <h3>Custom tools on {host}</h3>
      <p>Custom programs use the Model Context Protocol (MCP) over standard input and output.</p>
      <p className="small muted">{data.blocksNetwork
        ? `${host.charAt(0).toUpperCase()}${host.slice(1)} runs them without any network.`
        : `They are told to stay offline, but ${host} cannot enforce that. Only add programs that you know keep to it.`}</p>
      {data.tools.filter(tool=>!tool.catalog).map((tool) => editing?.id === tool.id
        ? <ToolForm key={tool.id} id={tool.id} entry={editing.entry} onDone={() => setEditing(null)} />
        : <Tool key={tool.id} tool={tool} canChange={data.canChange} onEdit={() => setEditing({ id: tool.id, entry: tool })} />)}
      {editing && editing.id === null ? <ToolForm key={editing.entry.name} id={null} entry={editing.entry} onDone={() => setEditing(null)} /> : data.canChange ? (
        <div className="row wrap">
          {data.vixl ? <button className="btn primary" onClick={() => setEditing({ id: null, entry: data.vixl! })}>Add Vixl on host</button> : null}
          <button className="btn" onClick={() => setEditing({ id: null, entry: EMPTY })}>Custom tool</button>
        </div>
      ) : <p className="small muted">Programs can only be added or changed in a browser on {host} itself.</p>}
    </section>
  );
}

function Tool({ tool, canChange, onEdit }: { tool: OutsideTool; canChange: boolean; onEdit: () => void }) {
  const action = useAction();
  const [removing, setRemoving] = useState(false);
  const on = tool.tools.filter((one) => one.on).length;
  return (
    <div className="outside-tool">
      <div className="row wrap">
        <span className="grow"><strong>{tool.name}</strong> <span className="small muted">{[tool.version, on === tool.tools.length ? count(on, 'tool') : `${on} of ${tool.tools.length} tools`, `about ${tool.tokens.toLocaleString('en-US')} tokens in full`].filter(Boolean).join(', ')}</span></span>
        {canChange ? <button className="btn small" disabled={action.busy} onClick={() => action.run(() => api('POST', `/tools/${tool.id}/check`))}>{action.busy ? 'Working…' : 'Check again'}</button> : null}
        {canChange ? <button className="btn small" disabled={action.busy} onClick={onEdit}>Change</button> : null}
        {removing ? (
          <>
            <button className="btn small danger" disabled={action.busy} onClick={() => action.run(() => api('DELETE', `/tools/${tool.id}`))}>Remove {tool.name}</button>
            <button className="btn small" onClick={() => setRemoving(false)}>Cancel</button>
          </>
        ) : <button className="btn small" disabled={action.busy} onClick={() => setRemoving(true)}>Remove</button>}
      </div>
      {tool.missing ? <p className="error">There is no program at {tool.command} any more.</p> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      <details>
        <summary className="small">What it offers</summary>
        <p className="small muted"><code>{[tool.command, ...tool.args].join(' ')}</code></p>
        <p className="small muted">Untick what agents should not have. After an update of the program, press Check again so that agents hear of changes.</p>
        <ul className="plain">
          {tool.tools.map((one) => (
            <li key={one.name}>
              <label className="check"><input type="checkbox" checked={one.on} disabled={action.busy} onChange={(event) => action.run(() => api('POST', `/tools/${tool.id}/switch`, { tool: one.name, on: event.target.checked }))} /> <code>{one.name}</code></label>
              <div className="small muted">{one.description}</div>
            </li>
          ))}
        </ul>
      </details>
    </div>
  );
}

function ToolForm({ id, entry, onDone }: { id: string | null; entry: Entry; onDone: () => void }) {
  const action = useAction();
  const [name, setName] = useState(entry.name);
  const [command, setCommand] = useState(entry.command);
  const [args, setArgs] = useState(entry.args.join('\n'));
  const [endings, setEndings] = useState(entry.endings.join(' '));
  const [trusted, setTrusted] = useState(false);
  const save = async () => {
    const body = { name, command, args: args.split('\n').map((line) => line.trim()).filter(Boolean), endings: endings.split(/[\s,]+/).filter(Boolean), trusted };
    if (await action.run(() => (id ? api('PUT', `/tools/${id}`, body) : api('POST', '/tools', body)))) onDone();
  };
  return (
    <form className="outside-tool" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      <label>Name<input value={name} maxLength={40} onChange={(event) => setName(event.target.value)} /></label>
      <label>Program<input value={command} spellCheck={false} placeholder="Full path, or a name such as python" onChange={(event) => setCommand(event.target.value)} /></label>
      <label>Arguments, one per line<textarea rows={4} value={args} spellCheck={false} onChange={(event) => setArgs(event.target.value)} /></label>
      <p className="small muted"><code>{'{folder}'}</code> stands for the copy of the working folder that the program should work in. Quotes are not needed. Do not add a program that runs any command or code it is given.</p>
      <label>Kinds of file it may leave in the working folder<input value={endings} spellCheck={false} placeholder="For example .vixl .pptx" onChange={(event) => setEndings(event.target.value)} /></label>
      <p className="small muted">Text, PDFs, pictures, sound and video are always allowed.</p>
      <label className="check"><input type="checkbox" checked={trusted} onChange={(event) => setTrusted(event.target.checked)} /> I trust this program. It runs with my own rights on this computer.</label>
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row wrap">
        <button className="btn primary" disabled={action.busy || !trusted || !name.trim() || !command.trim()}>{action.busy ? 'Starting it to see what it offers…' : id ? 'Save' : 'Add'}</button>
        <button type="button" className="btn" disabled={action.busy} onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

export interface OutsideCall { id: number; agent: string; program: string; tool: string; failed: boolean; files: string[]; ms: number; at: number }

/** On a run: what agents did with the user's tools, newest first. */
export function ToolCalls({ runId, tools, calls }: { runId: string; tools: Array<{ name: string; agents: string[] | null }>; calls: OutsideCall[] }) {
  const [all, setAll] = useState(false);
  if (!tools.length) return null;
  const newest = [...calls].reverse();
  return (
    <div className="programs">
      <div className="row between">
        <h2>What agents did with your tools</h2>
        {newest.length > 12 ? <button className="btn link small" onClick={() => setAll(!all)}>{all ? 'Show recent' : `Show all ${newest.length}`}</button> : null}
      </div>
      <p className="small muted">{tools.map((tool) => `${tool.name}: ${tool.agents ? tool.agents.join(', ') : 'everyone'}`).join('. ')}.{newest.length ? '' : ' Not used yet.'}</p>
      {(all ? newest : newest.slice(0, 12)).map((call) => <Call key={call.id} runId={runId} call={call} />)}
    </div>
  );
}

const pretty = (text: string) => { try { return JSON.stringify(JSON.parse(text), null, 2); } catch { return text; } };

function Call({ runId, call }: { runId: string; call: OutsideCall }) {
  const [open, setOpen] = useState(false);
  const { data, error } = useLive<{ args: string; result: string }>(open ? `/runs/${runId}/tool-calls/${call.id}` : null, []);
  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <strong>{call.agent}</strong> <code>{call.tool}</code> <span className="small muted">{timeOfDay(call.at)}, {(call.ms / 1000).toFixed(1)} s{call.files.length ? `, saved ${call.files.join(', ')}` : ''}</span> {call.failed ? <span className="chip blocked">Problem</span> : null}
      </summary>
      {error ? <p className="error">{error}</p> : !data ? <p className="muted small">Loading…</p> : (
        <>
          <h3>What the agent asked</h3><pre>{pretty(data.args)}</pre>
          <h3>What {call.program} answered</h3>{data.result ? <pre>{pretty(data.result)}</pre> : <p className="muted small">No words.</p>}
        </>
      )}
    </details>
  );
}
