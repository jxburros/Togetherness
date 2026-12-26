import { useEffect, useState } from 'react';
import type { Capabilities } from './Capabilities';
import { Retiring, factsLine, type Facts } from './ModelFacts';
import { AddModels, MODEL_KINDS } from './AddModels';
import { modelLink } from './Models';
import { api, count, dateTime, money, tokens, useAction, useLive } from './api';
import { Allowances, FreeChip, type AllowanceView, type FreeView } from './Free';
import { useHost } from './session';
import { Hint } from './ui';

interface Meta {
  presets: Array<{ provider: string; label: string; local: boolean; defaultBaseUrl: string | null; needsBaseUrl: boolean; needsKey: boolean }>;
  dataDir: string;
  catalogUrl: string;
}

interface CycleUsage {
  cycleId: string;
  startedAt: number;
  archivedAt: number | null;
  requests: number;
  inFlight: number;
  capTally: number;
  /** Calls made on free usage, and what they would have cost. */
  free: { requests: number; worth: number };
  app: { input: number; output: number; cost: number; estimated: boolean };
  provider: { input: number; output: number; cached: number; cacheWrite: number; cost: number; requestsReported: number; requestsPending: number };
}

interface ModelView {
  model: string;
  enabled: boolean;
  inputRate: number | null;
  outputRate: number | null;
  cachedInputRate: number | null;
  cacheWriteRate: number | null;
  maxOutputTokens: number | null;
  effectiveDate: string | null;
  rateSource: string | null;
  catalogVersion: string | null;
  capabilities: Capabilities;
  facts: Facts;
  /** Output tokens a second in its latest calls. */
  speed: number | null;
  runnable: boolean;
  free: FreeView | null;
  /** It answers from fixed options, and `writes` too if it is an ordinary model as well. */
  decision: boolean;
  writes: boolean;
  kinds: string[];
  efforts: string[];
  sampling: boolean;
  /** What faster answers cost, if that is known, and whether the provider has them at all. */
  fastRates: { input: number; output: number } | null;
  fastPossible: boolean;
  /** A price for one picture, minute or page, and which of those, for a model that can have one. */
  unitRate: number | null;
  unit: string | null;
}

export interface ConnectionView {
  id: string;
  name: string;
  provider: string;
  baseUrl: string | null;
  effectiveBaseUrl: string | null;
  kind: 'managed' | 'local';
  toolMode: string;
  resolvedToolMode: string;
  maxConcurrent: number;
  capNoMore: number;
  capStop: number;
  currency: string;
  hasKey: boolean;
  lastTest: { ok: boolean; message: string | null; at: number } | null;
  /** The form of request its decision models take, as set or as its provider has it. */
  decisionForm: 'openai' | 'gemini' | 'systemone' | null;
  /** Set for a provider that has no prices because its models are free. `models` are those that cannot run until they are told so. */
  freeOffer: { note: string; link: string; models: string[] } | null;
  decisionFormSet: string | null;
  /** It came with a move from another computer, reached a program there, and has not been tested here. */
  movedHere: boolean;
  cap: CapView;
  usage: { current: CycleUsage | null; archived: CycleUsage[] };
  models: ModelView[];
  allowances: AllowanceView[];
}

