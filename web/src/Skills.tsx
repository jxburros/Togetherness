import { useLive } from './api';
import { Segments } from './ui';

/**
 * Skills and languages: what the user says an agent is good at, each scored 1
 * to 5. They work the same and are only listed apart. One that was given to
 * any agent can be given to every other, each with its own score.
 */

export type SkillKind = 'skill' | 'language';
export interface Skill { kind: SkillKind; name: string; score: number | null; remark: string; inherited: boolean }

export const SKILL_KINDS: Array<[SkillKind, title: string, example: string]> = [['skill', 'Skills', 'Such as: Editing'], ['language', 'Languages', 'Such as: Spanish or Python']];
const SCORES: Array<[string, string]> = [['', 'None'], ...[1, 2, 3, 4, 5].map((score): [string, string] => [String(score), String(score)])];

/** What is sent: rows that were never given a name are left out. */
export const namedSkills = (skills: Skill[]): Skill[] => skills.filter((skill) => skill.name.trim());

export function SkillFields({ skills, onChange }: { skills: Skill[]; onChange: (skills: Skill[]) => void }) {
  const known = useLive<Array<{ kind: SkillKind; name: string }>>('/skills', ['agents']);
  const set = (index: number, part: Partial<Skill>) => onChange(skills.map((skill, at) => (at === index ? { ...skill, ...part } : skill)));
  const add = (kind: SkillKind, name: string) => onChange([...skills, { kind, name, score: null, remark: '', inherited: false }]);
  const has = (name: string) => skills.some((skill) => skill.name.trim().toLowerCase() === name.toLowerCase());
  return (
    <div className="full skills">
      {SKILL_KINDS.map(([kind, title, example]) => {
        const others = (known.data ?? []).filter((one) => one.kind === kind && !has(one.name));
        return (
          <section key={kind} aria-label={title}>
            <h3>{title}</h3>
            {skills.map((skill, index) => (skill.kind === kind ? (
              <div className="skill-row" key={index}>
                <label>Name<input value={skill.name} autoFocus={!skill.name} maxLength={60} placeholder={example} onChange={(event) => set(index, { name: event.target.value })} /></label>
                <div className="field"><span>Score</span><Segments label={`Score for ${skill.name || `this ${kind}`}`} at={String(skill.score ?? '')} items={SCORES} onPick={(score) => set(index, { score: score ? Number(score) : null })} /></div>
                <label>Remark<input value={skill.remark} maxLength={200} placeholder="Optional" onChange={(event) => set(index, { remark: event.target.value })} /></label>
                <div className="row">
                  {skill.inherited ? <span className="chip">Inherited</span> : null}
                  <button type="button" className="btn link small" aria-label={`Remove ${skill.name || `this ${kind}`}`} onClick={() => onChange(skills.filter((_one, at) => at !== index))}>Remove</button>
                </div>
              </div>
            ) : null))}
            <div className="row wrap tags">
              <button type="button" className="btn" onClick={() => add(kind, '')}>New {kind}</button>
              {others.map((one) => <button key={one.name} type="button" className="btn chipbtn" aria-label={`Add the ${kind} ${one.name}`} onClick={() => add(kind, one.name)}>+ {one.name}</button>)}
            </div>
          </section>
        );
      })}
      <p className="hint">Scores go from 1 to 5. What you add here can be added to your other agents too, each with its own score. Without a score, it is not shown to any agent.</p>
    </div>
  );
}

/** What an agent has a score for, to read. */
export function SkillLists({ skills }: { skills: Skill[] }) {
  return <>{SKILL_KINDS.map(([kind, title]) => {
    const scored = skills.filter((skill) => skill.kind === kind && skill.score !== null);
    return scored.length ? (
      <div key={kind}><h3>{title}</h3>
        <ul className="plain">{scored.map((skill) => <li key={skill.name}><span>{skill.name}: <strong>{skill.score}/5</strong>{skill.remark ? <span className="muted">, “{skill.remark}”</span> : null}</span>{skill.inherited ? <span className="chip">Inherited</span> : null}</li>)}</ul>
      </div>
    ) : null;
  })}</>;
}
