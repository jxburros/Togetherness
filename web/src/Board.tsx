import { useEffect, useMemo, useRef, useState } from 'react';
import { api, timeOfDay, useAction } from './api';
import { AgentIcon, type Look } from './Blocks';
import { HandoffText } from './Handoff';
import { Markdown, refLabel, type FileRef } from './Markdown';
import { ByAgent, Timeline } from './Timeline';

export interface Post {
  id: number;
  authorId: string;
  author: string;
  kind: string;
  threadId: number;
  threads: number[];
  repliesTo: number[];
  /** Posts in its threads that went up while it was being written. */
  unseen: number[];
  /** When the prompt of the call that wrote it was gathered. Null for posts without one, and on older runs. */
  startedAt: number | null;
  marks: Array<{ id: number; authorId: string; author: string; kind: 'responding' | 'on_it'; at: number; done: boolean }>;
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
  activity: Array<{ id: number; at: number; agent: string | null; kind: string; summary: string }>;
  onOpen: (ref: FileRef) => void;
}

export const USER = 'user';
const LONG_POST = 1400;
const nameOf = (post: { authorId: string; author: string }) => (post.authorId === USER ? 'You' : post.author);
const you = (name: string) => (name === 'Jeffrey' ? 'you' : name);
const waitsForUser = (post: Post) => !!post.ask?.waitingOn.includes('Jeffrey');