/** The connections on the left, and the one that is chosen beside them. */
export function Providers({ shown, go }: { shown: string | null; go: (route: string) => void }) {
  const host = useHost();
  const meta = useLive<Meta>('/meta', ['providers']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers', 'usage']);
  const adding = shown === 'new';
  const list = connections.data ?? [];
  const open = adding ? null : list.find((connection) => connection.id === shown) ?? list[0] ?? null;
  const preset = (connection: ConnectionView) => meta.data?.presets.find((candidate) => candidate.provider === connection.provider);

  return (
    <section className="fit">
      <div className="row between page-top">
        <h1>Providers</h1>
        <button className="btn primary" onClick={() => go('/providers/new')}>Add connection</button>
      </div>
      {connections.error ? <p className="error">{connections.error}</p> : null}
      {connections.data && !list.length && !adding ? <div className="empty">No connections yet. Add a provider such as OpenAI or Anthropic, or one that runs on your own computer.</div> : null}
      <div className="panes side wide-side">
        <div className="pane">
          <div className="conns">{list.map((connection) => <ConnectionRow key={connection.id} connection={connection} preset={preset(connection)} open={open?.id === connection.id} />)}</div>
          <details className="page-foot">
            <summary className="small">Price catalog and where keys are kept</summary>
            <p className="small muted">API keys are stored on {host} in <code>{meta.data?.dataDir ?? '…'}</code> and are never sent to the browser.</p>
            {meta.data ? <CatalogSettings url={meta.data.catalogUrl} /> : null}
          </details>
        </div>
        <div className="pane">
          {adding && meta.data ? <ConnectionForm meta={meta.data} onDone={(id) => go(id ? `/providers/${id}` : '/providers')} /> : null}
          {open ? <ConnectionBody key={open.id} connection={open} meta={meta.data} label={preset(open)?.label ?? open.provider} noKey={!!preset(open)?.needsKey && !open.hasKey} /> : null}
        </div>
      </div>
    </section>
  );
}

function ConnectionForm({ meta, existing, onDone }: { meta: Meta; existing?: ConnectionView; onDone: (id?: string) => void }) {
  const host = useHost();
  const [provider, setProvider] = useState(existing?.provider ?? 'anthropic');
  const preset = meta.presets.find((candidate) => candidate.provider === provider) ?? meta.presets[0]!;
  const [name, setName] = useState(existing?.name ?? '');
  const [baseUrl, setBaseUrl] = useState(existing?.baseUrl ?? '');
  const [apiKey, setApiKey] = useState('');
  const [kind, setKind] = useState<string>(existing?.kind ?? (preset.local ? 'local' : 'managed'));
  const [toolMode, setToolMode] = useState(existing?.toolMode ?? 'auto');
  const [maxConcurrent, setMaxConcurrent] = useState(String(existing?.maxConcurrent ?? (preset.local ? 1 : 3)));
  const [capNoMore, setCapNoMore] = useState(String(existing?.capNoMore ?? 5));
  const [capStop, setCapStop] = useState(String(existing?.capStop ?? 7.5));
  const [decisionForm, setDecisionForm] = useState(existing?.decisionFormSet ?? '');
  const [saved, setSaved] = useState(false);
  const action = useAction();

  useEffect(() => {
    if (existing) return;
    setKind(preset.local ? 'local' : 'managed');
    setMaxConcurrent(preset.local ? '1' : '3');
  }, [provider]); // eslint-disable-line react-hooks/exhaustive-deps

  const save = () => action.run(async () => {
    const body: Record<string, unknown> = {
      name: name.trim() || preset.label,
      provider,
      baseUrl,
      kind,
      toolMode,
      maxConcurrent: Number(maxConcurrent),
      capNoMore: Number(capNoMore),
      capStop: Number(capStop),
      decisionForm: decisionForm || null,
    };
    if (apiKey.trim()) body.apiKey = apiKey.trim();
    if (existing) await api('PATCH', `/connections/${existing.id}`, body);
    const created = existing ? null : await api<{ id: string }>('POST', '/connections', body);
    setApiKey('');
    setSaved(true);
    onDone(created?.id);
  });

  const baseField = (
    <label className="wide">Base URL {preset.needsBaseUrl ? '' : <span className="muted">(optional; default {preset.defaultBaseUrl})</span>}
      <input value={baseUrl} placeholder={preset.defaultBaseUrl ?? 'https://…/v1'} onChange={(event) => setBaseUrl(event.target.value)} />
    </label>
  );

  return (
    <div className={existing ? 'settings' : 'card form'}>
      {existing ? null : <h2>New connection</h2>}
      <div className="fields">
        {!existing ? (
          <label>Provider
            <select value={provider} onChange={(event) => setProvider(event.target.value)}>
              {meta.presets.map((candidate) => <option key={candidate.provider} value={candidate.provider}>{candidate.label}</option>)}
            </select>
          </label>
        ) : null}
        <label>Name
          <input value={name} placeholder={preset.label} onChange={(event) => setName(event.target.value)} />
        </label>
        {preset.needsBaseUrl ? baseField : null}
        <label className="wide">API key {existing?.hasKey ? <span className="muted">(a key is stored; leave empty to keep it)</span> : preset.needsKey ? '' : <span className="muted">(optional)</span>}
          <input type="password" autoComplete="off" value={apiKey} placeholder={`Stored on ${host} only. $NAME reads an environment variable.`} onChange={(event) => setApiKey(event.target.value)} />
        </label>
        <label>Soft cap ($)
          <input type="number" min={0} step="0.01" value={capNoMore} onChange={(event) => setCapNoMore(event.target.value)} />
        </label>
        <label>Hard cap ($)
          <input type="number" min={0} step="0.01" value={capStop} onChange={(event) => setCapStop(event.target.value)} />
        </label>
      </div>
      <details className="advanced">
        <summary>More settings</summary>
        <div className="fields">
          {preset.needsBaseUrl ? null : baseField}
          <label>Type
            <select value={kind} onChange={(event) => setKind(event.target.value)}>
              <option value="managed">Online (billed)</option>
              <option value="local">On this computer</option>
            </select>
          </label>
          <label>Requests at once <span className="muted">(1 to 25)</span>
            <input type="number" min={1} max={25} value={maxConcurrent} onChange={(event) => setMaxConcurrent(event.target.value)} />
          </label>
          <label>Tool calling
            <select value={toolMode} onChange={(event) => setToolMode(event.target.value)}>
              <option value="auto">Auto</option>
              <option value="native">Native function calling</option>
              <option value="promptJson">JSON in text (for models without tool support)</option>
            </select>
          </label>
          <label>Decision models take requests as
            <select value={decisionForm} onChange={(event) => setDecisionForm(event.target.value)}>
              <option value="">{existing?.decisionForm && !existing.decisionFormSet ? `As this provider has it (${DECISION_FORMS[existing.decisionForm]})` : 'As this provider has it, if it has one'}</option>
              {Object.entries(DECISION_FORMS).map(([key, title]) => <option key={key} value={key}>{title}</option>)}
            </select>
            <span className="hint">Only for models that answer from fixed options. The services differ a little in how they are asked, so the app has one form of its own and one for each. OpenAI, Google, TypeSafe and Ollama are known by themselves; any other connection has to be told.</span>
          </label>
        </div>
      </details>
      <p className="muted small">
        For all runs together, until you reset the count. At the soft cap no new calls are sent on this connection, and calls under way finish. At the hard cap calls under way are canceled too.
        A provider may still bill work it had accepted, and live counts are estimates until the provider reports.
      </p>
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy} onClick={save}>Save</button>
        {existing ? null : <button className="btn" onClick={() => onDone()}>Cancel</button>}
        {saved && !action.busy ? <span className="small muted" role="status">Saved.</span> : null}
      </div>
    </div>
  );
}

