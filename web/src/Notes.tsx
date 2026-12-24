import { useState } from 'react';
import { api, dateTime, useAction } from './api';
import { Markdown } from './Markdown';

export interface Note { id: number; body: string; at: number; changedAt: number | null }

/** Your own notes about an agent, newest first. */
export function NotesPanel({ agentId, name, notes }: { agentId: string; name: string; notes: Note[] }) {
  const [draft, setDraft] = useState('');
  const action = useAction();
  return (
    <div className="reading notes">
      <p className="muted">Only you see these. {name} and its teammates are never shown them or told about them.</p>
      <form className="composer" onSubmit={(event) => { event.preventDefault(); void action.run(async () => { await api('POST', `/agents/${agentId}/notes`, { body: draft }); setDraft(''); }); }}>
        <textarea rows={4} aria-label={`New note about ${name}`} placeholder={`What you want to remember about ${name}`} value={draft} onChange={(event) => setDraft(event.target.value)} />
        {action.error ? <p className="error">{action.error}</p> : null}
        <div><button className="btn primary" disabled={action.busy || !draft.trim()}>Add note</button></div>
      </form>
      <div className="entries">{notes.map((note) => <NoteCard key={note.id} note={note} />)}</div>
    </div>
  );
}

function NoteCard({ note }: { note: Note }) {
  const [draft, setDraft] = useState<string | null>(null);
  const action = useAction();
  const when = dateTime(note.at);
  return (
    <article className="entry">
      <div className="post-head"><span className="muted small">{when}{note.changedAt ? `, changed ${dateTime(note.changedAt)}` : ''}</span></div>
      {draft === null ? <Markdown body={note.body} /> : <textarea autoFocus rows={5} aria-label={`Note from ${when}`} value={draft} onChange={(event) => setDraft(event.target.value)} />}
      <div className="row wrap small moderate">
        {draft === null ? <>
          <button className="btn link small flush" aria-label={`Edit the note from ${when}`} onClick={() => setDraft(note.body)}>Edit</button>
          <button className="btn link small" disabled={action.busy} aria-label={`Delete the note from ${when}`} onClick={() => { if (window.confirm('Delete this note for good?')) void action.run(() => api('DELETE', `/agent-notes/${note.id}`)); }}>Delete</button>
        </> : <>
          <button className="btn primary" disabled={action.busy || !draft.trim()} onClick={() => action.run(async () => { await api('PATCH', `/agent-notes/${note.id}`, { body: draft }); setDraft(null); })}>Save</button>
          <button className="btn" onClick={() => setDraft(null)}>Cancel</button>
        </>}
        {action.error ? <span className="error">{action.error}</span> : null}
      </div>
    </article>
  );
}
