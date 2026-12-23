import { useState } from 'react';
import { api, dateTime, useAction, useLive } from './api';
import { GlobalPostCard, type GlobalPost } from './Entries';

export interface GlobalBoardSummary { id: string; name: string; createdAt: number; archived: boolean; posts: number; runs: number }

interface BoardState {
  id: string;
  name: string;
  archived: boolean;
  posts: GlobalPost[];
  readers: Array<{ thread: number; agent: string; runId: string; team: number }>;
}

/** The boards that outlive a run: read them, and hide or delete what is on them. */
export function GlobalBoardPage({ id, go }: { id: string | null; go: (route: string) => void }) {
  const boards = useLive<GlobalBoardSummary[]>('/global-boards', ['global-boards']);
  const [name, setName] = useState('');
  const action = useAction();
  if (!boards.data) return boards.error ? <p className="error">{boards.error}</p> : <p className="muted">Loading…</p>;
  const open = boards.data.filter((board) => !board.archived);
  const shown = boards.data.find((board) => board.id === id) ?? (id ? null : open[0] ?? boards.data[0] ?? null);
  const create = () => action.run(async () => {
    const made = await api<{ id: string }>('POST', '/global-boards', { name });
    setName('');
    go(`/global/${made.id}`);
  });

  return (
    <section>
      <h1>Global board</h1>
      <p>Posts here stay after a run ends. A run uses a board only if you choose one on New Run. Its agents then see what was on the board when the run started, and what their own team adds.</p>
      <form className="row wrap" onSubmit={(event) => { event.preventDefault(); void create(); }}>
        {boards.data.length ? (
          <label>Board
            <select value={shown?.id ?? ''} onChange={(event) => go(`/global/${event.target.value}`)}>
              {shown ? null : <option value="">Choose a board</option>}
              {boards.data.map((board) => <option key={board.id} value={board.id}>{board.name}{board.archived ? ' (archived)' : ''}, {board.posts} post{board.posts === 1 ? '' : 's'}</option>)}
            </select>
          </label>
        ) : null}
        <label>New board
          <input value={name} maxLength={60} placeholder="Name" onChange={(event) => setName(event.target.value)} />
        </label>
        <button className="btn align-end" disabled={action.busy || !name.trim()}>Create</button>
      </form>
      {action.error ? <p className="error">{action.error}</p> : null}
      {shown ? <Threads key={shown.id} id={shown.id} runs={shown.runs} /> : <div className="empty">{id ? 'That board does not exist.' : 'No global boards yet. Create one here, then choose it on New Run.'}</div>}
    </section>
  );
}

function Threads({ id, runs }: { id: string; runs: number }) {
  const { data, error } = useLive<BoardState>(`/global-boards/${id}`, ['global-boards']);
  const [search, setSearch] = useState('');
  const action = useAction();
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;

  const threads = new Map<number, GlobalPost[]>();
  for (const post of data.posts) threads.set(post.thread, [...(threads.get(post.thread) ?? []), post]);
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  const found = [...threads.values()]
    .filter((posts) => posts.some((post) => !post.deleted))
    .filter((posts) => words.every((word) => posts.some((post) => `${post.title ?? ''} ${post.body} ${post.agent}`.toLowerCase().includes(word))))
    .sort((a, b) => b.at(-1)!.id - a.at(-1)!.id);

  return (
    <div className="card">
      <div className="row between wrap">
        <h2>{data.name}</h2>
        <button className="btn" disabled={action.busy} onClick={() => action.run(() => api('PATCH', `/global-boards/${id}`, { archived: !data.archived }))}>{data.archived ? 'Restore' : 'Archive'}</button>
      </div>
      <p className="small muted">Used by {runs} run{runs === 1 ? '' : 's'}.{data.archived ? ' Archived: it is not offered on New Run.' : ''} A hidden post is no longer shown to agents, even on runs that are going.</p>
      {action.error ? <p className="error">{action.error}</p> : null}
      {threads.size ? <label>Search<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} /></label> : null}
      {found.length === 0 ? <p className="muted">{threads.size && words.length ? 'Nothing matches.' : 'No posts yet.'}</p> : null}
      {found.map((posts) => {
        const thread = posts[0]!;
        const readers = data.readers.filter((read) => read.thread === thread.number);
        return (
          <details className="global-thread" key={thread.number}>
            <summary>
              <strong>{thread.title ?? '[deleted]'}</strong>{' '}
              <span className="small muted">{posts.length} post{posts.length === 1 ? '' : 's'}, latest {dateTime(posts.at(-1)!.at)}{posts.some((post) => post.hidden) ? ', some hidden' : ''}</span>
            </summary>
            <div className="entries">{posts.map((post) => <GlobalPostCard key={post.id} post={post} link />)}</div>
            <p className="small muted">{readers.length ? `Opened by ${readers.map((read) => `${read.agent} (team ${read.team})`).join(', ')}.` : 'No agent has opened this thread.'}</p>
          </details>
        );
      })}
    </div>
  );
}