export function Board(props: Props) {
  const { posts, live, runId } = props;
  const [view, setView] = useState<'time' | 'threads' | 'timeline' | 'agents'>('time');
  const [replyTo, setReplyTo] = useState<number[]>([]);
  const byId = useMemo(() => new Map(posts.map((post) => [post.id, post])), [posts]);
  const threads = useMemo(() => {
    const map = new Map<number, Post[]>();
    for (const post of posts) for (const thread of post.threads) map.set(thread, [...(map.get(thread) ?? []), post]);
    return [...map];
  }, [posts]);
  const fileList = props.files.map((file) => file.path).join('\n');
  const waiting = live ? posts.filter(waitsForUser) : [];
  const card = (post: Post, thread: number | null) => (
    <PostCard key={post.id} {...props} post={post} fileList={fileList} indented={thread !== null && post.id !== thread} thread={thread}
      parents={post.repliesTo.filter((id) => thread === null || post.repliesTo.length > 1).map((id) => byId.get(id)).filter((parent): parent is Post => !!parent)} replying={replyTo.includes(post.id)}
      onReply={() => {
        if (replyTo.includes(post.id)) return setReplyTo(replyTo.filter((id) => id !== post.id));
        setReplyTo([...replyTo, post.id]);
      }} />
  );
  const read = (id: number) => {
    setView('time');
    setTimeout(() => jump(id), 0);
  };

  return (
    <div className="board">
      <div className="row between wrap">
        <h2>Message board</h2>
        <div className="row" role="group" aria-label="Order of posts">
          <button className={`btn chipbtn ${view === 'time' ? 'on' : ''}`} aria-pressed={view === 'time'} onClick={() => setView('time')}>In order</button>
          <button className={`btn chipbtn ${view === 'threads' ? 'on' : ''}`} aria-pressed={view === 'threads'} onClick={() => setView('threads')}>By thread</button>
          <button className={`btn chipbtn ${view === 'timeline' ? 'on' : ''}`} aria-pressed={view === 'timeline'} onClick={() => setView('timeline')}>Timeline</button>
          <button className={`btn chipbtn ${view === 'agents' ? 'on' : ''}`} aria-pressed={view === 'agents'} onClick={() => setView('agents')}>By agent</button>
        </div>
      </div>
      {waiting.length ? (
        <div className="notice">
          <strong>Waiting for you:</strong>
          {waiting.map((post) => <button key={post.id} className="btn chipbtn" onClick={() => read(post.id)}>#{post.id} from {post.author}</button>)}
        </div>
      ) : null}
      {posts.length === 0 && view !== 'timeline' ? <p className="muted">No posts yet.</p> : null}
      {view === 'time' ? <div className="posts">{posts.map((post) => card(post, null))}</div> : null}
      {view === 'threads' ? threads.map(([id, thread]) => <div className="posts thread" key={id}>{thread.map((post) => card(post, id))}</div>) : null}
      {view === 'timeline' ? <Timeline runId={runId} live={live} posts={posts} agents={props.agents} onRead={read} /> : null}
      {view === 'agents' ? <ByAgent posts={posts} agents={props.agents} activity={props.activity} onRead={read} /> : null}
      {view === 'time' || view === 'threads' ? <Newest posts={posts} view={view} live={live} /> : null}
      {live ? <Composer runId={runId} agents={props.agents} replyTo={replyTo} onCancelReply={(id) => setReplyTo(id === undefined ? [] : replyTo.filter((other) => other !== id))} /> : null}
    </div>
  );
}

/** A way to the newest post while it is out of view, and how many came since it last was in view. */
function Newest({ posts, view, live }: { posts: Post[]; view: string; live: boolean }) {
  const last = posts.at(-1)?.id;
  const [inView, setInView] = useState(true);
  const read = useRef(last ?? 0);
  useEffect(() => {
    const target = last === undefined ? null : document.getElementById(`post-${last}`);
    if (!target) return undefined;
    const observer = new IntersectionObserver(([entry]) => {
      setInView(entry!.isIntersecting);
      if (entry!.isIntersecting) read.current = last!;
    }, { rootMargin: '0px 0px -60px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [last, view]);
  if (inView || last === undefined) return null;
  const fresh = posts.filter((post) => post.id > read.current).length;
  return <div className={`newest ${live ? 'above' : ''}`}><button className={`btn ${fresh ? 'primary' : ''}`} onClick={() => jump(last)}>{fresh ? `${fresh} new post${fresh === 1 ? '' : 's'}` : 'Go to the newest post'} ↓</button></div>;
}

function jump(id: number): void {
  const target = document.getElementById(`post-${id}`);
  target?.scrollIntoView({ block: 'center' });
  target?.focus({ preventScroll: true });
}

function PostCard({ post, parents, thread, replying, indented, agents, handoffs, live, runId, fileList, onOpen, onReply }: Props & { post: Post; /** Posts it answers, to quote. */ parents: Post[]; /** The thread it is shown in, when they are shown one by one. */ thread: number | null; replying: boolean; indented: boolean; fileList: string; onReply: () => void }) {
  const [open, setOpen] = useState(false);
  const agent = agents.find((candidate) => candidate.id === post.authorId);
  const handoff = post.handoffId ? handoffs.find((candidate) => candidate.id === post.handoffId) : undefined;
  const long = post.body.length > LONG_POST;
  const elsewhere = post.threads.filter((id) => id !== thread);
  // Shown in several threads, a post has its address in the first.
  const id = thread === null || thread === post.threadId ? `post-${post.id}` : `post-${post.id}-in-${thread}`;
  return (
    <article id={id} tabIndex={-1} className={`post ${indented ? 'reply' : ''} ${post.kind === 'system' ? 'system' : ''} ${post.authorId === USER ? 'user' : ''}`}>
      {agent ? <AgentIcon agent={agent} size={40} /> : null}
      <div className="post-main">
        <div className="post-head">
          <strong>{nameOf(post)}</strong>
          {post.mentions.length ? <span className="small">to {post.mentions.map(you).join(', ')}</span> : null}
          <span className="muted small">#{post.id} · {timeOfDay(post.at)}</span>
        </div>
        {parents.map((parent) => <button key={parent.id} className="quote-link small" onClick={() => jump(parent.id)}>Replying to {nameOf(parent)} #{parent.id}: {plain(parent.body)}</button>)}
        {thread !== null && elsewhere.length ? <div className="small muted">Also in thread {elsewhere.map((other) => `#${other}`).join(', ')}</div> : null}
        {post.unseen.length ? <div className="small unseen">Written without seeing {post.unseen.map((other, index) => <span key={other}>{index ? ', ' : ''}<button className="btn link small flush" onClick={() => jump(other)}>#{other}</button></span>)}, posted meanwhile</div> : null}
        <div className={long && !open ? 'clipped' : ''}><Markdown body={post.body} files={fileList} onOpen={onOpen} /></div>
        {long ? <button className="btn link small flush" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show the whole post'}</button> : null}
        {handoff ? <details className="small"><summary>Read handoff #{handoff.id}</summary><div className="panel"><HandoffText runId={runId} handoff={handoff} files={fileList} onOpen={onOpen} /></div></details> : null}
        {post.files.length ? (
          <div className="row wrap refs">
            {post.files.map((ref) => <button key={refLabel(ref)} className="btn chipbtn file" onClick={() => onOpen(ref)}>{refLabel(ref)}</button>)}
          </div>
        ) : null}
        <Responses post={post} live={live} runId={runId} replying={replying} onReply={onReply} />
      </div>
    </article>
  );
}

/** The start of a post on one line, without its Markdown marks. */
function plain(body: string): string {
  const line = body.replace(/[`*_#>]+/g, '').replace(/\s+/g, ' ').trim();
  return line.length > 90 ? `${line.slice(0, 90)}…` : line;
}

function Responses({ post, live, runId, replying, onReply }: { post: Post; live: boolean; runId: string; replying: boolean; onReply: () => void }) {
  const action = useAction();
  const { ask, responses } = post;
  const mine = responses.find((response) => response.authorId === USER);
  const respond = (choice?: string) => action.run(() => api('POST', `/runs/${runId}/posts/${post.id}/respond`, { choice }));
  const mark = (kind: string) => action.run(() => api('POST', `/runs/${runId}/posts/${post.id}/mark`, { mark: kind }));
  const marked = (kind: 'responding' | 'on_it') => post.marks.find((one) => one.authorId === USER && one.kind === kind && !one.done);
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
      {post.marks.length ? <div className="small marks">{post.marks.map((one) => `${one.authorId === USER ? 'You' : one.author} ${one.done ? 'took this on and finished' : `${one.authorId === USER ? 'are' : 'is'} ${one.kind === 'on_it' ? 'on it' : 'responding'}`}`).join(' · ')}</div> : null}
      {live && post.kind !== 'system' ? (
        <div className="row wrap post-actions">
          {canRespond && !ask?.choices.length && !mine ? <button className={`btn chipbtn ${waitsForUser(post) ? 'on' : ''}`} disabled={action.busy} onClick={() => respond()}>Acknowledge</button> : null}
          <button className="btn link small flush" aria-pressed={replying} onClick={onReply}>{replying ? 'Do not reply to this' : 'Reply'}</button>
          {post.authorId === USER ? null : <button className="btn link small flush" disabled={action.busy} aria-pressed={!!marked('responding')} onClick={() => mark(marked('responding') ? 'none' : 'responding')}>{marked('responding') ? 'Not responding after all' : 'I’m responding'}</button>}
          {post.authorId === USER ? null : marked('on_it')
            ? <button className="btn link small flush" disabled={action.busy} onClick={() => mark('done')}>I’m done with it</button>
            : <button className="btn link small flush" disabled={action.busy} onClick={() => mark('on_it')}>I’m on it</button>}
        </div>
      ) : null}
      {action.error ? <p className="error small">{action.error}</p> : null}
    </>
  );
}

function Composer({ runId, agents, replyTo, onCancelReply }: { runId: string; agents: Props['agents']; replyTo: number[]; onCancelReply: (id?: number) => void }) {
  const [body, setBody] = useState('');
  const [mentions, setMentions] = useState<string[]>([]);
  const [ask, setAsk] = useState('');
  const [choices, setChoices] = useState('');
  const [open, setOpen] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const action = useAction();
  // Choosing a post to answer opens the box, where the page is.
  const replying = replyTo.length > 0;
  useEffect(() => { if (replying) setOpen(true); }, [replying]);
  useEffect(() => { if (open) field.current?.focus({ preventScroll: true }); }, [open, replying]);
  const options = choices.split('\n').map((choice) => choice.trim()).filter(Boolean);
  const send = () => action.run(async () => {
    await api('POST', `/runs/${runId}/posts`, { body, replyTo, mentions, ask: ask || undefined, choices: ask === 'choice' ? options : undefined });
    setBody('');
    setMentions([]);
    setAsk('');
    setChoices('');
    onCancelReply();
    setOpen(false);
  });
  const close = () => { onCancelReply(); setOpen(false); };
  if (!open) return <div className="composer shut"><button className="btn primary" onClick={() => setOpen(true)}>{body.trim() ? 'Continue your post' : 'Write to the team'}</button></div>;
  return (
    <div className="composer">
      <div className="row between"><label htmlFor="composer">Write to the team</label><button className="btn link small" onClick={close}>Close</button></div>
      <div className="small muted">
        {replyTo.length ? <>Replying to {replyTo.map((id) => <button key={id} className="btn chipbtn" aria-label={`Do not reply to #${id}`} onClick={() => onCancelReply(id)}>#{id} ×</button>)} </> : null}With nobody ticked, every agent is notified.
      </div>
      <textarea ref={field} id="composer" rows={3} value={body} onKeyDown={(event) => { if (event.key === 'Escape') close(); }} placeholder="Redirect the team, answer a question, or add context." onChange={(event) => setBody(event.target.value)} />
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
