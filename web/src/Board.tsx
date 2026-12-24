import { useMemo, useState } from 'react';
import { api, timeOfDay, useAction } from './api';
import { AgentIcon, type Look } from './Blocks';
import { HandoffText } from './Handoff';
import { Markdown, refLabel, type FileRef } from './Markdown';

export interface Post {
  id: number;
  authorId: string;
  author: string;
  kind: string;
  threadId: number;
  replyTo: number | null;
  body: string;
  mentions: string[];
  files: FileRef[];
  at: number;
  ask: { choices: string[]; of: string[]; waitingOn: string[] } | null;
  responses: Array<{ authorId: string; author: string; choice: string | null; note: string | null; at: number }>;
  handoffId: number | null;
}

interface Props {
  runId: string;
  live: boolean;
  posts: Post[];
  agents: Array<Look & { id: string; name: string }>;
  files: Array<{ path: string }>;
  handoffs: Array<{ id: number; body: string }>;
  onOpen: (ref: FileRef) => void;
}

const USER = 'user';
const LONG_POST = 1400;
const nameOf = (post: { authorId: string; author: string }) => (post.authorId === USER ? 'You' : post.author);
const you = (name: string) => (name === 'Jeffrey' ? 'you' : name);
const waitsForUser = (post: Post) => !!post.ask?.waitingOn.includes('Jeffrey');

