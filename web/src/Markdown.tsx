import { memo, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';

export interface FileRef {
  path: string;
  start: number | null;
  end: number | null;
  revision: string | null;
}

export function refLabel(ref: FileRef): string {
  return ref.start === null ? ref.path : `${ref.path}:${ref.start}${ref.end !== null && ref.end !== ref.start ? `-${ref.end}` : ''}`;
}

const text = (node: ReactNode): string => (Array.isArray(node) ? node.map(text).join('') : typeof node === 'string' || typeof node === 'number' ? String(node) : '');

/**
 * What an agent or the user wrote, formatted. Raw HTML in it is ignored, and
 * links and images are shown as plain text, so nothing an agent writes can make
 * the page load an address. A file of this run in backticks opens in the viewer.
 */
export const Markdown = memo(function Markdown({ body, files, onOpen }: { body: string; files?: string; onOpen?: (ref: FileRef) => void }) {
  const known = new Set((files ?? '').split('\n'));
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        components={{
          a: ({ href, children }) => <span>{children}{href && text(children) !== href ? ` (${href})` : ''}</span>,
          img: ({ alt, src }) => <span className="muted">[image: {alt || String(src ?? '')}]</span>,
          table: ({ children }) => <div className="scroll"><table className="table small">{children}</table></div>,
          code: ({ children, className }) => {
            const value = text(children);
            const match = /^([^\s:#]+)(?:[:#]L?(\d+)(?:-L?(\d+))?)?$/.exec(value);
            if (!className && onOpen && match && known.has(match[1]!)) {
              const start = match[2] ? Number(match[2]) : null;
              return <button type="button" className="code-link" onClick={() => onOpen({ path: match[1]!, start, end: match[3] ? Number(match[3]) : start, revision: null })}><code>{value}</code></button>;
            }
            return <code className={className}>{children}</code>;
          },
        }}
      >{body}</ReactMarkdown>
    </div>
  );
});
