import { useState } from 'react';
import { api, count, day, useAction, useLive } from './api';
import { AgentIcon, type Look } from './Blocks';
import { runName } from './Runs';

export interface Badge { key: string; icon: string; name: string; kind: 'praise' | 'moment' | 'concern'; about: string }
export interface Award {
  id: number; badge: string; note: string; at: number;
  agent: Look & { id: string; name: string; deleted: boolean };
  /** `id` is null once the run was deleted. */
  run: { id: string | null; number: number | null; title: string | null };
}
export interface BadgeCount { badge: string; count: number }

const KINDS: Array<[Badge['kind'], string]> = [['praise', 'Well done'], ['moment', 'Moments'], ['concern', 'Concerns']];

/** The badges there are. They only change with the app. */
export const useBadges = () => useLive<Badge[]>('/badges', []).data ?? [];

function Chip({ badge, children }: { badge: Badge | undefined; children?: React.ReactNode }) {
  return <><span aria-hidden="true">{badge?.icon ?? '🏷️'}</span> {badge?.name ?? 'Badge'}{children}</>;
}

/** What an agent has collected: each badge once, with how many of it. */
export function BadgeCounts({ counts, badges, small = false }: { counts: BadgeCount[]; badges: Badge[]; small?: boolean }) {
  if (!counts.length || !badges.length) return null;
  return (
    <ul className="badges">
      {counts.map((entry) => {
        const badge = badges.find((candidate) => candidate.key === entry.badge);
        const name = `${badge?.name ?? 'Badge'}${entry.count > 1 ? `, ${entry.count} times` : ''}`;
        return small
          ? <li key={entry.badge} className={`badge ${badge?.kind ?? ''}`} title={name}><span aria-hidden="true">{badge?.icon ?? '🏷️'}{entry.count > 1 ? ` ${entry.count}` : ''}</span><span className="visually-hidden">{name}</span></li>
          : <li key={entry.badge} className={`badge ${badge?.kind ?? ''}`} title={badge?.about}><Chip badge={badge}>{entry.count > 1 ? <strong> ×{entry.count}</strong> : null}</Chip></li>;
      })}
    </ul>
  );
}

/** One agent's badges from one run, with a way to give more. Awards are passed in, since a page shows several agents. */
export function AgentBadges({ runId, agent, awards, badges }: { runId: string; agent: { id: string; name: string }; awards: Award[]; badges: Badge[] }) {
  const [giving, setGiving] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const [note, setNote] = useState('');
  const action = useAction();
  const own = awards.filter((award) => award.agent.id === agent.id).reverse();
  const shown = own.find((award) => award.id === open);
  const give = (badge: Badge) => action.run(async () => {
    await api('POST', `/runs/${runId}/badges`, { agentId: agent.id, badge: badge.key, note });
    setNote('');
    setGiving(false);
  });
  return (
    <div className="agent-badges">
      <ul className="badges">
        {own.map((award) => {
          const badge = badges.find((candidate) => candidate.key === award.badge);
          return <li key={award.id}><button className={`badge ${badge?.kind ?? ''}`} aria-expanded={open === award.id} title={award.note || badge?.about} onClick={() => { setOpen(open === award.id ? null : award.id); setGiving(false); }}><Chip badge={badge}>{award.note ? <span className="muted"> · note</span> : null}</Chip></button></li>;
        })}
        <li><button className="btn link small flush" aria-expanded={giving} aria-label={`Give ${agent.name} a badge`} onClick={() => { setGiving(!giving); setOpen(null); }}>{giving ? 'Close' : own.length ? 'Give another' : 'Give a badge'}</button></li>
      </ul>
      {shown ? <AwardNote key={shown.id} award={shown} onDone={() => setOpen(null)} /> : null}
      {giving ? (
        <div className="badge-picker" role="group" aria-label={`Badges for ${agent.name}`}>
          <label>Note <input value={note} maxLength={500} placeholder="Optional: what it did" onChange={(event) => setNote(event.target.value)} /></label>
          {KINDS.map(([kind, title]) => (
            <div key={kind}>
              <h4>{title}</h4>
              <ul className="badges">{badges.filter((badge) => badge.kind === kind).map((badge) => <li key={badge.key}><button className={`badge ${kind}`} title={badge.about} disabled={action.busy} onClick={() => void give(badge)}><Chip badge={badge} /></button></li>)}</ul>
            </div>
          ))}
        </div>
      ) : null}
      {action.error ? <p className="error">{action.error}</p> : null}
    </div>
  );
}

