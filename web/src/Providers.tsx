import { useEffect, useState } from 'react';
import { api, dateTime, money, tokens, useAction, useLive } from './api';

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
  runnable: boolean;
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
  cap: CapView;
  usage: { current: CycleUsage | null; archived: CycleUsage[] };
  refresh: { fetched_at: number; supported: number; scope: string | null; data: string | null } | null;
  models: ModelView[];
}

export function Providers() {
  const meta = useLive<Meta>('/meta', ['providers']);
  const connections = useLive<ConnectionView[]>('/connections', ['providers', 'usage']);
  const [adding, setAdding] = useState(false);

  return (
    <section>
      <div className="row between">
        <h1>Providers</h1>
        <button className="btn primary" onClick={() => setAdding(true)}>Add connection</button>
      </div>
      <p className="muted">
        A connection is one account or endpoint. Limits, usage and archives are kept per connection, and each connection has its own rates by model.
        Credentials are stored on this computer in <code>{meta.data?.dataDir ?? '…'}</code> and are never sent to the browser.
      </p>
      {adding && meta.data ? <ConnectionForm meta={meta.data} onDone={() => setAdding(false)} /> : null}
      {connections.error ? <p className="error">{connections.error}</p> : null}
      {connections.data?.length === 0 && !adding ? <div className="empty">No connections yet. Add a managed provider or a local runtime to begin.</div> : null}
      {connections.data?.map((connection) => <ConnectionCard key={connection.id} connection={connection} meta={meta.data} />)}
      {meta.data ? <CatalogSettings url={meta.data.catalogUrl} /> : null}
    </section>
  );
}

function ConnectionForm({ meta, existing, onDone }: { meta: Meta; existing?: ConnectionView; onDone: () => void }) {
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
    };
    if (apiKey.trim()) body.apiKey = apiKey.trim();
    if (existing) await api('PATCH', `/connections/${existing.id}`, body);
    else await api('POST', '/connections', body);
    onDone();
  });

  return (
    <div className="card form">
      <h2>{existing ? `Edit ${existing.name}` : 'New connection'}</h2>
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
        <label className="wide">Base URL {preset.needsBaseUrl ? '' : <span className="muted">(optional; default {preset.defaultBaseUrl})</span>}
          <input value={baseUrl} placeholder={preset.defaultBaseUrl ?? 'https://…/v1'} onChange={(event) => setBaseUrl(event.target.value)} />
        </label>
        <label className="wide">API key {existing?.hasKey ? <span className="muted">(a key is stored; leave empty to keep it)</span> : preset.needsKey ? '' : <span className="muted">(optional)</span>}
          <input type="password" autoComplete="off" value={apiKey} placeholder="Stored on this computer only. $NAME reads an environment variable." onChange={(event) => setApiKey(event.target.value)} />
        </label>
        <label>Type
          <select value={kind} onChange={(event) => setKind(event.target.value)}>
            <option value="managed">Managed (billed)</option>
            <option value="local">Local</option>
          </select>
        </label>
        <label>Requests at once
          <input type="number" min={1} max={16} value={maxConcurrent} onChange={(event) => setMaxConcurrent(event.target.value)} />
        </label>
        <label>Tool calling
          <select value={toolMode} onChange={(event) => setToolMode(event.target.value)}>
            <option value="auto">Auto</option>
            <option value="native">Native function calling</option>
            <option value="promptJson">JSON in text (for models without tool support)</option>
          </select>
        </label>
        <label>No More Requests cap ($)
          <input type="number" min={0} step="0.01" value={capNoMore} onChange={(event) => setCapNoMore(event.target.value)} />
        </label>
        <label>Stop Now cap ($)
          <input type="number" min={0} step="0.01" value={capStop} onChange={(event) => setCapStop(event.target.value)} />
        </label>
      </div>
      <p className="muted small">
        At the first cap no new calls or retries are sent on this connection; calls already in flight finish. At the second, in-flight calls are also canceled.
        A provider may still bill work it had accepted, and live counts are estimates until the provider reports.
      </p>
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy} onClick={save}>Save</button>
        <button className="btn" onClick={onDone}>Cancel</button>
      </div>
    </div>
  );
}

