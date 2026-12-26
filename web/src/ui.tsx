import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

/**
 * The parts every screen is put together from. Their looks are in styles.css,
 * which takes every size, distance, line and colour from the names at its top.
 */

/**
 * An explanation behind a question mark, in the top right corner of the field
 * or choice it is about. Opened, it takes its own place under that field, so
 * it never covers anything and also works by touch and with a screen reader.
 */
export function Hint({ children, about }: { children: ReactNode; /** What it explains, for screen readers. */ about?: string }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <>
      <button type="button" className="help" aria-expanded={open} aria-controls={id} aria-label={about ? `About ${about}` : 'What is this?'} onClick={() => setOpen(!open)}>?</button>
      <span id={id} className="hint told" hidden={!open}>{children}</span>
    </>
  );
}

/** One thing to choose: a tick box or a control with its name, and what it means behind a question mark. */
export function Choice({ title, hint, on, onToggle, disabled, children }: { title: string; hint?: ReactNode; /** For a tick box. */ on?: boolean; onToggle?: (on: boolean) => void; disabled?: boolean; children?: ReactNode }) {
  return (
    <div className="run-choice">
      {onToggle ? <label className="check"><input type="checkbox" checked={!!on} disabled={disabled} onChange={(event) => onToggle(event.target.checked)} /> {title}</label> : <span className="choice-title">{title}</span>}
      {hint ? <Hint about={title}>{hint}</Hint> : null}
      {children}
    </div>
  );
}

export interface TabItem<Key extends string> { key: Key; title: string; count?: number | string; /** Something in it differs from how it starts. */ marked?: boolean }

export function Tabs<Key extends string>({ items, at, onPick, label }: { items: Array<TabItem<Key>>; at: Key; onPick: (key: Key) => void; label: string }) {
  return (
    <div className="subtabs" role="group" aria-label={label}>
      {items.map((item) => (
        <button key={item.key} type="button" className={at === item.key ? 'on' : ''} aria-pressed={at === item.key} onClick={() => onPick(item.key)}>
          {item.title}{item.count !== undefined ? <span className="muted"> {item.count}</span> : null}{item.marked ? <span className="marked" title="Changed from the usual"><span className="visually-hidden"> (changed)</span></span> : null}
        </button>
      ))}
    </div>
  );
}

/** A few ways to see the same thing, of which one holds. */
export function Segments<Key extends string>({ items, at, onPick, label }: { items: Array<[Key, string]>; at: Key; onPick: (key: Key) => void; label: string }) {
  return <div className="row segments" role="group" aria-label={label}>{items.map(([key, title]) => <button key={key} type="button" className={`btn chipbtn ${at === key ? 'on' : ''}`} aria-pressed={at === key} onClick={() => onPick(key)}>{title}</button>)}</div>;
}

/** Something to do or choose on its own, over the page. Escape and a click beside it close it. */
export function Dialog({ title, wide, onClose, children, foot }: { title: string; wide?: boolean; onClose: () => void; children: ReactNode; foot?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className={`dialog ${wide ? 'wide' : ''}`} aria-label={title} onCancel={(event) => { event.preventDefault(); onClose(); }} onMouseDown={(event) => { if (event.target === ref.current) onClose(); }}>
      <div className="dialog-in">
        <header><h2>{title}</h2><button type="button" className="btn icon-btn" aria-label="Close" onClick={onClose}>×</button></header>
        <div className="dialog-body">{children}</div>
        {foot ? <footer>{foot}</footer> : null}
      </div>
    </dialog>
  );
}

/** Numbers side by side. */
export function Figures({ items }: { items: Array<[title: string, value: ReactNode, more?: ReactNode]> }) {
  return <dl className="figures">{items.map(([title, value, more]) => <div key={title}><dt>{title}</dt><dd>{value}</dd>{more ? <dd className="small muted">{more}</dd> : null}</div>)}</dl>;
}
