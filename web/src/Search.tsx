import { useEffect, useState } from 'react';
import { api, day, useAction, useLive } from './api';
import { Hint, Segments } from './ui';

interface State {
  model: { connectionId: string; model: string } | null;
  models: Array<{ connectionId: string; connection: string; model: string; local: boolean; runnable: boolean }>;
  busy: { done: number; total: number } | null;
  error: string | null;
  /** Texts the model has not read yet. */
  unread: number;
}
type Kind = 'run' | 'handoff' | 'post' | 'global' | 'diary' | 'note';
interface Found { kind: Kind; title: string; text: string; link: string; at: number; by: string | null; alike: number | null }

const KINDS: Record<Kind, string> = { run: 'Runs', handoff: 'Handoffs', post: 'Posts', global: 'Global boards', diary: 'Diaries', note: 'Your notes' };

/** One box for everything that runs left behind. */
export function Search() {
  const { data: state } = useLive<State>('/search/state', ['search', 'providers', 'history']);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ found: Found[]; meaning: boolean; note: string | null } | null>(null);
  const [kind, setKind] = useState<Kind | ''>('');
  const searching = useAction();
  const action = useAction();
  const go = () => searching.run(async () => { setKind(''); setResult(await api('GET', `/search?q=${encodeURIComponent(query)}`)); });
  // New runs leave new texts. They are read when somebody comes to search.
  const stale = !!state?.model && state.unread > 0 && !state.busy && !state.error;
  useEffect(() => { if (stale) void api('POST', '/search/read').catch(() => undefined); }, [stale]);
  const chosen = state?.model ? JSON.stringify(state.model) : '';
  const current = state?.models.find((one) => JSON.stringify({ connectionId: one.connectionId, model: one.model }) === chosen);
  const found = (result?.found ?? []).filter((one) => !kind || one.kind === kind);
  const kinds = (Object.keys(KINDS) as Kind[]).filter((one) => result?.found.some((entry) => entry.kind === one));

  return (
    <section className="fit">
      <div className="page-top">
        <h1>Search</h1>
        <form className="row" onSubmit={(event) => { event.preventDefault(); if (query.trim()) void go(); }}>
          <input type="search" className="grow" autoFocus aria-label="Search everything" placeholder={state?.model ? 'What are you looking for? Describe it in your own words' : 'Words in runs, handoffs, posts, global boards, diaries and your notes'} value={query} onChange={(event) => setQuery(event.target.value)} />
          <button className="btn primary" disabled={searching.busy || !query.trim()}>{searching.busy ? 'Searching…' : 'Search'}</button>
        </form>
        {state ? (
          <div className="fields search-by">
            <label>Search by meaning with
              <select value={chosen} disabled={action.busy || !!state.busy} onChange={(event) => action.run(() => api('PUT', '/search/model', { model: event.target.value ? JSON.parse(event.target.value) : null }))}>
                <option value="">Nothing, only by words</option>
                {state.models.map((one) => <option key={`${one.connectionId} ${one.model}`} value={JSON.stringify({ connectionId: one.connectionId, model: one.model })} disabled={!one.runnable}>{one.model} on {one.connection}{one.local ? '' : ', online'}</option>)}
              </select>
              <Hint about="searching by meaning">An embedding model finds texts that mean something alike, also when they use other words. Add one under Providers, best on Ollama, such as nomic-embed-text or embeddinggemma. Everything that can be found is sent to it once, including diaries, your notes and posts, so choose one on your own computer. Agents never see any of this.</Hint>
            </label>
          </div>
        ) : null}
        {current && !current.local ? <p className="small warn">This model is online, so posts, diaries and your notes are sent to {current.connection}.</p> : null}
        {state?.busy ? <p className="small muted" role="status">Reading what is new: {state.busy.done} of {state.busy.total}</p> : null}
        {state?.error ? <p className="small error">{state.error} <button className="btn link small" onClick={() => action.run(() => api('POST', '/search/read'))}>Try again</button></p> : null}
        {searching.error ?? action.error ? <p className="error">{searching.error ?? action.error}</p> : null}
        {result?.note ? <p className="small warn">{result.note}</p> : null}
        {kinds.length > 1 ? <Segments label="Kind" at={kind} onPick={setKind} items={[['', `All ${result!.found.length}`], ...kinds.map((one): [Kind, string] => [one, `${KINDS[one]} ${result!.found.filter((entry) => entry.kind === one).length}`])]} /> : null}
      </div>
      {result ? (
        <div className="pane">
          {found.length ? (
            <ul className="list">{found.map((one, index) => (
              <li key={index} className="list-row found-row">
                <div><a className="list-name" href={`#${one.link}`}>{one.title}</a><p className="small two-lines">{one.text}</p></div>
                <span className="small muted">{one.by ?? ''}</span>
                <span className="small muted num">{day(one.at)}{one.alike === null ? '' : <><br />{Math.round(one.alike * 100)}% alike</>}</span>
              </li>
            ))}</ul>
          ) : <p className="muted">Nothing was found{state?.model ? '' : ' with all of these words'}.</p>}
        </div>
      ) : null}
    </section>
  );
}