const DECISION_FORMS: Record<string, string> = { openai: 'OpenAI does', gemini: 'Google Gemini does', systemone: 'Ollama does (also reported for Jev)' };

type Tab = 'models' | 'free' | 'usage' | 'settings';

/** What stops a connection from being used, most basic first. */
function problemWith(connection: ConnectionView, needsKey: boolean): string | null {
  if (needsKey && !connection.hasKey) return 'No API key';
  if (connection.lastTest && !connection.lastTest.ok) return 'Last test failed';
  if (connection.movedHere) return 'Not tested on this computer';
  if (connection.cap.stop) return 'Hard cap reached';
  if (connection.cap.noMore) return 'Soft cap reached';
  if (connection.models.length === 0) return 'No models added';
  const unpriced = connection.models.filter((model) => model.enabled && !model.runnable).length;
  return unpriced ? `${unpriced} model${unpriced === 1 ? ' needs' : 's need'} a price` : null;
}

function ConnectionRow({ connection, preset, open }: { connection: ConnectionView; preset: Meta['presets'][number] | undefined; open: boolean }) {
  const problem = problemWith(connection, preset?.needsKey ?? false);
  const enabled = connection.models.filter((model) => model.enabled).length;
  const label = preset?.label ?? connection.provider;
  const { tally, capStop, stop, noMore } = connection.cap;
  const shortMoney = (value: number) => `${connection.currency === 'USD' ? '$' : `${connection.currency} `}${value.toFixed(2)}`;
  return (
    <a className={`conn-row ${open ? 'on' : ''}`} href={`#/providers/${connection.id}`} aria-current={open ? 'true' : undefined}>
      <span className="row between"><strong>{connection.name}</strong><span className={`small nowrap ${problem ? 'error' : 'muted'}`}>{problem ?? 'Ready'}</span></span>
      <span className="row between small muted"><span>{label === connection.name ? '' : `${label} · `}{enabled} model{enabled === 1 ? '' : 's'}</span><span className="nowrap">{shortMoney(tally)} of {shortMoney(capStop)}</span></span>
      <span className="meter"><span className={stop ? 'stop' : noMore ? 'nomore' : ''} style={{ width: `${Math.min(100, (tally / (capStop || 1)) * 100)}%` }} /></span>
      {connection.allowances.length ? <span><span className="chip free">{connection.allowances.some((allowance) => allowance.counts.some((one) => !one.out)) ? 'Free usage left' : 'Free used up'}</span></span> : null}
    </a>
  );
}

