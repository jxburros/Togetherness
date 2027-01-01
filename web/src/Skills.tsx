import { useId, useState } from 'react';
import { useLive } from './api';
import { Hint, Segments } from './ui';

/**
 * Skills and languages: what the user says an agent is good at, each scored 1
 * to 5. They work the same and are only listed apart. One that was given to
 * any agent can be given to every other, each with its own score.
 */

export type SkillKind = 'skill' | 'language';
export interface Skill { kind: SkillKind; name: string; score: number | null; remark: string; inherited: boolean }

export const SKILL_KINDS: Array<[SkillKind, title: string, example: string]> = [['skill', 'Skills', 'Add a skill'], ['language', 'Languages', 'Add a language']];
const SCORES = [1, 2, 3, 4, 5].map((score): [string, string] => [String(score), String(score)]);
const same = (one: string, other: string) => one.trim().toLowerCase() === other.trim().toLowerCase();

/** What is sent: those that were left without a name are not. */
export const namedSkills = (skills: Skill[]): Skill[] => skills.filter((skill) => skill.name.trim());

/** Everything an agent has as small chips, so that many take little room. One line under them adds one, or changes the chip that was picked. */
export function SkillFields({ skills, onChange }: { skills: Skill[]; onChange: (skills: Skill[]) => void }) {
  const known = useLive<Array<{ kind: SkillKind; name: string }>>('/skills', ['agents']);
  return (
    <div className="full skills helped">
      <Hint about="skills and languages">Type a name and pick a score from 1 to 5. Skills you gave to other agents are suggested, and each agent has its own score. Pick one that is there to change it, add a remark or remove it. Without a score, it is not shown to any agent.</Hint>
      {SKILL_KINDS.map(([kind, title, example]) => <SkillSection key={kind} kind={kind} title={title} example={example} skills={skills} known={(known.data ?? []).filter((one) => one.kind === kind).map((one) => one.name)} onChange={onChange} />)}
    </div>
  );
}

function SkillSection({ kind, title, example, skills, known, onChange }: { kind: SkillKind; title: string; example: string; skills: Skill[]; known: string[]; onChange: (skills: Skill[]) => void }) {
  const [name, setName] = useState('');
  /** Where the one being changed is among all of them, or null while adding. */
  const [at, setAt] = useState<number | null>(null);
  const list = useId();
  const open = at !== null && skills[at]?.kind === kind ? skills[at] : null;
  const set = (index: number, part: Partial<Skill>) => onChange(skills.map((skill, other) => (other === index ? { ...skill, ...part } : skill)));
  const add = (score: number | null) => {
    if (!name.trim()) return;
    const there = skills.findIndex((skill) => skill.kind === kind && same(skill.name, name));
    if (there < 0) onChange([...skills, { kind, name: known.find((one) => same(one, name)) ?? name.trim(), score, remark: '', inherited: false }]);
    else if (score) set(there, { score });
    setName('');
  };
  return (
    <section aria-label={title}>
      <h3>{title}</h3>
      {skills.some((skill) => skill.kind === kind) ? (
        <div className="row wrap skill-chips">{skills.map((skill, index) => (skill.kind === kind ? (
          <button key={index} type="button" className={`btn chipbtn ${skill === open ? 'on' : ''}`} aria-pressed={skill === open} title={skill.remark || undefined} onClick={() => setAt(skill === open ? null : index)}>{skill.name || 'No name'} {skill.score ? <strong>{skill.score}</strong> : <em>no score</em>}</button>
        ) : null))}</div>
      ) : null}
      {open ? (
        <div className="row wrap skill-line">
          <input className="grow" aria-label={`Name of the ${kind}`} value={open.name} maxLength={60} onChange={(event) => set(at!, { name: event.target.value })} />
          <Segments label={`Score for ${open.name}`} at={String(open.score ?? '')} items={SCORES} onPick={(score) => set(at!, { score: Number(score) })} />
          <input className="grow" aria-label={`Remark on ${open.name}`} value={open.remark} maxLength={200} placeholder="Remark, optional" onChange={(event) => set(at!, { remark: event.target.value })} />
          {open.inherited ? <span className="chip">Inherited</span> : null}
          <button type="button" className="btn link small" aria-label={`Remove ${open.name}`} onClick={() => { setAt(null); onChange(skills.filter((_one, other) => other !== at)); }}>Remove</button>
          <button type="button" className="btn link small" onClick={() => setAt(null)}>Done</button>
        </div>
      ) : (
        // Leaving the line with a name in it keeps the name, without a score.
        <div className="row skill-line" onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget)) add(null); }}>
          <input className="grow" aria-label={`Add a ${kind}`} list={list} value={name} maxLength={60} placeholder={example} onChange={(event) => setName(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Enter') { event.preventDefault(); add(null); } }} />
          <datalist id={list}>{known.filter((one) => !skills.some((skill) => same(skill.name, one))).map((one) => <option key={one} value={one} />)}</datalist>
          {/* Pressing a score leaves the cursor in the name, ready for the next. */}
          <div className={name.trim() ? '' : 'waiting'} onMouseDown={(event) => event.preventDefault()}><Segments label={`Score for the new ${kind}`} at="" items={SCORES} onPick={(score) => add(Number(score))} /></div>
        </div>
      )}
    </section>
  );
}

/** What an agent has a score for, to read. The best come first. */
export function SkillLists({ skills }: { skills: Skill[] }) {
  return <>{SKILL_KINDS.map(([kind, title]) => {
    const scored = skills.filter((skill) => skill.kind === kind && skill.score !== null).sort((a, b) => b.score! - a.score!);
    return scored.length ? <p key={kind} className="small"><strong>{title}:</strong> {scored.map((skill) => `${skill.name} ${skill.score}${skill.inherited ? ' (inherited)' : ''}`).join(', ')}</p> : null;
  })}</>;
}
