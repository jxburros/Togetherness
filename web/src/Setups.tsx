import { useState } from 'react';
import type { AgentView } from './Agents';
import { api, day, useAction, useLive } from './api';
import { AgentIcon } from './Blocks';
import { change, fillIn, startOver, undoReplace, useDraft, useDraftBegun, type RunForm } from './draft';

export interface SetupView { id: string; name: string; updatedAt: number; usedAt: number | null; form: RunForm; notes: string[] }

/** What goes into a setup: the form without a board that does not exist yet. */
const kept = (form: RunForm): RunForm => ({ ...form, board: form.board === 'new' ? '' : form.board });

/** Name a setup and choose whether it holds the directive. */
export function SaveSetup({ withDirective, onSave, onClose }: { withDirective: boolean; onSave: (name: string, directive: boolean) => Promise<void>; onClose: () => void }) {
  const [name, setName] = useState('');
  const [directive, setDirective] = useState(withDirective);
  const action = useAction();
  return (
    <form className="card form" onSubmit={(event) => { event.preventDefault(); void action.run(async () => { await onSave(name, directive); onClose(); }); }}>
      <h2>Save as a setup</h2>
      <p className="muted">Keeps the team, limits, folder choice and settings, for starting again from New run. Secrets are never saved.</p>
      <label className="full">Name<input autoFocus maxLength={60} value={name} onChange={(event) => setName(event.target.value)} /></label>
      <label className="check"><input type="checkbox" checked={directive} onChange={(event) => setDirective(event.target.checked)} /> Include the directive</label>
      {action.error ? <p className="error">{action.error}</p> : null}
      <div className="row">
        <button className="btn primary" disabled={action.busy || !name.trim()}>Save setup</button>
        <button type="button" className="btn" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

/** At the top of New run: start over, start from a setup, or save the form as one. */
export function SetupTools({ agents }: { agents: AgentView[] }) {
  const { draft, undo } = useDraft();
  const begun = useDraftBegun();
  const setups = useLive<SetupView[]>('/setups', ['setups', 'agents', 'folders', 'global-boards']);
  const [saving, setSaving] = useState(false);
  const [listed, setListed] = useState(false);
  const [updated, setUpdated] = useState(false);
  const action = useAction();
  const from = setups.data?.find((setup) => setup.id === draft.setup?.id);
  const differs = from && JSON.stringify({ ...from.form, directive: '' }) !== JSON.stringify({ ...kept(draft.form), directive: '' });
  return (
    <>
      <div className="row between wrap">
        <h1>New run</h1>
        <div className="row wrap">
          {setups.data?.length ? <button className="btn" aria-expanded={listed} onClick={() => setListed(!listed)}>Start from a setup</button> : null}
          <button className="btn" aria-expanded={saving} onClick={() => setSaving(!saving)}>Save setup</button>
          <button className="btn" disabled={!begun} onClick={startOver}>Start over</button>
        </div>
      </div>
      {undo ? <div className="notice" role="status">{undo.why} <button className="btn link" onClick={undoReplace}>Undo</button></div> : null}
      {draft.setup && from ? (
        <div className="notice">
          <span>From the setup <strong>{from.name}</strong>.</span>
          {differs ? <button className="btn chipbtn" disabled={action.busy} onClick={() => action.run(async () => { await api('PATCH', `/setups/${from.id}`, { form: { ...kept(draft.form), directive: from.form.directive ? draft.form.directive : '' } }); setUpdated(true); })}>Update setup with these changes</button> : updated ? <span className="muted">Updated.</span> : null}
        </div>
      ) : null}
      {draft.notes.length ? <div className="notice warn"><ul>{draft.notes.map((note) => <li key={note}>{note}</li>)}</ul><button className="btn chipbtn" onClick={() => change({ notes: [] })}>Got it</button></div> : null}
      {action.error ? <p className="error">{action.error}</p> : null}
      {saving ? <SaveSetup withDirective onClose={() => setSaving(false)} onSave={async (name, directive) => {
        const { id } = await api<{ id: string }>('POST', '/setups', { name, form: kept(draft.form), directive });
        change({ setup: { id, name } });
      }} /> : null}
      {listed && setups.data?.length ? (
        <ul className="list setups" aria-label="Saved setups">
          {setups.data.map((setup) => <SetupRow key={setup.id} setup={setup} agents={agents} onUse={() => { fillIn(setup.form, setup.notes, { id: setup.id, name: setup.name }); setListed(false); }} />)}
        </ul>
      ) : null}
    </>
  );
}

function SetupRow({ setup, agents, onUse }: { setup: SetupView; agents: AgentView[]; onUse: () => void }) {
  const [name, setName] = useState<string | null>(null);
  const action = useAction();
  const team = setup.form.agentIds.map((id) => agents.find((agent) => agent.id === id)).filter((agent): agent is AgentView => !!agent);
  return (
    <li className="setup-row">
      {name === null ? (
        <div><strong>{setup.name}</strong><div className="small muted">{setup.usedAt ? `Last used ${day(setup.usedAt)}` : 'Not used yet'}{setup.form.directive ? ', with a directive' : ''}</div></div>
      ) : (
        <form className="row" onSubmit={(event) => { event.preventDefault(); void action.run(async () => { await api('PATCH', `/setups/${setup.id}`, { name }); setName(null); }); }}>
          <input autoFocus aria-label="Name of the setup" maxLength={60} value={name} onChange={(event) => setName(event.target.value)} />
          <button className="btn chipbtn" disabled={!name.trim() || action.busy}>Save</button>
        </form>
      )}
      <div className="small faces">{team.length ? team.map((agent) => <span key={agent.id} className="face"><AgentIcon agent={agent} size={24} /> {agent.name}</span>) : <span className="muted">No agents</span>}</div>
      <div className="row wrap">
        <button className="btn primary chipbtn on" onClick={onUse} aria-label={`Use ${setup.name}`}>Use</button>
        <button className="btn link small" onClick={() => setName(name === null ? setup.name : null)}>{name === null ? 'Rename' : 'Cancel'}</button>
        <button className="btn link small" disabled={action.busy} onClick={() => action.run(() => api('POST', `/setups/${setup.id}/copy`))}>Copy</button>
        <button className="btn link small" disabled={action.busy} onClick={() => { if (window.confirm(`Delete the setup ${setup.name}? Runs and agents are not touched.`)) void action.run(() => api('DELETE', `/setups/${setup.id}`)); }}>Delete</button>
      </div>
      {action.error ? <p className="error small">{action.error}</p> : null}
    </li>
  );
}

/** On a run: fill in New run like this run, or keep it as a setup. */
export function useRunSetup(runId: string) {
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<string | null>(null);
  const action = useAction();
  return {
    buttons: (
      <>
        <button className="btn" disabled={action.busy} onClick={() => action.run(async () => {
          const { form, notes } = await api<{ form: RunForm; notes: string[] }>('GET', `/runs/${runId}/setup`);
          fillIn(form, notes);
          window.location.hash = '/new';
        })}>Use again</button>
        <button className="btn" aria-expanded={saving} onClick={() => { setSaving(!saving); setSaved(null); }}>Save as setup</button>
      </>
    ),
    below: (
      <>
        {action.error ? <p className="error">{action.error}</p> : null}
        {saved ? <div className="notice" role="status">Saved as the setup {saved}. Choose it on New run.</div> : null}
        {saving ? <SaveSetup withDirective={false} onClose={() => setSaving(false)} onSave={async (name, directive) => { await api('POST', '/setups', { name, runId, directive }); setSaved(name.trim()); }} /> : null}
      </>
    ),
  };
}

