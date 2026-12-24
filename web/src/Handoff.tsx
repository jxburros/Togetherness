import { createContext, useState } from 'react';
import { Chart, CHART_STYLE, readChart } from '../../server/chart';
import { api, useAction } from './api';
import { Markdown, type FileRef } from './Markdown';

export interface Extras { start: Array<{ path: string; label: string; kind: 'page' | 'program'; args: string[] }>; page: string | null }

/** Where a handoff's pictures and sounds come from: the app's own copies. */
export const HandoffPlace = createContext<{ runId: string; handoffId: number } | null>(null);

/** A picture, sound, video or PDF a handoff shows. Only the app's own copies are ever loaded. */
export function Shown({ place, src, caption }: { place: { runId: string; handoffId: number }; src: string; caption: string }) {
  const [broken, setBroken] = useState(false);
  const look = /^look:(\d+)$/i.exec(src.trim());
  let path = src.trim().replace(/^\.\//, '');
  try { path = decodeURIComponent(path); } catch { /* A % that is part of the name. */ }
  const url = look ? `/api/runs/${place.runId}/looks/${look[1]}` : `/api/runs/${place.runId}/handoffs/${place.handoffId}/file?path=${encodeURIComponent(path)}`;
  if (broken) return <span className="muted">[not available: {caption || path}]</span>;
  const fail = () => setBroken(true);
  const kind = /\.(mp3|wav|ogg|oga|opus|flac|m4a)$/i.test(path) ? 'audio' : /\.(mp4|mov|webm)$/i.test(path) ? 'video' : /\.pdf$/i.test(path) ? 'pdf' : 'image';
  return (
    <span className="shown">
      {kind === 'audio' ? <audio controls preload="metadata" src={url} aria-label={caption || path} onError={fail} />
        : kind === 'video' ? <video controls preload="metadata" src={url} aria-label={caption || path} onError={fail} />
          : kind === 'pdf' ? <a className="btn" href={url} target="_blank" rel="noreferrer">Open {path}</a>
            : <img src={url} alt={caption} loading="lazy" onError={fail} />}
      {caption ? <span className="caption">{caption}</span> : null}
    </span>
  );
}

export function ChartBlock({ source }: { source: string }) {
  const chart = readChart(source);
  return typeof chart === 'string' ? <pre><code>{source}</code></pre> : <><style>{CHART_STYLE}</style><Chart chart={chart} /></>;
}

export function HandoffText({ runId, handoff, files, onOpen }: { runId: string; handoff: { id: number; body: string }; files: string; onOpen: (ref: FileRef) => void }) {
  return <HandoffPlace.Provider value={{ runId, handoffId: handoff.id }}><Markdown body={handoff.body} files={files} onOpen={onOpen} /></HandoffPlace.Provider>;
}

interface Result { output: string; error: string | null; notes: string[]; ms: number }

/** Opens or runs what the team made. */
export function StartButtons({ runId, handoffId, start, cleared }: { runId: string; handoffId: number; start: Extras['start']; cleared: boolean }) {
  const action = useAction();
  const [running, setRunning] = useState<number | null>(null);
  const [result, setResult] = useState<(Result & { label: string }) | null>(null);
  if (!start.length) return null;
  if (cleared) return <p className="muted start-with">This handoff could start {start.map((one) => one.label).join(', ')}, but the run's folder was cleared.</p>;
  const run = (index: number) => action.run(async () => {
    setRunning(index);
    setResult(null);
    try { setResult({ ...await api<Result>('POST', `/runs/${runId}/handoffs/${handoffId}/start/${index}`), label: start[index]!.label }); } finally { setRunning(null); }
  });
  return (
    <div className="start-with">
      <div className="row wrap">
        {start.map((one, index) => (one.kind === 'page'
          ? <a key={index} className="btn primary big" href={`/open/${runId}/${handoffId}/${index}`} target="_blank" rel="noreferrer" title={`Opens ${one.path} in a new tab`}>{one.label}</a>
          : <button key={index} className="btn primary big" disabled={action.busy} title={`Runs ${one.path}`} onClick={() => run(index)}>{running === index ? 'Running…' : one.label}</button>))}
      </div>
      {action.error ? <p className="error">{action.error}</p> : null}
      {result ? (
        <div className="program-result" role="status">
          <strong>{result.label}</strong> <span className="muted small">{result.error === null ? 'finished' : 'failed'} after {(result.ms / 1000).toFixed(1)} s</span>
          <pre>{result.output || '(it printed nothing)'}</pre>
          {result.error === null ? null : <pre className="error">{result.error}</pre>}
          {result.notes.map((note) => <p key={note} className="small muted">{note}</p>)}
        </div>
      ) : null}
    </div>
  );
}

/** A page of the team's own, in place of the text. */
export function HandoffPage({ runId, handoffId }: { runId: string; handoffId: number }) {
  const url = `/open/${runId}/${handoffId}/page`;
  return (
    <div className="handoff-page">
      <iframe src={url} title="The team's handoff page" />
      <a className="small" href={url} target="_blank" rel="noreferrer">Open this page on its own</a>
    </div>
  );
}
