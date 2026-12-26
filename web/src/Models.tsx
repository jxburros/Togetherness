import { useState } from 'react';
import { count, day, money, spending, useLive, type Spent } from './api';
import { AgentIcon, type Look } from './Blocks';
import { CapabilityList, type Capabilities } from './Capabilities';
import { Retiring, factsLine, type Facts } from './ModelFacts';
import { RunStatus } from './Runs';
import { Figures } from './ui';

interface Totals { calls: number; runs: number; failed: number; input: number; output: number; cached: number; free: number; first: number | null; last: number | null; spent: Spent[] }
interface Used extends Totals { model: string; agents: number }
interface History {
  model: string;
  here: Array<{ id: string; name: string; currency: string; enabled: boolean; inputRate: number | null; outputRate: number | null; capabilities: Capabilities; facts: Facts; speed: number | null }>;
  totals: Totals | null;
  connections: Array<Totals & { id: string; name: string; gone: boolean }>;
  months: Array<Totals & { month: string }>;
  agents: Array<Look & { id: string; name: string; now: boolean; deleted: boolean; archived: boolean; sunset: boolean; totals: Totals | null }>;
  runs: Array<Totals & { id: string; number: number | null; title: string | null; directive: string; status: string | null; outcome: string | null; startedAt: number; deleted: boolean; agents: string[] }>;
}

export const modelLink = (model: string) => `#/models/${encodeURIComponent(model)}`;
const short = (value: number) => (value >= 1e6 ? `${(value / 1e6).toFixed(value >= 1e7 ? 0 : 1)}M` : value >= 1000 ? `${Math.round(value / 1000)}K` : String(value));
const cost = (spent: Spent[]) => spent.reduce((sum, one) => sum + one.cost, 0);

export function Models({ model }: { model: string | null }) {
  return model ? <ModelPage model={model} /> : <ModelList />;
}

type Column = 'model' | 'spent' | 'runs' | 'calls' | 'agents' | 'last';
const COLUMNS: Array<[Column, string]> = [['model', 'Model'], ['agents', 'Agents now'], ['runs', 'Runs'], ['calls', 'Calls'], ['spent', 'Spent'], ['last', 'Used last']];

/** Every model that was ever used, whatever became of its agents and runs. */
function ModelList() {
  const used = useLive<Used[]>('/models/used', ['agents', 'history', 'runs']);
  const [sort, setSort] = useState<Column>('last');
  const [search, setSearch] = useState('');
  const value = (row: Used) => (sort === 'spent' ? cost(row.spent) : sort === 'model' ? 0 : row[sort] ?? 0);
  const list = (used.data ?? []).filter((row) => search.toLowerCase().split(/\s+/).every((word) => row.model.toLowerCase().includes(word))).sort((a, b) => value(b) - value(a) || a.model.localeCompare(b.model, undefined, { numeric: true }));
  return (
    <section className="fit">
      <div className="row between wrap page-top">
        <h1>Models</h1>
        <input type="search" aria-label="Find a model" placeholder="Find a model" value={search} onChange={(event) => setSearch(event.target.value)} />
      </div>
      {used.error ? <p className="error">{used.error}</p> : null}
      {used.data?.length === 0 ? <div className="empty">No model has been used yet. What you do with each one is added up here.</div> : null}
      {list.length ? (
        <div className="pane scroll"><table className="table dense figures-table">
          <thead><tr>{COLUMNS.map(([key, title]) => <th key={key} scope="col" className={key === 'model' ? '' : 'num'} aria-sort={sort === key ? (key === 'model' ? 'ascending' : 'descending') : undefined}><button onClick={() => setSort(key)}>{title}</button></th>)}</tr></thead>
          <tbody>{list.map((row) => (
            <tr key={row.model}>
              <td><a href={modelLink(row.model)}><code>{row.model}</code></a></td><td className="num">{row.agents || <span className="muted">-</span>}</td><td className="num">{row.runs}</td><td className="num">{row.calls.toLocaleString('en-US')}</td>
              <td className="num">{row.calls ? spending(row.spent) : <span className="muted">-</span>}</td><td className="num nowrap">{row.last ? day(row.last) : <span className="muted">Never</span>}</td>
            </tr>
          ))}</tbody>
        </table></div>
      ) : used.data?.length ? <p className="muted">No model matches.</p> : null}
    </section>
  );
}

