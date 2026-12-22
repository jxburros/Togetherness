import { useEffect, useRef, useState } from 'react';
import { api } from './api';
import { refLabel, type FileRef } from './Markdown';

interface Content { path: string; content: string; revision: string; isLatest: boolean; latestExists: boolean }

/** A file over the page, scrolled to the lines a post pointed at, as they were when it was posted. */
export function FileViewer({ runId, target, onClose }: { runId: string; target: FileRef; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const marked = useRef<HTMLDivElement>(null);
  const [latest, setLatest] = useState(false);
  const [file, setFile] = useState<Content | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => { if (!dialog.current?.open) dialog.current?.showModal(); }, []);
  useEffect(() => {
    let current = true;
    const query = new URLSearchParams({ path: target.path });
    if (target.revision && !latest) query.set('revision', target.revision);
    setError(null);
    api<Content>('GET', `/runs/${runId}/file?${query}`)
      .then((result) => { if (current) setFile(result); })
      .catch((failure) => { if (current) { setFile(null); setError(failure instanceof Error ? failure.message : 'Could not load the file.'); } });
    return () => { current = false; };
  }, [runId, target, latest]);
  useEffect(() => { marked.current?.scrollIntoView({ block: 'center' }); }, [file]);

  const lines = file ? file.content.replace(/\n$/, '').split('\n') : [];
  const start = target.start ?? 0;
  const end = target.end ?? start;
  const older = target.revision && file && !file.isLatest;
  return (
    <dialog ref={dialog} className="viewer" aria-label={`File ${target.path}`} onClose={onClose} onClick={(event) => { if (event.target === dialog.current) dialog.current?.close(); }}>
      <div className="viewer-head">
        <strong>{refLabel(target)}</strong>
        <span className="small muted">
          {older ? 'As it was when this was posted. The file has changed since.' : latest && file && file.revision !== target.revision ? 'As it is now. The line numbers may have moved.' : ''}
        </span>
        <span className="spacer" />
        {older && file.latestExists ? <button className="btn chipbtn" onClick={() => setLatest(true)}>Show it as it is now</button> : null}
        {latest ? <button className="btn chipbtn" onClick={() => setLatest(false)}>Back to when it was posted</button> : null}
        <button className="btn chipbtn" autoFocus onClick={() => dialog.current?.close()}>Close</button>
      </div>
      {error ? <p className="error viewer-note">{error}</p> : null}
      {file && start > lines.length ? <p className="muted viewer-note">This version has only {lines.length} lines.</p> : null}
      {file ? (
        <div className="code" tabIndex={0}>
          {lines.map((line, index) => {
            const number = index + 1;
            const on = start > 0 && number >= start && number <= end;
            return <div key={number} ref={number === start ? marked : undefined} className={`cl ${on ? 'on' : ''}`}><span className="ln">{number}</span>{line || ' '}</div>;
          })}
        </div>
      ) : error ? null : <p className="muted viewer-note">Loading…</p>}
    </dialog>
  );
}