function ConnectionBody({ connection, meta, label, noKey }: { connection: ConnectionView; meta: Meta | null; label: string; noKey: boolean }) {
  // Without a key there is nothing to list yet, so start where the key goes.
  const [tab, setTab] = useState<Tab>(noKey ? 'settings' : 'models');
  const [showArchive, setShowArchive] = useState(false);
  const action = useAction();
  const usage = connection.usage.current;
  const tabs: Array<[Tab, string]> = [['models', 'Models and prices'], ['free', `Free usage${connection.allowances.length ? ` ${connection.allowances.length}` : ''}`], ['usage', 'Usage'], ['settings', 'Settings']];
  return (
    <div className="conn-body">
      <div className="row between wrap">
        <h2>{connection.name}</h2>
        <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/connections/${connection.id}/test`))}>Test connection</button>
      </div>
      <div>
        <div className="subtabs" role="group" aria-label={`${connection.name} sections`}>
          {tabs.map(([id, title]) => <button key={id} className={tab === id ? 'on' : ''} aria-pressed={tab === id} onClick={() => setTab(id)}>{title}</button>)}
        </div>
      </div>
      {connection.movedHere ? <p className="notice small">This connection came with a move from another computer, where it reached a program on that computer. The connection came along; what the program served did not. Test it to see whether it answers here, and check under Models that each model is installed here too{connection.models.some((model) => model.decision) ? `, also the decision model${connection.models.filter((model) => model.decision).length === 1 ? '' : 's'} ${connection.models.filter((model) => model.decision).map((model) => model.model).join(', ')}` : ''}.</p> : null}
      {connection.lastTest ? (
        <p className={connection.lastTest.ok ? 'muted small' : 'error small'}>
          {connection.lastTest.ok ? 'Test passed' : 'Test failed'} {dateTime(connection.lastTest.at)}{connection.lastTest.message ? `: ${connection.lastTest.message}` : ''}
        </p>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}

      {tab === 'models' ? <Models connection={connection} /> : null}

      {tab === 'free' ? <Allowances connection={connection} /> : null}

      {tab === 'usage' ? (
        <>
          {usage ? <p className="small muted">Since {dateTime(usage.startedAt)}</p> : null}
          <CapBar connection={connection} />
          {usage ? <UsageViews usage={usage} currency={connection.currency} /> : null}
          <div className="row">
            <button className="btn" disabled={action.busy} onClick={() => { if (window.confirm('Start counting from zero? The count so far is kept in a list, and both caps stay as they are.')) void action.run(() => api('POST', `/connections/${connection.id}/archive`)); }}>Reset the count</button>
            {connection.usage.archived.length ? <button className="btn link" onClick={() => setShowArchive(!showArchive)}>{showArchive ? 'Hide' : 'Show'} {connection.usage.archived.length} earlier</button> : null}
          </div>
          {showArchive ? (
            <div className="scroll"><table className="table small">
              <thead><tr><th>Period</th><th>Calls</th><th>Counted by the app</th><th>Reported by the provider</th><th>Counted against caps</th></tr></thead>
              <tbody>
                {connection.usage.archived.map((cycle) => (
                  <tr key={cycle.cycleId}>
                    <td>{dateTime(cycle.startedAt)} to {cycle.archivedAt ? dateTime(cycle.archivedAt) : '-'}</td>
                    <td>{cycle.requests}</td>
                    <td>{money(cycle.app.cost, connection.currency)}</td>
                    <td>{money(cycle.provider.cost, connection.currency)} ({cycle.provider.requestsReported} reported)</td>
                    <td>{money(cycle.capTally, connection.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table></div>
          ) : null}
        </>
      ) : null}

      {tab === 'settings' && meta ? (
        <>
          <p className="small muted">{label} · {connection.effectiveBaseUrl ?? 'no base URL'} · tools: {connection.resolvedToolMode === 'native' ? 'native' : 'JSON in text'}</p>
          <ConnectionForm meta={meta} existing={connection} onDone={() => undefined} />
          <button className="btn danger" disabled={action.busy} onClick={() => { if (window.confirm(`Delete the connection "${connection.name}" and its stored key?`)) void action.run(() => api('DELETE', `/connections/${connection.id}`)); }}>Delete connection</button>
        </>
      ) : null}
    </div>
  );
}

export interface CapView {
  tally: number;
  capNoMore: number;
  capStop: number;
  noMore: boolean;
  stop: boolean;
}

export function CapBar({ connection }: { connection: { cap: CapView; currency: string } }) {
  const { tally, noMore, stop, capNoMore, capStop } = connection.cap;
  const scale = Math.max(capStop, tally) * 1.05 || 1;
  const state = stop ? 'stop' : noMore ? 'nomore' : 'fine';
  return (
    <div className="capbar-wrap">
      <div className="capbar" role="img" aria-label={`Spent ${money(tally)} of caps ${money(capNoMore)} and ${money(capStop)}`}>
        <div className={`fill ${state}`} style={{ width: `${Math.min(100, (tally / scale) * 100)}%` }} />
        <div className="mark" style={{ left: `${(capNoMore / scale) * 100}%` }} title="Soft cap" />
        <div className="mark stop" style={{ left: `${(capStop / scale) * 100}%` }} title="Hard cap" />
      </div>
      <div className="small">
        <strong>{money(tally, connection.currency)}</strong> spent · soft cap {money(capNoMore, connection.currency)} · hard cap {money(capStop, connection.currency)}
        {stop ? <span className="chip stop"> Hard cap reached</span> : noMore ? <span className="chip nomore"> Soft cap reached</span> : null}
      </div>
    </div>
  );
}

export function UsageViews({ usage, currency }: { usage: CycleUsage; currency: string }) {
  return (
    <>
    {usage.free.requests ? <p><span className="chip free">Free</span> {usage.free.requests} of {usage.requests} calls were made on free usage{usage.free.worth > 0 ? `, which would have cost ${money(usage.free.worth, currency)}` : ''}.</p> : null}
    <div className="two">
      <div className="panel">
        <div className="panel-title">Counted by the app {usage.app.estimated ? <span className="chip est">estimated</span> : null}</div>
        <div className="big">{money(usage.app.cost, currency)}</div>
        <div className="small muted">{tokens(usage.app.input)} in · {tokens(usage.app.output)} out · {usage.requests} request{usage.requests === 1 ? '' : 's'}{usage.inFlight ? ` · ${usage.inFlight} under way` : ''}</div>
        <div className="small muted">An estimate made while calls are under way.</div>
      </div>
      <div className="panel">
        <div className="panel-title">Reported by the provider</div>
        <div className="big">{money(usage.provider.cost, currency)}</div>
        <div className="small muted">
          {tokens(usage.provider.input)} in ({tokens(usage.provider.cached)} cached) · {tokens(usage.provider.output)} out · {usage.provider.requestsReported} of {usage.requests} request{usage.requests === 1 ? '' : 's'} reported
        </div>
        <div className="small muted">What came back with each answer. This is what counts once it is there. {usage.provider.requestsPending ? `${usage.provider.requestsPending} not reported yet; those count as the app estimated them.` : ''}</div>
      </div>
    </div>
    </>
  );
}

function Models({ connection }: { connection: ConnectionView }) {
  const [adding, setAdding] = useState(false);
  const [updates, setUpdates] = useState<any | null>(null);
  const action = useAction();
  const models = [...connection.models].sort((a, b) => Number(b.enabled) - Number(a.enabled) || a.model.localeCompare(b.model, undefined, { numeric: true }));

  return (
    <>
      {models.length ? (
        <div className="models">
          <div className="model-row head small muted"><span>Model</span><span>Input</span><span>Output</span><span /></div>
          {models.map((model) => <ModelRow key={model.model} connection={connection} model={model} />)}
        </div>
      ) : <p className="muted small">No models added yet.</p>}
      {connection.freeOffer?.models.length ? (
        <div className="notice small row between wrap">
          <span>{count(connection.freeOffer.models.length, 'model')} here cannot run yet. {connection.freeOffer.note}</span>
          <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/connections/${connection.id}/free-offer`))}>Use as free</button>
        </div>
      ) : connection.freeOffer ? <p className="small muted">{connection.freeOffer.note} <a href={connection.freeOffer.link} target="_blank" rel="noreferrer">See yours</a>, and change the number under Free usage.</p>
        : models.length ? <p className="small muted">Prices are in {connection.currency} per million tokens.</p> : null}
      <div className="row wrap">
        <button className={models.length ? 'btn' : 'btn primary'} onClick={() => setAdding(true)}>Add models</button>
        {models.length ? <button className="btn link" disabled={action.busy} onClick={() => action.run(async () => setUpdates(await api('GET', `/connections/${connection.id}/price-updates`)))}>Check for price updates</button> : null}
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      {updates ? <PriceUpdates connection={connection} updates={updates} onClose={() => setUpdates(null)} /> : null}
      {adding ? <AddModels connection={connection} onClose={() => setAdding(false)} /> : null}
    </>
  );
}