function ModelPage({ model }: { model: string }) {
  const { data, error } = useLive<History>(`/models/history?model=${encodeURIComponent(model)}`, ['agents', 'history', 'runs', 'providers']);
  if (error) return <><p><a href="#/models">All models</a></p><p className="error">{error}</p></>;
  if (!data) return <p className="muted">Loading…</p>;
  const { totals, here } = data;
  const best = here.find((one) => one.enabled) ?? here[0];
  const most = Math.max(...data.months.map((month) => cost(month.spent)), 0);
  const agents = (now: boolean) => data.agents.filter((agent) => agent.now === now);
  const team = (list: History['agents']) => (
    <ul className="plain">{list.map((agent) => (
      <li key={agent.id}><a className="face" href={`#/agents/${agent.id}`}><AgentIcon agent={agent} size={26} /> {agent.name}{agent.deleted ? <span className="muted small">deleted</span> : agent.sunset ? <span className="muted small">sunset</span> : agent.archived ? <span className="muted small">archived</span> : null}</a>
        <span className="small muted nowrap">{agent.totals ? `${count(agent.totals.runs, 'run')} · ${spending(agent.totals.spent)}` : 'Not used yet'}</span></li>
    ))}</ul>
  );
  return (
    <section className="fit">
      <div className="page-top">
        <p className="small"><a href="#/models">All models</a></p>
        <h1><code>{data.model}</code> {best ? <Retiring facts={best.facts} /> : null}</h1>
        <p className="small muted">{best ? <>{factsLine(best.facts, { inputRate: best.inputRate, outputRate: best.outputRate, currency: best.currency, speed: best.speed })}<br />Can do: <CapabilityList capabilities={best.capabilities} /></> : 'It is on none of your connections now.'}</p>
      </div>
      {totals ? <Figures items={[
        ['Spent in all', spending(totals.spent), totals.runs ? `${spending(totals.spent.map((one) => ({ ...one, cost: one.cost / totals.runs })))} a run` : undefined],
        ['Runs', totals.runs, totals.first ? `since ${day(totals.first)}` : undefined],
        ['Calls', totals.calls.toLocaleString('en-US'), [totals.failed ? `${totals.failed} failed` : '', totals.free ? `${totals.free} on free usage` : ''].filter(Boolean).join(', ') || undefined],
        ['Read', `${short(totals.input)} tokens`, totals.input ? `${Math.round((totals.cached / totals.input) * 100)}% from cache` : undefined],
        ['Wrote', `${short(totals.output)} tokens`],
      ]} /> : <div className="empty">It has made no calls yet.</div>}
      <div className="panes thirds">
        <div className="pane">
          <h2>Agents that have it</h2>
          {agents(true).length ? team(agents(true)) : <p className="muted small">None now.</p>}
          {agents(false).length ? <><h3>Had it before, or used it on a run</h3>{team(agents(false))}</> : null}
        </div>
        <div className="pane">
          <h2>Spent by month</h2>
          {data.months.length ? <ul className="bars">{[...data.months].reverse().map((month) => (
            <li key={month.month}><span>{new Date(`${month.month}-15T12:00:00`).toLocaleDateString([], { month: 'short', year: 'numeric' })}</span><span className="meter" aria-hidden="true"><span style={{ width: `${most ? (cost(month.spent) / most) * 100 : 0}%` }} /></span><span className="num">{spending(month.spent)}</span></li>
          ))}</ul> : <p className="muted small">Nothing yet.</p>}
          {data.connections.length ? <><h3>By connection</h3><ul className="plain">{data.connections.map((one) => <li key={one.id}><span>{one.name}{one.gone ? <span className="muted small"> deleted</span> : null}</span><span className="small muted">{count(one.calls, 'call')} · {spending(one.spent)}</span></li>)}</ul></> : null}
        </div>
        <div className="pane">
          <h2>Runs</h2>
          {data.runs.length ? <ul className="plain">{data.runs.map((run) => (
            <li key={run.id}>
              <span>{run.deleted ? <span className="muted">{run.number ? `Run ${run.number}` : 'A run'}, deleted</span> : <><a href={`#/run/${run.id}`}><strong>{run.title ?? `Run ${run.number}`}</strong></a> {run.status ? <RunStatus status={run.status} outcome={run.outcome} /> : null}<br /><span className="small muted">{run.agents.join(', ')}</span></>}</span>
              <span className="small num nowrap">{money(cost(run.spent), run.spent[0]?.currency)}<br /><span className="muted">{day(run.startedAt)}</span></span>
            </li>
          ))}</ul> : <p className="muted small">It has not been on a run.</p>}
        </div>
      </div>
    </section>
  );
}
