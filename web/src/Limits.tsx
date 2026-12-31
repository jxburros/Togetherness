import { useId } from 'react';
import { Hint } from './ui';

export interface LimitValues {
  maxCalls: number;
  maxMinutes: number;
  costSoft: number;
  costHard: number;
  turnSteps: number;
  retries: number;
  boardWindow: number;
  digestSeconds: number;
  openingSeconds: number;
  secondChanceSeconds: number;
  maxFileKb: number;
  maxReadChars: number;
  maxPostChars: number;
  maxListEntries: number;
  maxWebPages: number;
}

export interface DefaultValues extends Omit<LimitValues, 'maxCalls' | 'maxMinutes'> {
  calls: number;
  minutes: number;
}

interface Field {
  label: string;
  hint: string;
  step?: string;
}

const FIELDS: Record<string, Field> = {
  maxCalls: { label: 'Model calls', hint: 'Every request counts, including local calls and retries.' },
  calls: { label: 'Model calls', hint: 'For the whole run, however many agents are on it.' },
  maxMinutes: { label: 'Minutes', hint: 'Active time; the clock stops while paused.', step: 'any' },
  minutes: { label: 'Minutes', hint: 'Active time; the clock stops while paused.', step: 'any' },
  costSoft: { label: 'Soft cost limit', hint: 'No new model call is sent once the run has cost this much; calls under way finish. 0 for no limit.', step: 'any' },
  costHard: { label: 'Hard cost limit', hint: 'Calls under way are canceled as well. 0 for no limit.', step: 'any' },
  turnSteps: { label: 'Calls per turn', hint: 'Most calls one agent makes before it lets others go first.' },
  retries: { label: 'Retries', hint: 'How often a failed call is sent again. Each time counts as a model call.' },
  digestSeconds: { label: 'General posts wait (seconds)', hint: 'How long a post to nobody in particular may wait before agents who are waiting are woken to read it. 0 wakes them at once.', step: 'any' },
  openingSeconds: { label: 'First post (seconds)', hint: 'How long each agent has for its first post before the next one goes.', step: 'any' },
  secondChanceSeconds: { label: 'Second chance (seconds)', hint: 'How long an agent that missed its first post has when asked again.', step: 'any' },
  boardWindow: { label: 'Board posts per briefing', hint: 'Recent posts shown at the start of a turn, besides notifications, when agents get posts in full.' },
  maxReadChars: { label: 'Longest read (characters)', hint: 'Whole lines, at least one. Set to 0 for unlimited.' },
  maxFileKb: { label: 'Largest file (KB)', hint: 'Bigger files cannot be read or written by agents.' },
  maxPostChars: { label: 'Longest post (characters)', hint: 'Longer content belongs in a file.' },
  maxListEntries: { label: 'Files listed', hint: 'Most files an agent is shown when it lists the folder.' },
  maxWebPages: { label: 'Internet pages', hint: 'Most pages the team may read online, on runs that allow it.' },
};

export const RUN_LIMIT_KEYS = ['maxCalls', 'maxMinutes', 'costSoft', 'costHard', 'turnSteps', 'retries', 'digestSeconds', 'openingSeconds', 'secondChanceSeconds', 'boardWindow', 'maxFileKb', 'maxReadChars', 'maxPostChars', 'maxListEntries', 'maxWebPages'] as const;
export const DEFAULT_KEYS = ['calls', 'minutes', 'costSoft', 'costHard', 'turnSteps', 'retries', 'digestSeconds', 'openingSeconds', 'secondChanceSeconds', 'boardWindow', 'maxFileKb', 'maxReadChars', 'maxPostChars', 'maxListEntries', 'maxWebPages'] as const;

/** Number inputs for a set of limits. Empty means "leave as it is" and shows the current value as a placeholder. */
export function LimitFields({ keys, values, placeholders, onChange }: {
  keys: readonly string[];
  values: Record<string, string>;
  placeholders: Record<string, number | undefined>;
  onChange: (next: Record<string, string>) => void;
}) {
  const prefix = useId();
  return (
    <div className="fields limits">
      {keys.map((key) => {
        const field = FIELDS[key]!;
        const id = `${prefix}-${key}`;
        return (
          <div className="field" key={key}>
            <label htmlFor={id}>{field.label}</label>
            <input
              id={id}
              type="number"
              min={0}
              step={field.step ?? 1}
              value={values[key] ?? ''}
              placeholder={placeholders[key] === undefined ? '' : key.startsWith('cost') && !placeholders[key] ? 'No limit' : String(placeholders[key])}
              onChange={(event) => onChange({ ...values, [key]: event.target.value })}
            />
            <Hint about={field.label}>{field.hint}</Hint>
          </div>
        );
      })}
    </div>
  );
}

/** Only the fields the user filled in, as numbers. */
export function filled(values: Record<string, string>): Record<string, number> {
  const result: Record<string, number> = {};
  for (const [key, value] of Object.entries(values)) if (value.trim() !== '') result[key] = Number(value);
  return result;
}