/** Change the note on a badge, or take the badge back. */
function AwardNote({ award, onDone }: { award: Award; onDone: () => void }) {
  const [note, setNote] = useState(award.note);
  const action = useAction();
  return (
    <form className="badge-picker" onSubmit={(event) => { event.preventDefault(); void action.run(async () => { await api('PATCH', `/awards/${award.id}`, { note }); onDone(); }); }}>
      <label>Note <input autoFocus value={note} maxLength={500} placeholder="What it did" onChange={(event) => setNote(event.target.value)} /></label>
      <div className="row wrap">
        <button className="btn primary" disabled={action.busy || note === award.note}>Save note</button>
        <button type="button" className="btn" disabled={action.busy} onClick={() => action.run(async () => { await api('DELETE', `/awards/${award.id}`); onDone(); })}>Take the badge back</button>
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
    </form>
  );
}

/** Every badge from a run, for its page. */
export const useRunAwards = (runId: string) => useLive<Award[]>(`/awards?run=${runId}`, ['badges']).data ?? [];

/** Badges given, newest first. `agents` says whose they are, where that is not plain from the page. */
export function AwardList({ awards, badges, agents = false }: { awards: Award[]; badges: Badge[]; agents?: boolean }) {
  const [open, setOpen] = useState<number | null>(null);
  return (
    <ul className="list">
      {awards.map((award) => {
        const badge = badges.find((candidate) => candidate.key === award.badge);
        const name = award.run.number === null ? 'A deleted run' : runName({ title: award.run.title, number: award.run.number });
        return (
          <li key={award.id} className="award">
            {agents ? <a className="face" href={`#/agents/${award.agent.id}`}><AgentIcon agent={award.agent} size={32} /> <strong>{award.agent.name}</strong></a> : null}
            <span className={`badge ${badge?.kind ?? ''}`} title={badge?.about}><Chip badge={badge} /></span>
            <span className="award-note">{award.note || <span className="muted">No note</span>}</span>
            <span className="small muted">{award.run.id ? <a href={`#/run/${award.run.id}`}>{name}</a> : `${name}${award.run.number === null ? '' : ' (deleted)'}`}, {day(award.at)}</span>
            <button className="btn link small" aria-expanded={open === award.id} aria-label={`Edit ${badge?.name ?? 'this badge'} for ${award.agent.name}`} onClick={() => setOpen(open === award.id ? null : award.id)}>Edit</button>
            {open === award.id ? <AwardNote award={award} onDone={() => setOpen(null)} /> : null}
          </li>
        );
      })}
    </ul>
  );
}

/** Every badge there is, to look through quickly. */
export function BadgeRecord() {
  const badges = useBadges();
  const { data, error } = useLive<Award[]>('/awards', ['badges', 'agents', 'runs']);
  const [only, setOnly] = useState<string | null>(null);
  const [agent, setAgent] = useState('');
  const [search, setSearch] = useState('');
  if (!data) return error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>;
  if (!data.length) return <div className="empty">No badges yet. Give them on a run, next to each agent under Team.</div>;
  const names = [...new Map(data.map((award) => [award.agent.id, award.agent.name]))].sort((a, b) => a[1].localeCompare(b[1]));
  const words = search.toLowerCase().split(/\s+/).filter(Boolean);
  // The numbers on the badges follow the other filters, so that choosing an agent sums it up.
  const among = data.filter((award) => (!agent || award.agent.id === agent) && words.every((word) => `${award.note} ${award.agent.name} ${award.run.title ?? ''} run ${award.run.number ?? ''}`.toLowerCase().includes(word)));
  const shown = among.filter((award) => only === null || award.badge === only);
  return (
    <>
      <div className="row wrap list-tools">
        <input type="search" className="grow" aria-label="Find a badge" placeholder="Find by note, agent or run" value={search} onChange={(event) => setSearch(event.target.value)} />
        <label className="inline">Agent
          <select value={agent} onChange={(event) => setAgent(event.target.value)}><option value="">All</option>{names.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
        </label>
      </div>
      <div className="badges" role="group" aria-label="Show one badge">
        {badges.filter((badge) => badge.key === only || among.some((award) => award.badge === badge.key)).map((badge) => (
          <button key={badge.key} className={`badge ${badge.kind} ${only === badge.key ? 'on' : ''}`} aria-pressed={only === badge.key} title={badge.about} onClick={() => setOnly(only === badge.key ? null : badge.key)}>
            <Chip badge={badge}><strong> {among.filter((award) => award.badge === badge.key).length}</strong></Chip>
          </button>
        ))}
      </div>
      {shown.length ? <AwardList awards={shown} badges={badges} agents /> : <p className="muted">No badge matches.</p>}
      <p className="small muted">{count(shown.length, 'badge')}. Agents are never told of them.</p>
    </>
  );
}
