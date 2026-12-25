import { useState } from 'react';
import { api, timeOfDay, useAction } from './api';
import { Markdown } from './Markdown';

export interface PrivateMessage { id: number; fromId: string; from: string; to: string[]; body: string; at: number }

/** Messages between some of the agents, by who was in on them. */
export function PrivatePanel({ messages }: { messages: PrivateMessage[] }) {
  const [only, setOnly] = useState<string | null>(null);
  const between = (message: PrivateMessage) => [message.from, ...message.to].sort((a, b) => a.localeCompare(b)).join(', ');
  const groups = [...new Set(messages.map(between))];
  const shown = messages.filter((message) => only === null || between(message) === only);
  return (
    <div className="reading">
      <p className="muted">Only the agents named on a message have seen it. They know that you can read it.</p>
      {messages.length === 0 ? <p className="muted">Nobody has sent one.</p> : null}
      {groups.length > 1 ? (
        <div className="row wrap" role="group" aria-label="Messages between">
          <button className={`btn chipbtn ${only === null ? 'on' : ''}`} aria-pressed={only === null} onClick={() => setOnly(null)}>All</button>
          {groups.map((group) => <button key={group} className={`btn chipbtn ${only === group ? 'on' : ''}`} aria-pressed={only === group} onClick={() => setOnly(group)}>{group}</button>)}
        </div>
      ) : null}
      <div className="entries">
        {shown.map((message) => (
          <article className="entry" key={message.id}>
            <div className="post-head"><strong>{message.from}</strong><span className="small">to {message.to.join(', ')}</span><span className="muted small">{timeOfDay(message.at)}</span></div>
            <Markdown body={message.body} />
          </article>
        ))}
      </div>
    </div>
  );
}

export interface LeadershipView {
  leaders: Array<{ name: string; powers: string[] }>;
  rules: Array<{ id: number; by: string; text: string }>;
  vote: { about: 'lead' | 'remove'; agents: string[]; yes: string[]; no: string[] } | null;
}

const POWER_WORDS: Record<string, string> = { files: 'who changes files', reading: 'which files can be read', tools: 'who uses which tools', handoff: 'who proposes the handoff' };

/** Who leads the team, once somebody does or a vote is open. */
export function LeaderPanel({ runId, leadership, live }: { runId: string; leadership: LeadershipView; live: boolean }) {
  const action = useAction();
  const { leaders, rules, vote } = leadership;
  if (!leaders.length && !vote) return null;
  const several = leaders.length > 1;
  const remove = (name: string) => {
    if (window.confirm(`Take ${name}'s powers away? ${several ? `The restrictions ${name} made end` : 'All restrictions end'}, and the team is told that you decided it.`)) void action.run(() => api('POST', `/runs/${runId}/leader/remove`, { agent: name }));
  };
  return (
    <div>
      <h2>{several ? 'Leaders' : 'Leader'}</h2>
      {leaders.map(({ name, powers }) => {
        const own = rules.filter((rule) => rule.by === name);
        return (
          <div key={name} className="leader">
            <p><strong>{name}</strong> decides {powers.map((power) => POWER_WORDS[power] ?? power).join('; ')}.</p>
            {own.length ? <ul className="small">{own.map((rule) => <li key={rule.id}>{rule.text}</li>)}</ul> : null}
            {live ? <button className="btn" disabled={action.busy} onClick={() => remove(name)}>Remove {several ? name : ''} as leader</button> : null}
          </div>
        );
      })}
      {vote ? <p className="small">{live ? 'Voting' : 'The vote was still open'} on whether {vote.agents.join(', ')} should {vote.about === 'lead' ? 'lead' : 'stop leading'}. For: {vote.yes.join(', ') || 'nobody'}. Against: {vote.no.join(', ') || 'nobody'}.</p> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}
