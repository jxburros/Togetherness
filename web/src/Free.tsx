import { useState } from 'react';
import { api, count, money, tokens, useAction, useLive } from './api';
import type { ConnectionView } from './Providers';

/** Null for a model that is only ever paid for. */
export type FreeView = { kind: 'local' } | { kind: 'always' } | { kind: 'left' | 'out'; id: string; name: string; left: number | null; told: boolean; resetsAt: number | null; overflow: 'stop' | 'pay' };

interface Count { model: string; used: { requests: number; tokens: number; value: number }; left: number | null; out: boolean; told: boolean; resetsAt: number | null }
export interface AllowanceView {
  id: string; name: string; models: string[]; shared: boolean; requests: number | null; tokens: number | null; value: number | null; perMinute: number | null;
  period: 'day' | 'month' | 'once'; zone: string; reserve: number; overflow: 'stop' | 'pay'; counts: Count[];
}
interface Preset { key: string; provider: string; title: string; match: 'all' | 'free' | 'none'; name: string; shared: boolean; requests: number | null; tokens: number | null; value: number | null; perMinute: number | null; period: AllowanceView['period']; zone: string; note: string; link: string }

/** When something starts again, as short as it can be said. */
const again = (at: number) => {
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return at - Date.now() < 24 * 3_600_000 ? time : date.toLocaleDateString([], { month: 'short', day: 'numeric' });
};

/** How an agent or a model stands with free usage. Nothing for one that is only ever paid for. */
export function FreeChip({ free }: { free: FreeView | null | undefined }) {
  if (!free) return null;
  if (free.kind === 'local') return <span className="chip free" title="Runs on your own computer">Local</span>;
  if (free.kind === 'always') return <span className="chip free" title="This model has no price">Free</span>;
  const then = free.overflow === 'pay' ? 'After that it is paid for.' : 'After that it stops.';
  if (free.kind === 'left') return <span className="chip free" title={`${free.name}. ${then}`}>Free{free.left === null ? '' : `, ${Math.max(1, Math.floor(free.left * 100))}% left`}</span>;
  return <span className={`chip ${free.overflow === 'pay' ? 'free-paid' : 'free-out'}`} title={`${free.name}${free.told ? '. The provider or you said that it is used up' : ''}`}>{free.overflow === 'pay' ? 'Free used up, now paid' : 'Free used up'}{free.resetsAt ? ` until ${again(free.resetsAt)}` : ''}</span>;
}

export const freeOf = (connection: ConnectionView | undefined, model: string): FreeView | null => connection?.models.find((candidate) => candidate.model === model)?.free ?? null;

/** What a connection gives away, with what is left of it. */
export function Allowances({ connection }: { connection: ConnectionView }) {
  const [editing, setEditing] = useState<string | null>(null);
  const action = useAction();
  const uncovered = connection.models.some((model) => !connection.allowances.some((allowance) => allowance.models.includes(model.model)));
  const period = { day: 'a day', month: 'a month', once: 'once' };
  return (
    <>
      <p className="small muted">What this provider gives away. Calls count as free until it is used up. The app counts only what it sends itself; if you use the account elsewhere too, less is left than it says here.</p>
      {connection.allowances.map((allowance) => editing === allowance.id ? <AllowanceForm key={allowance.id} connection={connection} existing={allowance} onDone={() => setEditing(null)} /> : (
        <article key={allowance.id} className="allowance">
          <div className="row between wrap">
            <div>
              <strong>{allowance.name}</strong> <span className="small muted">{[
                allowance.requests === null ? '' : count(allowance.requests, 'call'), allowance.tokens === null ? '' : `${tokens(allowance.tokens)} tokens`, allowance.value === null ? '' : `${money(allowance.value, connection.currency)} worth`,
              ].filter(Boolean).join(' and ') || 'No known limit'} {period[allowance.period]}{allowance.shared ? '' : ' for each model'}{allowance.perMinute ? `, ${allowance.perMinute} calls a minute` : ''}{allowance.reserve ? `, ${Math.round(allowance.reserve * 100)}% kept back` : ''}. Then {allowance.overflow === 'pay' ? 'paid for' : 'it stops'}.</span>
            </div>
            <button className="btn link small" onClick={() => setEditing(allowance.id)}>Edit</button>
          </div>
          {allowance.counts.map((one) => (
            <div key={one.model} className="allowance-count small">
              <span>{one.model ? <code>{one.model}</code> : allowance.models.length === 1 ? <code>{allowance.models[0]}</code> : count(allowance.models.length, 'model')}</span>
              <span className="meter"><span className={one.out ? 'stop' : ''} style={{ width: `${one.out ? 100 : one.left === null ? 0 : (1 - one.left) * 100}%` }} /></span>
              <span>{[allowance.requests === null && allowance.tokens !== null ? '' : `${tokens(one.used.requests)}${allowance.requests === null ? '' : ` of ${tokens(allowance.requests)}`} calls`, allowance.tokens === null ? '' : `${tokens(one.used.tokens)} of ${tokens(allowance.tokens)} tokens`, allowance.value === null ? '' : `${money(one.used.value, connection.currency)} of ${money(allowance.value, connection.currency)}`].filter(Boolean).join(', ')}
                {one.out ? <span className="error"> {one.told ? 'Marked as used up' : 'Used up'}</span> : null}{one.resetsAt ? <span className="muted">, starts again {again(one.resetsAt)}</span> : null}</span>
              <button className="btn link small" disabled={action.busy || (one.out && !one.told)} title={one.told ? 'Go by the app’s own count again' : 'For when the provider says so, or you used the account elsewhere'} onClick={() => action.run(() => api('POST', `/allowances/${allowance.id}/mark`, { model: one.model, out: !one.told }))}>{one.told ? 'Not used up' : 'Mark as used up'}</button>
            </div>
          ))}
        </article>
      ))}
      {editing === 'new' ? <AllowanceForm connection={connection} onDone={() => setEditing(null)} />
        : <button className="btn" disabled={!uncovered} onClick={() => setEditing('new')}>Add free usage</button>}
      {uncovered || editing === 'new' ? null : <p className="small muted">{connection.models.length ? 'Every model on this connection has its free usage. Add a model first to add more.' : 'Add the models first.'}</p>}
      {action.error ? <p className="error">{action.error}</p> : null}
    </>
  );
}