export function Board(props: Props) {
  const { posts, live, runId } = props;
  const [view, setView] = useState<'time' | 'threads'>('time');
  const [replyTo, setReplyTo] = useState<number | null>(null);
  const byId = useMemo(() => new Map(posts.map((post) => [post.id, post])), [posts]);
  const threads = useMemo(() => {
    const map = new Map<number, Post[]>();
    for (const post of posts) map.set(post.threadId, [...(map.get(post.threadId) ?? []), post]);
    return [...map.values()];
  }, [posts]);
  const fileList = props.files.map((file) => file.path).join('\n');
  const waiting = live ? posts.filter(waitsForUser) : [];
  const card = (post: Post, reply: boolean) => (
    <PostCard key={post.id} {...props} post={post} fileList={fileList} indented={reply} parent={view === 'time' && post.replyTo ? byId.get(post.replyTo) : undefined}
      onReply={() => { setReplyTo(post.id); document.getElementById('composer')?.focus(); }} />
  );

  return (
    <div className="board">
      <div className="row between wrap">
        <h2>Message board</h2>
        <div className="row" role="group" aria-label="Order of posts">
          <button className={`btn chipbtn ${view === 'time' ? 'on' : ''}`} aria-pressed={view === 'time'} onClick={() => setView('time')}>In order</button>
          <button className={`btn chipbtn ${view === 'threads' ? 'on' : ''}`} aria-pressed={view === 'threads'} onClick={() => setView('threads')}>By thread</button>
        </div>
      </div>
      {waiting.length ? (
        <div className="notice">
          <strong>Waiting for you:</strong>
          {waiting.map((post) => <button key={post.id} className="btn chipbtn" onClick={() => jump(post.id)}>#{post.id} from {post.author}</button>)}
        </div>
      ) : null}
      {posts.length === 0 ? <p className="muted">No posts yet.</p> : null}
      {view === 'time'
        ? <div className="posts">{posts.map((post) => card(post, false))}</div>
        : threads.map((thread) => <div className="posts thread" key={thread[0]!.threadId}>{thread.map((post, index) => card(post, index > 0))}</div>)}
      {live ? <Composer runId={runId} agents={props.agents} replyTo={replyTo} onCancelReply={() => setReplyTo(null)} /> : null}
    </div>
  );
}

function jump(id: number): void {
  const target = document.getElementById(`post-${id}`);
  target?.scrollIntoView({ block: 'center' });
  target?.focus({ preventScroll: true });
}

function PostCard({ post, parent, indented, agents, handoffs, live, runId, fileList, onOpen, onReply }: Props & { post: Post; parent?: Post; indented: boolean; fileList: string; onReply: () => void }) {
  const [open, setOpen] = useState(false);
  const agent = agents.find((candidate) => candidate.id === post.authorId);
  const handoff = post.handoffId ? handoffs.find((candidate) => candidate.id === post.handoffId) : undefined;
  const long = post.body.length > LONG_POST;
  return (
    <article id={`post-${post.id}`} tabIndex={-1} className={`post ${indented ? 'reply' : ''} ${post.kind === 'system' ? 'system' : ''} ${post.authorId === USER ? 'user' : ''}`}>
      {agent ? <AgentIcon agent={agent} size={40} /> : null}
      <div className="post-main">
        <div className="post-head">
          <strong>{nameOf(post)}</strong>
          {post.mentions.length ? <span className="small">to {post.mentions.map(you).join(', ')}</span> : null}
          <span className="muted small">#{post.id} · {timeOfDay(post.at)}</span>
        </div>
        {parent ? <button className="quote-link small" onClick={() => jump(parent.id)}>Replying to {nameOf(parent)} #{parent.id}: {plain(parent.body)}</button> : null}
        <div className={long && !open ? 'clipped' : ''}><Markdown body={post.body} files={fileList} onOpen={onOpen} /></div>
        {long ? <button className="btn link small flush" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show the whole post'}</button> : null}
        {handoff ? <details className="small"><summary>Read handoff #{handoff.id}</summary><div className="panel"><HandoffText runId={runId} handoff={handoff} files={fileList} onOpen={onOpen} /></div></details> : null}
        {post.files.length ? (
          <div className="row wrap refs">
            {post.files.map((ref) => <button key={refLabel(ref)} className="btn chipbtn file" onClick={() => onOpen(ref)}>{refLabel(ref)}</button>)}
          </div>
        ) : null}
        <Responses post={post} live={live} runId={runId} onReply={onReply} />
      </div>
    </article>
  );
}

/** The start of a post on one line, without its Markdown marks. */
function plain(body: string): string {
  const line = body.replace(/[`*_#>]+/g, '').replace(/\s+/g, ' ').trim();
  return line.length > 90 ? `${line.slice(0, 90)}…` : line;
}

function Responses({ post, live, runId, onReply }: { post: Post; live: boolean; runId: string; onReply: () => void }) {
  const action = useAction();
  const { ask, responses } = post;
  const mine = responses.find((response) => response.authorId === USER);
  const respond = (choice?: string) => action.run(() => api('POST', `/runs/${runId}/posts/${post.id}/respond`, { choice }));
  const acks = responses.filter((response) => response.choice === null);
  const canRespond = live && post.authorId !== USER && post.kind !== 'system';
  return (
    <>
      {ask?.choices.length ? (
        <div className={`poll ${waitsForUser(post) && live ? 'yours' : ''}`}>
          {ask.choices.map((choice) => {
            const picked = responses.filter((response) => response.choice === choice);
            return (
              <div className="poll-row" key={choice}>
                {canRespond
                  ? <button className={`btn chipbtn ${mine?.choice === choice ? 'on' : ''}`} aria-pressed={mine?.choice === choice} disabled={action.busy} onClick={() => respond(choice)}>{choice}</button>
                  : <span className="chip">{choice}</span>}
                <span className="small">{picked.map((response) => `${nameOf(response)}${response.note ? ` (${response.note})` : ''}`).join(', ') || <span className="muted">nobody</span>}</span>
              </div>
            );
          })}
        </div>
      ) : null}
      {acks.length ? <div className="small acks">Acknowledged by {acks.map((response) => `${nameOf(response)}${response.note ? ` (${response.note})` : ''}`).join(', ')}</div> : null}
      {ask?.waitingOn.length ? <div className="small pending">{live ? 'Waiting for' : 'No response from'} {ask.waitingOn.map(you).join(', ')}{ask.choices.length ? '' : ' to acknowledge'}</div> : null}
      {live && post.kind !== 'system' ? (
        <div className="row post-actions">
          {canRespond && !ask?.choices.length && !mine ? <button className={`btn chipbtn ${waitsForUser(post) ? 'on' : ''}`} disabled={action.busy} onClick={() => respond()}>Acknowledge</button> : null}
          <button className="btn link small flush" onClick={onReply}>Reply</button>
        </div>
      ) : null}
      {action.error ? <p className="error small">{action.error}</p> : null}
    </>
  );
}

function Composer({ runId, agents, replyTo, onCancelReply }: { runId: string; agents: Props['agents']; replyTo: number | null; onCancelReply: () => void }) {
  const [body, setBody] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [ask, setAsk] = useState('');
  const [choices, setChoices] = useState('');
  const action = useAction();
  const options = choices.split('\n').map((choice) => choice.trim()).filter(Boolean);
  const send = () => action.run(async () => {
    await api('POST', `/runs/${runId}/posts`, { body, replyTo: replyTo ?? undefined, mentions, ask: ask || undefined, choices: ask === 'choice' ? options : undefined });
    setBody('');
    setMentions([]);
    setAsk('');
    setChoices('');
    onCancelReply();
  });
  return (
    <div className="composer">
      <label htmlFor="composer">Post to the team</label>
      <div className="small muted">
        {replyTo ? <>Replying to #{replyTo} <button className="btn link small" onClick={onCancelReply}>cancel</button>. </> : null}With nobody ticked, every agent is notified.
      </div>
      <textarea id="composer" rows={3} value={body} placeholder="Redirect the team, answer a question, or add context." onChange={(event) => setBody(event.target.value)} />
      <div className="row wrap">
        {agents.map((agent) => (
          <label key={agent.id} className="check small">
            <input type="checkbox" checked={mentions.includes(agent.name)} onChange={(event) => setMentions(event.target.checked ? [...mentions, agent.name] : mentions.filter((name) => name !== agent.name))} />
            {agent.name}
          </label>
        ))}
      </div>
      {ask === 'choice' ? <label>Choices, one per line<textarea rows={3} value={choices} onChange={(event) => setChoices(event.target.value)} /></label> : null}
      <div className="row between wrap">
        <label className="inline small">Ask for
          <select value={ask} onChange={(event) => setAsk(event.target.value)}>
            <option value="">nothing in particular</option>
            <option value="acknowledge">an acknowledgement</option>
            <option value="yes_no">a yes or no</option>
            <option value="choice">one of several choices</option>
          </select>
        </label>
        <button className="btn primary" disabled={!body.trim() || action.busy || (ask === 'choice' && options.length < 2)} onClick={send}>Post to {mentions.length ? mentions.join(', ') : 'everyone'}</button>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}
