import { useState } from 'react';
import { useLive } from './api';
import { Dialog } from './ui';

interface Part { key: string; title: string; note?: string; count?: number; bytes?: number; off?: boolean }

const size = (bytes: number) => (bytes >= 1e6 ? `${(bytes / 1e6).toFixed(bytes >= 1e7 ? 0 : 1)} MB` : `${Math.max(1, Math.round(bytes / 1000))} KB`);

/** Ways to have the rest, rather than something of it. */
const FORMS = ['report', 'data'];
type Way = 'report' | 'all' | 'some';

/** Download a run or an agent: something to read, everything, or parts of it. `path` is where its export is; `query` narrows it, to one run for example. */
export function ExportPanel({ path, title, query = '', children, onClose }: { path: string; title: string; query?: string; children?: React.ReactNode; onClose: () => void }) {
  const { data, error } = useLive<Part[]>(`${path}/parts${query && `?${query}`}`, []);
  const parts = data ?? [];
  const hasReport = parts.some((part) => part.key === 'report');
  const [picked, setPicked] = useState<Way | null>(null);
  const way: Way = picked ?? (hasReport ? 'report' : 'all');
  // What the user changed, over what is ticked at first: another run can have parts this list did not.
  const [ticks, setTicks] = useState<Record<string, boolean>>({});
  const content = parts.filter((part) => !FORMS.includes(part.key));
  // Your own notes only go along when you tick them.
  const usual = content.filter((part) => !part.off);
  // Transcripts and the log repeat what the report has, and are most of the size.
  const readable = usual.filter((part) => !['transcripts', 'log'].includes(part.key));
  const chosen = way === 'all' ? parts.filter((part) => !part.off)
    : way === 'report' ? parts.filter((part) => part.key === 'report' || readable.includes(part)) : parts.filter((part) => ticks[part.key] ?? !part.off);
  const bytes = chosen.reduce((sum, part) => sum + (part.bytes ?? 0), 0);
  const about = (part: Part) => [part.count, part.bytes ? size(part.bytes) : null].filter((item) => item !== null && item !== undefined).join(' · ');
  const ways: Array<[Way, string, string]> = [
    ...(hasReport ? [['report', 'To read', 'A page for any browser that works offline, with the files and pictures it shows. Without transcripts and the activity log.'] as [Way, string, string]] : []),
    ['all', 'Everything', hasReport ? 'The page to read, every part on its own, and all of it as data for other programs.' : 'Every part on its own, and all of it as data for other programs.'],
    ['some', 'Choose parts', 'Tick what you want.'],
  ];
  const ready = chosen.some((part) => !FORMS.includes(part.key));
  return (
    <Dialog title={title} onClose={onClose} foot={(
      <>
        <span className="small muted grow">{bytes ? `About ${size(bytes)} before zipping. ` : ''}It holds what the agents read, so look through it before you share it.</span>
        {ready ? <a className="btn primary" download href={`/api${path}?${query && `${query}&`}parts=${chosen.map((part) => part.key).join(',')}`}>Download</a> : <button className="btn primary" disabled>Download</button>}
      </>
    )}>
      {children}
      {error ? <p className="error">{error}</p> : null}
      {!data && !error ? <p className="muted">Loading…</p> : null}
      {data ? (
        <div className="ways" role="radiogroup" aria-label="What to download">
          {ways.map(([key, name, what]) => (
            <label key={key} className="way"><input type="radio" name="export-way" checked={way === key} onChange={() => setPicked(key)} /><span><strong>{name}</strong><span className="small muted">{what}</span></span></label>
          ))}
        </div>
      ) : null}
      {data && way === 'some' ? (
        <ul className="part-list">
          {[...content, ...parts.filter((part) => FORMS.includes(part.key))].map((part) => (
            <li key={part.key}><label className="check"><input type="checkbox" checked={ticks[part.key] ?? !part.off} onChange={(event) => setTicks({ ...ticks, [part.key]: event.target.checked })} /><span>{part.title}</span></label><span className="small muted">{part.note}</span><span className="small muted num">{about(part)}</span></li>
          ))}
        </ul>
      ) : null}
    </Dialog>
  );
}