function ConnectionCard({ connection, meta }: { connection: ConnectionView; meta: Meta | null }) {
  const [editing, setEditing] = useState(false);
  const [showArchive, setShowArchive] = useState(false);
  const action = useAction();
  const usage = connection.usage.current;
  const label = meta?.presets.find((preset) => preset.provider === connection.provider)?.label ?? connection.provider;
  const refreshData = connection.refresh?.data ? safeParse(connection.refresh.data) : null;

  if (editing && meta) return <ConnectionForm meta={meta} existing={connection} onDone={() => setEditing(false)} />;

  return (
    <div className="card">
      <div className="row between">
        <div>
          <h2>{connection.name}</h2>
          <div className="muted small">
            {label} · {connection.kind} · {connection.effectiveBaseUrl ?? 'no base URL'} · {connection.maxConcurrent} request{connection.maxConcurrent === 1 ? '' : 's'} at once · tools: {connection.resolvedToolMode === 'native' ? 'native' : 'JSON in text'}
            {' · '}{connection.hasKey ? 'key stored' : 'no key'}
          </div>
        </div>
        <div className="row">
          <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/connections/${connection.id}/test`))}>Test</button>
          <button className="btn" onClick={() => setEditing(true)}>Edit</button>
          <button className="btn danger" onClick={() => { if (window.confirm(`Delete the connection "${connection.name}" and its stored key?`)) void action.run(() => api('DELETE', `/connections/${connection.id}`)); }}>Delete</button>
        </div>
      </div>
      {connection.lastTest ? (
        <p className={connection.lastTest.ok ? 'ok small' : 'error small'}>
          {connection.lastTest.ok ? 'Connection test passed' : 'Connection test failed'}: {connection.lastTest.message} <span className="muted">({dateTime(connection.lastTest.at)})</span>
        </p>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}

      <h3>Usage this cycle {usage ? <span className="muted small">since {dateTime(usage.startedAt)}</span> : null}</h3>
      <CapBar connection={connection} />
      {usage ? <UsageViews usage={usage} currency={connection.currency} /> : null}
      <div className="row">
        <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('POST', `/connections/${connection.id}/refresh-usage`))}>Refresh Usage</button>
        <button className="btn" disabled={action.busy} onClick={() => { if (window.confirm('Archive the current tally and start a new one at zero? Both caps stay as they are.')) void action.run(() => api('POST', `/connections/${connection.id}/archive`)); }}>Archive &amp; Reset</button>
        {connection.usage.archived.length ? <button className="btn link" onClick={() => setShowArchive(!showArchive)}>{showArchive ? 'Hide' : 'Show'} {connection.usage.archived.length} archived</button> : null}
      </div>
      {connection.refresh ? (
        <p className="small muted">
          Last refresh {dateTime(connection.refresh.fetched_at)}: {String(refreshData?.message ?? '')}
          {connection.refresh.scope ? <> Scope: {connection.refresh.scope}.</> : null}
          {typeof refreshData?.availableBalance === 'number' ? <> Available balance {money(refreshData.availableBalance)}.</> : null}
        </p>
      ) : null}
      {showArchive ? (
        <table className="table small">
          <thead><tr><th>Cycle</th><th>Requests</th><th>App tally</th><th>Provider-reported</th><th>Counted against caps</th></tr></thead>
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
        </table>
      ) : null}

      <Models connection={connection} />
    </div>
  );
}

function safeParse(text: string): Record<string, any> | null {
  try { return JSON.parse(text); } catch { return null; }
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
      <div className="capbar" role="img" aria-label={`Tally ${money(tally)} of caps ${money(capNoMore)} and ${money(capStop)}`}>
        <div className={`fill ${state}`} style={{ width: `${Math.min(100, (tally / scale) * 100)}%` }} />
        <div className="mark" style={{ left: `${(capNoMore / scale) * 100}%` }} title="No More Requests" />
        <div className="mark stop" style={{ left: `${(capStop / scale) * 100}%` }} title="Stop Now" />
      </div>
      <div className="small">
        <strong>{money(tally, connection.currency)}</strong> counted against caps · No More Requests at {money(capNoMore, connection.currency)} · Stop Now at {money(capStop, connection.currency)}
        {stop ? <span className="chip stop"> Stop Now reached</span> : noMore ? <span className="chip nomore"> No More Requests reached</span> : null}
      </div>
    </div>
  );
}

export function UsageViews({ usage, currency }: { usage: CycleUsage; currency: string }) {
  return (
    <div className="two">
      <div className="panel">
        <div className="panel-title">App tally {usage.app.estimated ? <span className="chip est">estimated</span> : null}</div>
        <div className="big">{money(usage.app.cost, currency)}</div>
        <div className="small muted">{tokens(usage.app.input)} in · {tokens(usage.app.output)} out · {usage.requests} request{usage.requests === 1 ? '' : 's'}{usage.inFlight ? ` · ${usage.inFlight} in flight` : ''}</div>
        <div className="small muted">Counted by this app: input at dispatch, output while streaming.</div>
      </div>
      <div className="panel">
        <div className="panel-title">Provider-reported usage</div>
        <div className="big">{money(usage.provider.cost, currency)}</div>
        <div className="small muted">
          {tokens(usage.provider.input)} in ({tokens(usage.provider.cached)} cached) · {tokens(usage.provider.output)} out · {usage.provider.requestsReported} of {usage.requests} request{usage.requests === 1 ? '' : 's'} reported
        </div>
        <div className="small muted">From usage returned with each response. {usage.provider.requestsPending ? `${usage.provider.requestsPending} not reported yet; those count at the app tally.` : ''}</div>
      </div>
    </div>
  );
}

function Models({ connection }: { connection: ConnectionView }) {
  const [available, setAvailable] = useState<string[] | null>(null);
  const [custom, setCustom] = useState('');
  const [updates, setUpdates] = useState<any | null>(null);
  const action = useAction();
  const added = new Set(connection.models.map((model) => model.model));

  const add = (model: string) => action.run(async () => {
    await api('PUT', `/connections/${connection.id}/models`, { model });
    setCustom('');
  });

  return (
    <>
      <div className="row between">
        <h3>Models and rates <span className="muted small">per 1M tokens, {connection.currency}</span></h3>
        <div className="row">
          <button className="btn" disabled={action.busy} onClick={() => action.run(async () => setAvailable((await api('GET', `/connections/${connection.id}/available-models`)).models))}>List available models</button>
          <button className="btn" disabled={action.busy} onClick={() => action.run(async () => setUpdates(await api('GET', `/connections/${connection.id}/price-updates`)))}>Check for Price Updates</button>
        </div>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      {connection.models.length === 0 ? <p className="muted small">No models added yet. List the provider's models, or type a model id below.</p> : (
        <table className="table small rates">
          <thead>
            <tr><th>Model</th><th>Input</th><th>Output</th><th>Cached input</th><th>Cache write</th><th>Max output tokens</th><th>Source</th><th></th></tr>
          </thead>
          <tbody>
            {connection.models.map((model) => <ModelRow key={model.model} connection={connection} model={model} />)}
          </tbody>
        </table>
      )}
      {updates ? <PriceUpdates connection={connection} updates={updates} onClose={() => setUpdates(null)} /> : null}
      <div className="row wrap">
        <input className="grow" value={custom} placeholder="Model id, e.g. claude-sonnet-5-6" onChange={(event) => setCustom(event.target.value)} onKeyDown={(event) => { if (event.key === 'Enter' && custom.trim()) void add(custom.trim()); }} />
        <button className="btn" disabled={!custom.trim() || action.busy} onClick={() => add(custom.trim())}>Add model</button>
      </div>
      {available ? (
        <div className="picker">
          {available.length === 0 ? <span className="muted small">The provider returned no models.</span> : null}
          {available.filter((model) => !added.has(model)).map((model) => <button key={model} className="btn chipbtn" onClick={() => add(model)}>+ {model}</button>)}
        </div>
      ) : null}
    </>
  );
}

function ModelRow({ connection, model }: { connection: ConnectionView; model: ModelView }) {
  const initial = () => ({
    inputRate: model.inputRate ?? '',
    outputRate: model.outputRate ?? '',
    cachedInputRate: model.cachedInputRate ?? '',
    cacheWriteRate: model.cacheWriteRate ?? '',
    maxOutputTokens: model.maxOutputTokens ?? '',
  });
  const [draft, setDraft] = useState<Record<string, string | number>>(initial);
  const action = useAction();
  useEffect(() => { setDraft(initial()); }, [model.inputRate, model.outputRate, model.cachedInputRate, model.cacheWriteRate, model.maxOutputTokens]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial());
  const field = (key: string) => (
    <input className="rate" inputMode="decimal" value={draft[key]} placeholder="-" onChange={(event) => setDraft({ ...draft, [key]: event.target.value })} />
  );
  const save = () => action.run(async () => {
    const before = initial() as Record<string, string | number>;
    const body: Record<string, unknown> = { model: model.model };
    for (const key of Object.keys(draft)) if (String(draft[key]) !== String(before[key])) body[key] = draft[key] === '' ? null : Number(draft[key]);
    await api('PUT', `/connections/${connection.id}/models`, body);
  });
  return (
    <tr className={model.enabled ? '' : 'off'}>
      <td>
        <code>{model.model}</code>
        {!model.runnable ? <div className="error small">Needs input and output rates before it can run.</div> : null}
        {action.error ? <div className="error small">{action.error}</div> : null}
      </td>
      <td>{field('inputRate')}</td>
      <td>{field('outputRate')}</td>
      <td>{field('cachedInputRate')}</td>
      <td>{field('cacheWriteRate')}</td>
      <td>{field('maxOutputTokens')}</td>
      <td className="muted">{model.rateSource === 'catalog' ? `catalog ${model.catalogVersion ?? ''}` : model.rateSource === 'manual' ? `manual, ${model.effectiveDate ?? ''}` : model.rateSource ?? 'not set'}</td>
      <td className="nowrap">
        {dirty ? <button className="btn primary" disabled={action.busy} onClick={save}>Save</button> : null}
        <button className="btn link" onClick={() => action.run(() => api('PUT', `/connections/${connection.id}/models`, { model: model.model, enabled: !model.enabled }))}>{model.enabled ? 'Disable' : 'Enable'}</button>
        <button className="btn link" onClick={() => action.run(() => api('POST', `/connections/${connection.id}/models/remove`, { model: model.model }))}>Remove</button>
      </td>
    </tr>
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
          <table className="table small">
            <thead><tr><th></th><th>Model</th><th>Current in / out / cached</th><th>Catalog in / out / cached</th><th>Note</th></tr></thead>
            <tbody>
              {updates.candidates.map((candidate: any) => (
                <tr key={candidate.model}>
                  <td><input type="checkbox" checked={chosen.has(candidate.model)} onChange={(event) => { const next = new Set(chosen); if (event.target.checked) next.add(candidate.model); else next.delete(candidate.model); setChosen(next); }} /></td>
                  <td><code>{candidate.model}</code>{candidate.manualOverride ? <span className="chip est"> manual override</span> : null}</td>
                  <td>{rate(candidate.current.input)} / {rate(candidate.current.output)} / {rate(candidate.current.cachedInput)}</td>
                  <td>{rate(candidate.catalog.input)} / {rate(candidate.catalog.output)} / {rate(candidate.catalog.cachedInput)}</td>
                  <td className="muted">{candidate.note ?? ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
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
    <div className="card">
      <h3>Rate catalog</h3>
      <p className="small muted">Check for Price Updates reads a versioned rate catalog. With no URL it uses the one bundled with the app; set an https URL to use a maintained one. Prices are only ever applied when you choose to.</p>
      <div className="row">
        <input className="grow" value={value} placeholder="https://… (optional)" onChange={(event) => setValue(event.target.value)} />
        <button className="btn" disabled={action.busy || value === url} onClick={() => action.run(() => api('PUT', '/settings', { catalogUrl: value }))}>Save</button>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}