const isFreeModel = (model: string) => /:free$/.test(model) || model === 'openrouter/free';

function AllowanceForm({ connection, existing, onDone }: { connection: ConnectionView; existing?: AllowanceView; onDone: () => void }) {
  const presets = (useLive<Preset[]>('/free-presets', []).data ?? []).filter((preset) => preset.provider === connection.provider);
  const taken = new Set(connection.allowances.filter((allowance) => allowance.id !== existing?.id).flatMap((allowance) => allowance.models));
  const open = connection.models.map((model) => model.model).filter((model) => !taken.has(model));
  const text = (value: number | null | undefined) => (value === null || value === undefined ? '' : String(value));
  const [form, setForm] = useState(() => ({
    name: existing?.name ?? 'Free usage', models: existing?.models ?? (open.length === 1 ? open : []), shared: existing?.shared ?? true, requests: text(existing?.requests), tokens: text(existing?.tokens), value: text(existing?.value),
    perMinute: text(existing?.perMinute), period: existing?.period ?? 'day' as AllowanceView['period'], zone: existing?.zone ?? 'UTC', reserve: String(Math.round((existing?.reserve ?? 0) * 100)), overflow: existing?.overflow ?? 'stop' as 'stop' | 'pay',
  }));
  const [preset, setPreset] = useState<Preset | null>(null);
  const action = useAction();
  const set = (next: Partial<typeof form>) => setForm({ ...form, ...next });
  const choose = (key: string) => {
    const chosen = presets.find((candidate) => candidate.key === key) ?? null;
    setPreset(chosen);
    if (chosen) set({ name: chosen.name, shared: chosen.shared, requests: text(chosen.requests), tokens: text(chosen.tokens), value: text(chosen.value), perMinute: text(chosen.perMinute), period: chosen.period, zone: chosen.zone, models: chosen.match === 'all' ? open : chosen.match === 'free' ? open.filter(isFreeModel) : form.models });
  };
  const save = () => action.run(async () => {
    const body = { ...form, reserve: Number(form.reserve || 0) / 100 };
    if (existing) await api('PATCH', `/allowances/${existing.id}`, body);
    else await api('POST', `/connections/${connection.id}/allowances`, body);
    onDone();
  });
  const amount = (key: 'requests' | 'tokens' | 'value' | 'perMinute', label: string, hint?: string) => <label>{label}<input inputMode="decimal" value={form[key]} placeholder="no limit" onChange={(event) => set({ [key]: event.target.value.replace(/[,\s]/g, '') })} />{hint ? <span className="hint">{hint}</span> : null}</label>;
  return (
    <form className="panel" onSubmit={(event) => { event.preventDefault(); void save(); }}>
      {!existing && presets.length ? (
        <label>Start from
          <select value={preset?.key ?? ''} onChange={(event) => choose(event.target.value)}><option value="">Enter it myself</option>{presets.map((candidate) => <option key={candidate.key} value={candidate.key}>{candidate.title}</option>)}</select>
        </label>
      ) : null}
      {preset ? <p className="small">{preset.note} <span className="muted">As of December 24, 2026. Check the present amounts at {preset.link}.</span></p> : null}
      <div className="fields">
        <label>Name<input value={form.name} maxLength={60} onChange={(event) => set({ name: event.target.value })} /></label>
        {amount('requests', 'Calls')}
        {amount('tokens', 'Tokens', 'In and out together')}
        {amount('value', `Worth (${connection.currency})`, 'At your prices for the models')}
        <label>Again every<select value={form.period} onChange={(event) => set({ period: event.target.value as AllowanceView['period'] })}><option value="day">Day</option><option value="month">Month</option><option value="once">Never: once only</option></select></label>
        {form.period === 'once' ? null : <label>Time zone it goes by<input list="free-zones" value={form.zone} onChange={(event) => set({ zone: event.target.value })} /><datalist id="free-zones"><option value="UTC" /><option value="America/Los_Angeles" /><option value="America/New_York" /><option value="Europe/Berlin" /></datalist></label>}
        {amount('perMinute', 'Calls a minute', 'Later ones wait')}
        <label>Keep back (%)<input type="number" min={0} max={90} value={form.reserve} onChange={(event) => set({ reserve: event.target.value })} /></label>
        <label>When it is used up<select value={form.overflow} onChange={(event) => set({ overflow: event.target.value as 'stop' | 'pay' })}><option value="stop">Stop</option><option value="pay">Go on and pay</option></select><span className="hint">A run can decide otherwise.</span></label>
      </div>
      <fieldset className="capabilities">
        <legend>For these models</legend>
        <div className="checks">{open.map((model) => <label key={model} className="check"><input type="checkbox" checked={form.models.includes(model)} onChange={(event) => set({ models: event.target.checked ? [...form.models, model] : form.models.filter((other) => other !== model) })} /><code>{model}</code></label>)}</div>
        {form.models.length > 1 ? <label className="check"><input type="checkbox" checked={form.shared} onChange={(event) => set({ shared: event.target.checked })} /> One amount for all of them together</label> : null}
      </fieldset>
      {form.overflow === 'stop' ? <p className="small muted">The app stops before a call that is not likely to fit. A reply that turns out longer than usual can still go over; keep some back to be safe.</p> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row wrap">
        <button className="btn primary" disabled={action.busy || !form.models.length || !form.name.trim()}>Save</button>
        <button type="button" className="btn" onClick={onDone}>Cancel</button>
        {existing ? <button type="button" className="btn danger" disabled={action.busy} onClick={() => action.run(async () => { await api('DELETE', `/allowances/${existing.id}`); onDone(); })}>Remove</button> : null}
      </div>
    </form>
  );
}

export type Spending = 'as_set' | 'free_only' | 'free_first';
export const SPENDINGS: Array<[Spending, string, string]> = [
  ['as_set', 'As set for each provider', 'Free usage goes first. Once it is used up, an agent stops or is paid for, as you set for its provider.'],
  ['free_only', 'Free only', 'Nothing is paid for. An agent stops once its free usage is used up, and one that has none cannot take part.'],
  ['free_first', 'Free first, then pay', 'Once free usage is used up, calls are paid for, also where a provider is set to stop. Caps and cost limits hold.'],
];

/** On New run: what the run may spend, and what agents go on with when their free usage is gone. */
export function SpendingChoice({ connections, spending, fallback, onChange }: { connections: ConnectionView[]; spending: Spending; fallback: string; onChange: (next: { spending?: Spending; fallback?: string }) => void }) {
  const others = connections.flatMap((connection) => connection.models.filter((model) => model.enabled && model.free).map((model) => ({ key: JSON.stringify({ connectionId: connection.id, model: model.model }), text: `${model.model} on ${connection.name}` })));
  const chosen = others.some((one) => one.key === fallback) ? fallback : '';
  return (
    <div className="fields">
      <label>Spending
        <select value={spending} onChange={(event) => onChange({ spending: event.target.value as Spending, ...(event.target.value === 'free_first' ? { fallback: '' } : {}) })}>{SPENDINGS.map(([key, title]) => <option key={key} value={key}>{title}</option>)}</select>
        <span className="hint">{SPENDINGS.find(([key]) => key === spending)![2]}</span>
      </label>
      {spending !== 'free_first' && others.length ? (
        <label>When an agent would have to stop
          <select value={chosen} onChange={(event) => onChange({ fallback: event.target.value })}><option value="">It stops</option>{others.map((one) => <option key={one.key} value={one.key}>Go on with {one.text}</option>)}</select>
          <span className="hint">{chosen ? 'It keeps its conversation and stays on that model for the rest of the run, so for that run it is no longer the agent it was. Its timeline gets a heavy mark for it. An agent can be set never to move, on its own page; its work can go to another agent instead, under takeovers. Leave this off when you compare models.' : 'It could go on with a free or local model instead. That changes who the agent is for the run.'}</span>
        </label>
      ) : null}
    </div>
  );
}
