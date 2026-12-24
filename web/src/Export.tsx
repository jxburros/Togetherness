import { useState } from 'react';
import { useLive } from './api';

interface Part { key: string; title: string; note?: string; count?: number; bytes?: number; off?: boolean }

const size = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/** Ways to have the rest, rather than something of it. */
const FORMS = ['report', 'data'];

/** Choose what of a run or an agent to download. `path` is where its export is; `query` narrows it, to one run for example. */
export function ExportPanel({ path, title, query = '', children, onClose }: { path: string; title: string; query?: string; children?: React.ReactNode; onClose: () => void }) {
  const { data: parts, error } = useLive<Part[]>(`${path}/parts${query && `?${query}`}`, []);
  // What the user changed, and what holds for the rest: another run can have parts this list did not.
  const [rest, setRest] = useState(true);
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const on = (part: Part) => ticks[part.key] ?? (rest && !part.off);
  const chosen = (parts ?? []).filter(on);
  // Your own notes are never ticked along with the rest.
  const all = (value: boolean) => { setRest(value); setTicks({}); };
  const bytes = chosen.reduce((sum, part) => sum + (part.bytes ?? 0), 0);
  const content = chosen.filter((part) => !FORMS.includes(part.key));
  const line = (part: Part) => (
    <label key={part.key} className="check part">
      <input type="checkbox" checked={on(part)} onChange={(event) => setTicks({ ...ticks, [part.key]: event.target.checked })} />
      <span>
        <strong>{part.title}</strong> <span className="small muted nowrap">{[part.count, part.bytes ? `about ${size(part.bytes)}` : null].filter((item) => item !== null && item !== undefined).join(', ')}</span>
        {part.note ? <span className="small muted part-note">{part.note}</span> : null}
      </span>
    </label>
  );
  return (
    <div className="card form">
      <h2>{title}</h2>
      {children}
      {error ? <p className="error">{error}</p> : null}
      {parts ? (
        <>
          <div className="checks">{parts.filter((part) => FORMS.includes(part.key)).map(line)}</div>
          <div className="row wrap export-head"><h3>What to include</h3><button className="btn link small" onClick={() => all(true)}>Tick all</button><button className="btn link small" onClick={() => all(false)}>Untick all</button></div>
          <div className="checks">{parts.filter((part) => !FORMS.includes(part.key)).map(line)}</div>
        </>
      ) : error ? null : <p className="muted">Loading…</p>}
      <p className="small muted">What you leave out is also left out of {parts?.some((part) => part.key === 'report') ? 'the report and the data' : 'the data'}. One document on its own comes as a plain file, anything more as a zip{bytes >= 1e6 ? `; this is about ${size(bytes)} before zipping` : ''}. Read it before you share it.</p>
      <div className="row">
        {content.length
          ? <a className="btn primary" download href={`/api${path}?${query && `${query}&`}parts=${chosen.map((part) => part.key).join(',')}`}>Download</a>
          : <button className="btn primary" disabled>Download</button>}
        <button className="btn" onClick={onClose}>Close</button>
      </div>
    </div>
  );
}