const RATE_FIELDS: Array<[string, string]> = [
  ['inputRate', 'Input'], ['outputRate', 'Output'], ['cachedInputRate', 'Cached input'], ['cacheWriteRate', 'Cache write'], ['maxOutputTokens', 'Max output tokens'],
];
const FAST_FIELDS: Array<[string, string]> = [['fastInputRate', 'Fast input'], ['fastOutputRate', 'Fast output']];

function ModelRow({ connection, model }: { connection: ConnectionView; model: ModelView }) {
  const [editing, setEditing] = useState(false);
  const fields: Array<[string, string]> = [...(model.unit ? [['unitRate', `For a ${model.unit}`] as [string, string]] : []), ...RATE_FIELDS, ...(model.fastPossible ? FAST_FIELDS : [])];
  const now: Record<string, unknown> = { ...model, fastInputRate: model.fastRates?.input, fastOutputRate: model.fastRates?.output };
  const initial = (): Record<string, string> => Object.fromEntries(fields.map(([key]) => [key, String(now[key] ?? '')]));
  const [draft, setDraft] = useState(initial);
  const action = useAction();
  const before = initial();
  const changed = Object.keys(draft).filter((key) => draft[key] !== before[key]);
  const put = (body: Record<string, unknown>) => api('PUT', `/connections/${connection.id}/models`, { model: model.model, ...body });
  const save = () => action.run(async () => {
    await put(Object.fromEntries(changed.map((key) => [key, draft[key] === '' ? null : Number(draft[key])])));
    setEditing(false);
  });
  const price = (rate: number | null) => (rate === null ? '-' : `${connection.currency === 'USD' ? '$' : ''}${rate}`);
  const source = model.rateSource === 'catalog' ? `Prices from catalog ${model.catalogVersion ?? ''}` : model.rateSource === 'manual' ? `Prices set by hand ${model.effectiveDate ?? ''}` : 'No price source';
  return (
    <div className={`model ${model.enabled ? '' : 'off'}`}>
      <div className="model-row">
        <span><a href={modelLink(model.model)} title="Your history with it"><code>{model.model}</code></a>{model.enabled ? null : <span className="small muted"> off</span>}{model.enabled && !model.runnable ? <span className="error small"> needs a price to run</span> : null} {model.kinds.filter((kind) => kind !== 'full').map((kind) => <span key={kind} className="chip">{MODEL_KINDS[kind]}</span>)} <FreeChip free={model.free} /> <Retiring facts={model.facts} /></span>
        {model.unitRate !== null && model.unit ? <span className="unit-price">{price(model.unitRate)} a {model.unit}</span> : <><span>{price(model.inputRate)}</span>
        <span>{price(model.outputRate)}</span></>}
        <button className="btn link small" aria-expanded={editing} aria-label={`${editing ? 'Close' : 'Edit'} ${model.model}`} onClick={() => { setDraft(initial()); setEditing(!editing); }}>{editing ? 'Close' : 'Edit'}</button>
      </div>
      {editing ? (
        <div className="panel">
          {factsLine(model.facts, model) ? <p className="small">{factsLine(model.facts, { maxOutputTokens: model.maxOutputTokens, speed: model.speed })}</p> : null}
          <div className="fields rates">
            {fields.map(([key, title]) => <label key={key}>{title}<input inputMode="decimal" value={draft[key]} placeholder="not set" onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
          </div>
          <div className="fields"><label>What it is for<select value={model.decision ? 'decision' : model.kinds[0]} disabled={action.busy || model.decision} onChange={(event) => action.run(() => put({ kind: event.target.value }))}>{Object.entries(MODEL_KINDS).filter(([kind]) => kind !== 'decision' || model.decision).map(([kind, title]) => <option key={kind} value={kind}>{title}</option>)}</select>
            <Hint about="what a model is for">Taken from its name. Full is an ordinary model that reads, writes and uses tools. Agents of the others only stand by: image, speech, transcription and document models each do their one thing when the team asks. The app has no use yet for video, music and other models.</Hint></label></div>
          <label className="check small"><input type="checkbox" checked={model.decision} disabled={action.busy} onChange={(event) => action.run(() => put({ decision: event.target.checked }))} /> A decision model: it answers a question from fixed options, with a probability for each</label>
          {model.decision ? <label className="check small"><input type="checkbox" checked={model.writes} disabled={action.busy} onChange={(event) => action.run(() => put({ writes: event.target.checked }))} /> It is an ordinary model as well, so an agent of it can do either</label> : null}
          {model.decision ? <p className="small muted">It can be asked by a run, be a voting teammate, or lead an agent, as chosen on New run and on the agent. It is billed for what it reads and nothing for its answers, so only <strong>Input</strong> counts. Prices for OpenAI's and Google's come with the app.{connection.decisionForm ? '' : <strong> This connection has not been told how its decision models are asked. Choose it under Settings, More settings.</strong>}</p> : null}
          <div className="row wrap">
            <button className="btn primary" disabled={action.busy || !changed.length} onClick={save}>Save</button>
            <button className="btn" disabled={action.busy} onClick={() => action.run(() => put({ enabled: !model.enabled }))}>{model.enabled ? 'Turn off' : 'Turn on'}</button>
            <button className="btn danger" disabled={action.busy} onClick={() => action.run(() => api('POST', `/connections/${connection.id}/models/remove`, { model: model.model }))}>Remove</button>
            <span className="small muted">{source}</span>
          </div>
        </div>
      ) : null}
      {action.error ? <p className="error small">{action.error}</p> : null}
    </div>
  );
}

function PriceUpdates({ connection, updates, onClose }: { connection: ConnectionView; updates: any; onClose: () => void }) {
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(updates.candidates.filter((candidate: any) => !candidate.manualOverride).map((candidate: any) => candidate.model)));
  const action = useAction();
  const rate = (value: number | null) => (value === null || value === undefined ? '-' : String(value));
  return (
    <div className="panel">
      <div className="row between">
        <div className="panel-title">Price updates from {updates.catalog.origin}, version {updates.catalog.version}</div>
        <button className="btn link" onClick={onClose}>Close</button>
      </div>
      {updates.candidates.length === 0 ? <p className="small muted">Rates already match the catalog for every model it lists.</p> : (
        <>
          <div className="scroll"><table className="table small">
            <thead><tr><th></th><th>Model</th><th>Current in / out / cached / cache write</th><th>Catalog in / out / cached / cache write</th><th>Note</th></tr></thead>
            <tbody>
              {updates.candidates.map((candidate: any) => (
                <tr key={candidate.model}>
                  <td><input type="checkbox" checked={chosen.has(candidate.model)} onChange={(event) => { const next = new Set(chosen); if (event.target.checked) next.add(candidate.model); else next.delete(candidate.model); setChosen(next); }} /></td>
                  <td><code>{candidate.model}</code>{candidate.manualOverride ? <span className="chip est"> manual override</span> : null}</td>
                  <td>{rate(candidate.current.input)} / {rate(candidate.current.output)} / {rate(candidate.current.cachedInput)} / {rate(candidate.current.cacheWrite)}</td>
                  <td>{rate(candidate.catalog.input)} / {rate(candidate.catalog.output)} / {rate(candidate.catalog.cachedInput)} / {rate(candidate.catalog.cacheWrite)}</td>
                  <td className="muted">{candidate.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table></div>
          <p className="small muted">Manual overrides are left unticked so they are kept unless you choose to replace them. Requests already sent keep the rates they were sent with.</p>
          {action.error ? <p className="error">{action.error}</p> : null}
          <button className="btn primary" disabled={chosen.size === 0 || action.busy} onClick={() => action.run(async () => { await api('POST', `/connections/${connection.id}/price-updates`, { models: [...chosen] }); onClose(); })}>Apply {chosen.size} selected</button>
        </>
      )}
      {updates.unmatched.length ? <p className="small muted">Not in the catalog: {updates.unmatched.join(', ')}.</p> : null}
    </div>
  );
}

function CatalogSettings({ url }: { url: string }) {
  const [value, setValue] = useState(url);
  const action = useAction();
  return (
    <div>
      <h3>Price catalog</h3>
      <p className="small muted">Check for price updates reads a versioned price catalog. With no URL it uses the one bundled with the app; set an https URL to use a maintained one. Prices are only ever applied when you choose to.</p>
      <div className="row">
        <input className="grow" value={value} placeholder="https://… (optional)" onChange={(event) => setValue(event.target.value)} />
        <button className="btn" disabled={action.busy || value === url} onClick={() => action.run(() => api('PUT', '/settings', { catalogUrl: value }))}>Save</button>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}
