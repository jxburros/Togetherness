import { diffLines } from 'diff';
import { useMemo } from 'react';

interface Line {
  kind: 'add' | 'del' | 'same' | 'gap';
  text: string;
}

const CONTEXT = 3;

/** Line diff with unchanged stretches collapsed to a few lines of context. */
export function Diff({ before, after }: { before: string; after: string }) {
  const lines = useMemo(() => {
    const all: Line[] = [];
    for (const part of diffLines(before, after)) {
      const kind: Line['kind'] = part.added ? 'add' : part.removed ? 'del' : 'same';
      const pieces = part.value.replace(/\n$/, '').split('\n');
      for (const text of pieces) all.push({ kind, text });
    }
    const keep = new Array<boolean>(all.length).fill(false);
    all.forEach((line, index) => {
      if (line.kind === 'same') return;
      for (let i = Math.max(0, index - CONTEXT); i <= Math.min(all.length - 1, index + CONTEXT); i += 1) keep[i] = true;
    });
    const shown: Line[] = [];
    let skipped = 0;
    all.forEach((line, index) => {
      if (keep[index]) {
        if (skipped) shown.push({ kind: 'gap', text: `${skipped} unchanged line${skipped === 1 ? '' : 's'}` });
        skipped = 0;
        shown.push(line);
      } else skipped += 1;
    });
    if (skipped && shown.length) shown.push({ kind: 'gap', text: `${skipped} unchanged line${skipped === 1 ? '' : 's'}` });
    return shown;
  }, [before, after]);

  if (before === after) return <div className="muted small">No difference.</div>;
  return (
    <pre className="diff">
      {lines.map((line, index) => (
        <div key={index} className={`dl ${line.kind}`}>
          <span className="sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : line.kind === 'gap' ? '…' : ' '}</span>
          {line.text || ' '}
        </div>
      ))}
    </pre>
  );
}
