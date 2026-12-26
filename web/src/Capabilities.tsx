/** Yes or no for each; one that is left out is not known. */
export type Capabilities = Record<string, boolean | undefined>;
export type CapabilityView = 'hidden' | 'own' | 'all';

/** The same ids as server/capabilities.ts. */
export const CAPABILITIES: Array<[id: string, title: string, hint: string]> = [
  ['text', 'Text', 'Reads and writes text'],
  ['tools', 'Tools', 'Has built-in tool calling'],
  ['reasoning', 'Reasoning', 'Thinks before it answers'],
  ['vision', 'Vision', 'Takes pictures'],
  ['documents', 'Documents', 'Takes PDF files'],
  ['audio', 'Audio', 'Takes sound'],
  ['video', 'Video', 'Takes video'],
  ['images', 'Image making', 'Produces pictures'],
];

export const CAPABILITY_VIEWS: Array<[CapabilityView, string, string]> = [
  ['hidden', 'Nobody', 'Agents are not told what any model can do, including their own.'],
  ['own', 'Each agent, about itself', 'Each agent is told its own, and that its teammates were not told. Whether it says so is up to it.'],
  ['all', 'Everyone', 'Each agent is told its own and every teammate\'s.'],
];

export function CapabilityList({ capabilities }: { capabilities: Capabilities }) {
  const known = CAPABILITIES.filter(([id]) => capabilities[id]).map(([, title]) => title);
  return <span>{known.join(', ') || 'None known'}</span>;
}

/** Ticks what was looked up for the model and keeps only the differences the user makes. */
export function CapabilityFields({ detected, byHand, onChange }: { detected: Capabilities; byHand: Capabilities; onChange: (next: Capabilities) => void }) {
  const unknown = CAPABILITIES.some(([id]) => detected[id] === undefined && byHand[id] === undefined);
  const changed = CAPABILITIES.some(([id]) => byHand[id] !== undefined);
  return (
    <fieldset className="capabilities">
      <legend>What this agent's model can do</legend>
      <div className="checks">
        {CAPABILITIES.map(([id, title, hint]) => {
          const status = byHand[id] !== undefined ? 'set by you' : detected[id] === undefined ? 'not known' : null;
          return (
            <label key={id} className="check">
              <input
                type="checkbox"
                checked={byHand[id] ?? detected[id] ?? false}
                onChange={(event) => {
                  const { [id]: _old, ...rest } = byHand;
                  onChange(event.target.checked === detected[id] ? rest : { ...rest, [id]: event.target.checked });
                }}
              />
              <span>{title} <span className="muted small">{hint}{status ? ` (${status})` : ''}</span></span>
            </label>
          );
        })}
      </div>
      <p className="hint">
        {unknown ? 'The app does not know everything about this model. Tick what it can do. ' : 'Filled in from the model. Change anything that is wrong. '}
        This describes the model and gives it no new tools. Without vision, an agent that looks at a page gets its text. A PDF, sound or video in the folder is only sent to an agent that can take it; for a PDF, others get its text.
      </p>
      {changed ? <button type="button" className="btn link small" onClick={() => onChange({})}>Undo my changes</button> : null}
    </fieldset>
  );
}
