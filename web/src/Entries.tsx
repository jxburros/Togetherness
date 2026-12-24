import { useState } from 'react';
import { api, dateTime, timeOfDay, useAction } from './api';
import { Markdown } from './Markdown';

export interface DiaryEntry { id: number; agentId: string; agent: string; turn: number; body: string; at: number; hidden: boolean }

export interface GlobalPost {
  id: number; number: number; thread: number; replyTo: number | null; title: string | null; body: string;
  agent: string; model: string; runId: string; team: number; at: number; hidden: boolean; deleted: boolean; runDeleted: boolean;
}

/** Hide, show again, or delete something an agent wrote. `what` names it for the question and for screen readers. */
export function Moderate({ path, what, hidden }: { path: string; what: string; hidden: boolean }) {
  const action = useAction();
  const remove = () => {
    if (!window.confirm(`Delete ${what} for good? This cannot be undone. Transcripts and exports of the runs that wrote or read it still contain the text.`)) return;
    void action.run(() => api('DELETE', path));
  };
  return (
    <div className="row wrap small moderate">
      <button className="btn link small flush" disabled={action.busy} aria-label={`${hidden ? 'Show' : 'Hide'} ${what}`} onClick={() => action.run(() => api('PATCH', path, { hidden: !hidden }))}>{hidden ? 'Show again' : 'Hide'}</button>
      <button className="btn link small" disabled={action.busy} aria-label={`Delete ${what}`} onClick={remove}>Delete</button>
      {action.error ? <span className="error">{action.error}</span> : null}
    </div>
  );
}

/** A hidden entry's text stays folded away until it is asked for. */
function Text({ body, hidden }: { body: string; hidden: boolean }) {
  return hidden ? <details className="small"><summary className="muted">Hidden. Read it</summary><Markdown body={body} /></details> : <Markdown body={body} />;
}

export function DiaryCard({ entry, link = false }: { entry: DiaryEntry; /** Name the agent and link to its whole diary. */ link?: boolean }) {
  return (
    <article className="entry">
      <div className="post-head">{link ? <strong><a href={`#/agents/${entry.agentId}/diary`}>{entry.agent}</a></strong> : null}<span className="muted small">Turn {entry.turn} · {timeOfDay(entry.at)}</span></div>
      <Text body={entry.body} hidden={entry.hidden} />
      <Moderate path={`/diary/${entry.id}`} what={`${entry.agent}'s diary entry from ${timeOfDay(entry.at)}`} hidden={entry.hidden} />
    </article>
  );
}

/** What each agent wrote in its diary on this run, newest first. */
export function DiaryPanel({ entries }: { entries: DiaryEntry[] }) {
  const [only, setOnly] = useState<string | null>(null);
  const names = [...new Set(entries.map((entry) => entry.agent))];
  const shown = entries.filter((entry) => only === null || entry.agent === only).reverse();
  return (
    <div className="reading">
      <p className="muted">Teammates do not see these. Choose an agent's name for its diary from every run.</p>
      {entries.length === 0 ? <p className="muted">Nobody has written anything.</p> : null}
      {names.length > 1 ? (
        <div className="row wrap" role="group" aria-label="Whose diary">
          <button className={`btn chipbtn ${only === null ? 'on' : ''}`} aria-pressed={only === null} onClick={() => setOnly(null)}>All</button>
          {names.map((name) => <button key={name} className={`btn chipbtn ${only === name ? 'on' : ''}`} aria-pressed={only === name} onClick={() => setOnly(name)}>{name}</button>)}
        </div>
      ) : null}
      <div className="entries">{shown.map((entry) => <DiaryCard key={entry.id} entry={entry} link />)}</div>
    </div>
  );
}

/** What this run posted on its global board. */
export function GlobalPostsPanel({ board, posts }: { board: { id: string; name: string }; posts: GlobalPost[] }) {
  const kept = posts.filter((post) => !post.deleted);
  return (
    <div className="reading">
      <p>This run uses <a href={`#/global/${board.id}`}>{board.name}</a>.</p>
      {kept.length === 0 ? <p className="muted small">The team has not posted on it.</p> : null}
      <div className="entries">{kept.map((post) => <GlobalPostCard key={post.id} post={post} />)}</div>
    </div>
  );
}

export function GlobalPostCard({ post, link = false }: { post: GlobalPost; link?: boolean }) {
  if (post.deleted) return <article className="entry"><span className="muted small">G{post.number} · Deleted</span></article>;
  return (
    <article className="entry">
      <div className="post-head">
        <strong>{post.agent}</strong>
        <span className="muted small">G{post.number}{post.replyTo && post.replyTo !== post.thread ? `, answering G${post.replyTo}` : ''} · {link ? <>{post.runDeleted ? `team ${post.team} (run deleted)` : <a href={`#/run/${post.runId}`}>team {post.team}</a>} · {post.model} · </> : null}{dateTime(post.at)}</span>
      </div>
      {post.title && !link ? <div><strong>{post.title}</strong></div> : null}
      <Text body={post.body} hidden={post.hidden} />
      <Moderate path={`/global-posts/${post.id}`} what={`post G${post.number} by ${post.agent}`} hidden={post.hidden} />
    </article>
  );
}
