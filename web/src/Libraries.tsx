import { useState } from 'react';
import { api, useAction, useLive } from './api';
import { MachinePackSettings } from './MachinePacks';
import { useHost } from './session';

type Language = 'javascript' | 'python';

export interface LibrariesState {
  items: Array<{ language: Language; name: string; version: string | null; builtIn: boolean; have: string | null; error: string | null }>;
  packs: Array<{ key: string; title: string; about: string; javascript: string[]; python: string[]; on: boolean }>;
  python: { have: string | null; language: string | null; newer: boolean; error: string | null };
  /** How many things on the list are not here, Python itself included. */
  missing: number;
  bytes: number;
  fetching: { done: number; total: number; what: string } | null;
  dir: string;
}

const SECTIONS: Array<[Language, string]> = [['javascript', 'JavaScript'], ['python', 'Python']];

/** The libraries agents' programs can use. */
export function LibrarySettings({ canRun }: { canRun: boolean }) {
  const host = useHost();
  const { data } = useLive<LibrariesState>('/libraries', ['libraries']);
  const action = useAction();
  const [language, setLanguage] = useState<Language>('javascript');
  const [name, setName] = useState('');
  const [version, setVersion] = useState('');
  if (!data) return null;
  const { fetching, python } = data;
  const busy = action.busy || fetching !== null;
  const errors = [...(python.error ? [{ name: 'Python', error: python.error }] : []), ...data.items.flatMap((item) => (item.error ? [{ name: item.name, error: item.error }] : []))];
  return (
    <section className="library-settings">
      <h2>Libraries for agents' code</h2>
      <p>Agents can run programs, but never download anything. They can use the libraries in the packs you take, once you have fetched them. All packs together take about 850 MB of disk.{canRun ? '' : ` Running code needs Edge or Chrome, and neither was found on ${host}.`}</p>
      <div className="row wrap">
        <button className="btn primary" disabled={busy || data.missing === 0} onClick={() => action.run(() => api('POST', '/libraries/fetch'))}>{data.missing ? `Fetch what is missing (${data.missing})` : 'Everything is fetched'}</button>
        <button className="btn" disabled={busy || data.bytes === 0} onClick={() => action.run(() => api('POST', '/libraries/fetch', { newer: true }))}>Get newer versions</button>
        <span className="small muted">{fetching ? <span role="status">Fetching {fetching.what}… {fetching.done} of {fetching.total}</span> : data.bytes ? `${Math.round(data.bytes / 1e6)} MB on ${host}` : null}</span>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      {errors.length ? <ul className="plain error">{errors.map((entry) => <li key={entry.name}><strong>{entry.name}</strong>: {entry.error}</li>)}</ul> : null}

      <ul className="packs">
        {data.packs.map((pack) => {
          const names = [...pack.javascript, ...pack.python];
          const have = data.items.filter((item) => item.have && names.includes(item.name)).length;
          return (
            <li key={pack.key}>
              <label className="check"><input type="checkbox" checked={pack.on} disabled={busy} onChange={(event) => action.run(() => api('POST', '/libraries/pack', { key: pack.key, on: event.target.checked }))} /> <strong>{pack.title}</strong></label>
              <p className="small">{pack.about}</p>
              <p className="small muted">{pack.javascript.length} for JavaScript, {pack.python.length} for Python{pack.on && have ? `, ${have} fetched` : ''}</p>
            </li>
          );
        })}
      </ul>

      <div className="halves">
        {SECTIONS.map(([id, title]) => (
          <details key={id} className="library-list">
            <summary><strong>{title}</strong> <span className="small muted">{data.items.filter((item) => item.language === id).length} libraries, {id === 'javascript' ? 'runs without fetching anything' : python.have ? `${python.language}${python.newer ? ', a newer one can be fetched' : ''}` : 'not fetched yet'}</span></summary>
            <ul className="libraries">
              {data.items.filter((item) => item.language === id).map((item) => (
                <li key={item.name}>
                  <span className="grow"><strong>{item.name}</strong> <span className="small muted">{item.have ?? `${item.version ? `${item.version}, ` : ''}not fetched`}</span></span>
                  <button className="btn link small" disabled={busy} aria-label={`Take ${item.name} off the list`} onClick={() => action.run(() => api('POST', '/libraries/remove', { language: item.language, name: item.name }))}>Remove</button>
                </li>
              ))}
            </ul>
          </details>
        ))}
      </div>

      <h3>Add a library</h3>
      <form className="row wrap add-library" onSubmit={(event) => {
        event.preventDefault();
        void action.run(async () => { await api('POST', '/libraries', { language, name, version }); setName(''); setVersion(''); });
      }}>
        <label>Language
          <select value={language} onChange={(event) => setLanguage(event.target.value as Language)}>{SECTIONS.map(([id, title]) => <option key={id} value={id}>{title}</option>)}</select>
        </label>
        <label>Name on {language === 'python' ? 'PyPI' : 'npm'}<input value={name} maxLength={214} spellCheck={false} onChange={(event) => setName(event.target.value)} /></label>
        <label>Version<input value={version} maxLength={60} placeholder="chosen for you" spellCheck={false} onChange={(event) => setVersion(event.target.value)} /></label>
        <button className="btn" disabled={busy || !name.trim()}>Add to the list</button>
      </form>
      <p className="small muted">Check the spelling: anyone can publish under a name that looks like a well-known one. Versions less than a week old are skipped unless you name one. Libraries come from npm, PyPI and Pyodide, are compared with the published checksums, and nothing in them runs while they are fetched. Python libraries must be written in Python alone or be built for Pyodide. A run that is going keeps its own list, so agents hear of new ones on the next run.</p>
      <MachinePackSettings />
    </section>
  );
}
