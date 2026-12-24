import { memo, useContext, type ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkBreaks from 'remark-breaks';
import remarkGfm from 'remark-gfm';
import { ChartBlock, HandoffPlace, Shown } from './Handoff';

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
 * the page load an address. Inside a handoff, pictures and charts are shown,
 * from the app's own copies. A file of this run in backticks opens in the viewer.
 */
export const Markdown = memo(function Markdown({ body, files, onOpen }: { body: string; files?: string; onOpen?: (ref: FileRef) => void }) {
  const place = useContext(HandoffPlace);
  const known = new Set((files ?? '').split('\n'));
  return (
    <div className="md">
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkBreaks]}
        // Nothing is loaded from these addresses as they are; look:12 would be dropped.
        urlTransform={place ? (url) => url : undefined}
        components={{
          a: ({ href, children }) => {
            const file = String(href ?? '').replace(/^\.\//, '');
            if (place && onOpen && known.has(file)) return <button type="button" className="code-link" onClick={() => onOpen({ path: file, start: null, end: null, revision: null })}>{children}</button>;
            return <span>{children}{href && text(children) !== href ? ` (${href})` : ''}</span>;
          },
          img: ({ alt, src }) => place ? <Shown place={place} src={String(src ?? '')} caption={alt ?? ''} /> : <span className="muted">[image: {alt || String(src ?? '')}]</span>,
          table: ({ children }) => <div className="scroll"><table className="table small">{children}</table></div>,
          pre: ({ children }) => {
            const inner = (children as { props?: { className?: string; children?: ReactNode } } | null)?.props;
            return place && inner?.className === 'language-chart' ? <ChartBlock source={text(inner.children)} /> : <pre>{children}</pre>;
          },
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
