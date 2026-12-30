import { useState } from 'react';
import { api, count, timeOfDay, useAction } from './api';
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
  leaders: Array<{ name: string; powers: string[]; title: string | null; /** Voted in by the team, and so an equal of the others who were. */ voted: boolean; grants: Array<{ id: number; power: string; words: string; reach: string; from: string; pass: boolean }> }>;
  rules: Array<{ id: number; by: string; text: string; /** Made by a vote of the team, with no leader. */ team: boolean }>;
  exceptions: Array<{ id: number; by: string; text: string }>;
  /** Activated agents that review handoffs like the team. */
  approvers: string[];
  vote: { about: 'lead' | 'remove' | 'rule' | 'lift' | 'approval'; agents: string[]; yes: string[]; no: string[] } | null;
  /** The latest vote that was decided, with those who voted after that. */
  decided: { question: string; outcome: 'passed' | 'failed'; yes: string[]; no: string[]; after: string[] } | null;
  /** Model calls that went to votes, rules and powers. */
  calls: number;
}

const VOTE_WORDS: Record<string, (agents: string[]) => string> = {
  lead: (agents) => `whether ${agents.join(', ')} should lead`, remove: (agents) => `whether ${agents.join(', ')} should stop leading`, rule: () => 'a rule of the team', lift: () => 'ending a rule',
  approval: (agents) => `whether ${agents.join(', ')} should review handoffs`,
};

/** Who holds which power, where it comes from and what rules there are, once there is any of it. */
export function LeaderPanel({ runId, leadership, live, callsUsed }: { runId: string; leadership: LeadershipView; live: boolean; callsUsed: number }) {
  const action = useAction();
  const { leaders, rules, exceptions, approvers, vote, decided, calls } = leadership;
  if (!leaders.length && !vote && !decided && !rules.length && !exceptions.length && !approvers.length) return null;
  const several = leaders.length > 1;
  const remove = (name: string) => {
    if (window.confirm(`Take ${name}'s powers away? What ${name} passed on and the restrictions made with it end too, and the team is told that you decided it.`)) void action.run(() => api('POST', `/runs/${runId}/leader/remove`, { agent: name }));
  };
  const byTeam = rules.filter((rule) => rule.team);
  return (
    <div>
      <h2>{leaders.length ? (several ? 'Leaders' : 'Leader') : rules.length ? 'Rules' : 'Votes'}</h2>
      {leaders.map(({ name, title, grants }) => {
        const own = rules.filter((rule) => rule.by === name && !rule.team);
        return (
          <div key={name} className="leader">
            <p><strong>{name}</strong>{title ? <span className="muted"> ({title})</span> : null} decides:</p>
            <ul className="small grants">{grants.map((grant) => <li key={grant.id}>{grant.words}{grant.reach ? <>, in <code>{grant.reach}</code></> : null}{grant.pass ? ', and can pass this on' : ''}. <span className="muted">From: {grant.from}.</span></li>)}</ul>
            {own.length ? <ul className="small">{own.map((rule) => <li key={rule.id}>{rule.text}</li>)}</ul> : null}
            {live ? <button className="btn" disabled={action.busy} onClick={() => remove(name)}>Remove {several ? name : ''} as leader</button> : null}
          </div>
        );
      })}
      {byTeam.length ? <div className="leader"><p className="small"><strong>By a vote of the team</strong></p><ul className="small">{byTeam.map((rule) => <li key={rule.id}>{rule.text}</li>)}</ul></div> : null}
      {exceptions.length ? <div className="leader"><p className="small"><strong>Exceptions made in advance</strong></p><ul className="small">{exceptions.map((one) => <li key={one.id}>{one.text} <span className="muted">({one.by})</span></li>)}</ul></div> : null}
      {approvers.length ? <p className="small">{approvers.join(', ')} {approvers.length === 1 ? 'was' : 'were'} activated and {approvers.length === 1 ? 'reviews' : 'review'} handoffs like the team.</p> : null}
      {vote ? <p className="small">{live ? 'Voting' : 'The vote was still open'} on {(VOTE_WORDS[vote.about] ?? (() => 'a proposal'))(vote.agents)}. For: {vote.yes.join(', ') || 'nobody'}. Against: {vote.no.join(', ') || 'nobody'}.</p> : null}
      {decided ? <p className="small">The last vote {decided.outcome}: {decided.question} For: {decided.yes.join(', ') || 'nobody'}. Against: {decided.no.join(', ') || 'nobody'}.{decided.after.length ? ` Voted after it was decided: ${decided.after.join(', ')}.` : ''}</p> : null}
      {calls ? <p className="small muted">{count(calls, 'call')} went to votes, rules and powers{callsUsed ? `, of ${callsUsed} so far` : ''}.</p> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}
