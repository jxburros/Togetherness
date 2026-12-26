import { Hint } from './ui';

/** The same as server/model-settings.ts. */
export interface ModelSettings { effort?: string; fast?: true; temperature?: number | string; topP?: number | string; extra?: Record<string, unknown> | string }

const EFFORTS: Record<string, string> = { none: 'None', minimal: 'Minimal', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };

export interface SettableModel { model: string; efforts: string[]; sampling: boolean; fastRates: { input: number; output: number } | null; fastPossible: boolean; inputRate: number | null; outputRate: number | null }

const extraText = (extra: ModelSettings['extra']) => (typeof extra === 'string' ? extra : extra ? JSON.stringify(extra) : '');
const filled = (value: unknown) => value !== undefined && value !== '';

/** Without what was left empty. */
export function cleaned(settings: ModelSettings): ModelSettings {
  return { ...(settings.effort ? { effort: settings.effort } : {}), ...(settings.fast ? { fast: true } : {}), ...(filled(settings.temperature) ? { temperature: settings.temperature } : {}), ...(filled(settings.topP) ? { topP: settings.topP } : {}), ...(extraText(settings.extra).trim() ? { extra: settings.extra } : {}) };
}

/** What differs from the provider's own defaults, in words. Empty when nothing does. */
export function settingsLine(settings: ModelSettings): string {
  return [
    ...(settings.effort ? [`${(EFFORTS[settings.effort] ?? settings.effort).toLowerCase()} effort`] : []), ...(settings.fast ? ['fast'] : []),
    ...(filled(settings.temperature) ? [`temperature ${settings.temperature}`] : []), ...(filled(settings.topP) ? [`top P ${settings.topP}`] : []), ...(extraText(settings.extra).trim() ? [extraText(settings.extra)] : []),
  ].join(', ');
}

/** How an agent uses its model. Only what the model takes is offered. */
export function SettingsFields({ model, settings, onChange }: { model: SettableModel; settings: ModelSettings; onChange: (next: ModelSettings) => void }) {
  const set = (part: ModelSettings) => onChange({ ...settings, ...part });
  // One that was set for another model stays visible, so that it can be taken off.
  const efforts = settings.effort && !model.efforts.includes(settings.effort) ? [...model.efforts, settings.effort] : model.efforts;
  return (
    <>
      {efforts.length ? (
        <label>Effort
          <select value={settings.effort ?? ''} onChange={(event) => set({ effort: event.target.value || undefined })}><option value="">As the provider has it</option>{efforts.map((effort) => <option key={effort} value={effort}>{EFFORTS[effort]}</option>)}</select>
          <Hint about="effort">How much the model thinks before it answers. More takes longer and costs more, because thinking is billed as output. If a model does not take the one you choose, its provider refuses the call and the run says so.</Hint>
        </label>
      ) : null}
      {model.fastPossible ? (
        <label>Speed
          <select value={settings.fast ? 'fast' : ''} onChange={(event) => set({ fast: event.target.value ? true : undefined })}>
            <option value="">Standard{model.inputRate !== null ? `, $${model.inputRate} / $${model.outputRate}` : ''}</option>
            <option value="fast" disabled={!model.fastRates && !settings.fast}>Fast{model.fastRates ? `, $${model.fastRates.input} / $${model.fastRates.output}` : ', no price known'}</option>
          </select>
          <Hint about="speed">The provider's faster service, at a higher price for the same answers. The caps count the higher price. If the provider serves a call at its usual speed after all, the app may count more than you are billed. For a model without a price here, enter one under Providers if your provider offers it.</Hint>
        </label>
      ) : null}
      <details className="full">
        <summary className="small">More options of the model</summary>
        <div className="fields">
          {model.sampling || filled(settings.temperature) ? <label>Temperature<input type="number" min={0} max={2} step={0.1} value={settings.temperature ?? ''} placeholder="As the provider has it" onChange={(event) => set({ temperature: event.target.value })} /><Hint about="temperature">From 0 to 2. Lower is steadier, higher more varied.</Hint></label> : null}
          {model.sampling || filled(settings.topP) ? <label>Top P<input type="number" min={0} max={1} step={0.05} value={settings.topP ?? ''} placeholder="As the provider has it" onChange={(event) => set({ topP: event.target.value })} /></label> : null}
          <label className="full">Anything else, as JSON<input value={extraText(settings.extra)} placeholder={'{"top_k": 40}'} spellCheck={false} onChange={(event) => set({ extra: event.target.value })} />
            <Hint about="further options">Fields for the request, named as the provider names them, such as top_k, seed or, for Ollama, options with num_ctx. The app takes only fields it knows to be harmless: none that could give agents internet access, replace their tools or change the price unseen.</Hint></label>
        </div>
      </details>
    </>
  );
}
