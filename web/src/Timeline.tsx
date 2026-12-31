import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as Key, type MouseEvent, type PointerEvent as Pointer, type RefObject } from 'react';
import { count, useLive } from './api';
import { AgentIcon, clothColor, cutColor, type Look } from './Blocks';
import { USER, type Post } from './Board';
import { AXIS, LABEL, LINE, fitted, layOut, most, placeOf, readable, spotAt, threadsOf, timesFor, zoomTo, zoomed, type Box, type Layout, type Placed, type Size, type Spot, type Zoom } from './timeline-layout';

/** What a post's author had in front of it; see server/seen.ts. */
interface Seen {
  postId: number; gatheredAt: number; turn: number; full: number[]; alert: number[]; available: number[]; meanwhile: number[]; after: number;
  files: { part: Array<{ path: string; revision: string; lines: string }>; full: Array<{ path: string; revision: string }>; alert: string[]; meanwhile: Array<{ path: string; by: string }> };
  earlier: Array<{ at: number; what: string }>;
}

type Agent = Look & { id: string; name: string };
/** A post on the grid, or a reply that somebody said they are writing. */
interface Item extends Placed { key: string; post: Post | null; name: string; repliesTo: number[] }
type State = 'sel' | 'front' | 'alert' | 'open' | 'later';

/** The names stay above the grid, and the times beside it. */
const HEADS = 50;
const TIMES = AXIS - 5;
/** Moving the pointer less than this is a click. */
const SLIP = 4;
/** From here on it opens on the newest posts instead of on all of them. */
const MANY = 60;

const plain = (body: string) => body.replace(/[`*_#>]+/g, '').replace(/\s+/g, ' ').trim();
const paint = (agent: Agent | null) => (agent ? { '--c': clothColor(agent.look), '--c2': cutColor(agent.look) } : { '--c': 'var(--accent)', '--c2': 'var(--text)', '--t': 'var(--accent-text)', '--t2': 'var(--bg)' }) as unknown as CSSProperties;
const seconds = (at: number) => new Date(at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

/** Hours and minutes alone: there is little room beside the grid. */
const short = (at: number) => new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }).replace(/[\s\u202f]*[ap]\.?m\.?$/i, '');

/** Posts and replies being written, without the runner's notices. */
function itemsOf(posts: Post[], now: number | null): Item[] {
  const shown = posts.filter((post) => post.kind !== 'system');
  const there = new Set(shown.map((post) => post.id));
  const items: Item[] = shown.map((post) => {
    const threads = post.threads.filter((id) => there.has(id));
    return {
      key: `p${post.id}`, post, id: post.id, by: post.authorId, name: post.authorId === USER ? 'You' : post.author,
      // A post without a prompt has no length of its own.
      start: Math.min(post.startedAt ?? post.at - 1, post.at - 1), end: post.at,
      // An answer to one of the runner's notices starts a thread of its own here.
      threads: threads.length ? threads : [post.id], repliesTo: post.repliesTo.filter((id) => there.has(id)), text: plain(post.body),
      tags: [...post.marks.filter((mark) => mark.kind === 'on_it').map((mark) => `${mark.authorId === USER ? 'You are' : `${mark.author} is`} ${mark.done ? 'done' : 'on it'}`), ...(post.unseen.length ? [`Not seen: ${post.unseen.map((id) => `#${id}`).join(', ')}`] : []), ...(threads.length > 1 ? [`Also in ${threads.slice(1).map((id) => `#${id}`).join(', ')}`] : [])],
    };
  });
  if (now !== null) {
    for (const item of [...items]) for (const mark of item.post!.marks) {
      if (mark.kind !== 'responding' || mark.done) continue;
      items.push({ key: `m${mark.id}`, post: null, id: Number.MAX_SAFE_INTEGER, by: mark.authorId, name: mark.authorId === USER ? 'You' : mark.author, start: Math.min(mark.at, now - 1), end: now, threads: item.threads, repliesTo: [item.id], text: 'is responding…', tags: [] });
    }
  }
  return items;
}

/** Loose curves from the selected post to what it answers and to its replies, and between its own copies. */
function Connections({ selected, boxes, fresh }: { selected: Item; boxes: Box<Item>[]; fresh: boolean }) {
  type Point = [number, number];
  const lines: Array<{ from: Point; a: Point; b: Point; to: Point; same?: boolean }> = [];
  const mine = boxes.filter((box) => box.item === selected);
  for (let i = 1; i < mine.length; i += 1) {
    const [a, b] = [mine[i - 1]!, mine[i]!];
    const drop = Math.min(46, 24 + Math.abs(b.x - a.x) / 14);
    lines.push({ same: true, from: [a.x + a.w * 0.58, a.y + a.h], a: [a.x + a.w * 0.8, a.y + a.h + drop], b: [b.x + b.w * 0.12, b.y + b.h + drop * 1.15], to: [b.x + b.w * 0.4, b.y + b.h] });
  }
  for (const c of boxes) for (const a of boxes) {
    if (a.thread !== c.thread || !c.item.repliesTo.includes(a.item.id) || (a.item !== selected && c.item !== selected)) continue;
    const gap = c.y - a.y - a.h;
    const between = boxes.some((box) => box !== a && box !== c && box.x === a.x && box.y >= a.y + a.h - 3 && box.y < c.y - 3);
    if (Math.abs(a.x - c.x) > 4) {
      const way = c.x > a.x ? 1 : -1;
      const start = way > 0 ? a.x + a.w : a.x;
      const end = way > 0 ? c.x + Math.min(26, c.w * 0.3) : c.x + c.w - Math.min(26, c.w * 0.3);
      const y = a.y + a.h - Math.min(16, a.h * 0.35);
      lines.push({ from: [start - way * 5, y], a: [start + way * Math.max(14, Math.abs(end - start) * 0.75), y - 3], b: [end + way * 7, c.y - Math.max(12, gap * 0.7)], to: [end, c.y + 4] });
    } else if (between) {
      // Around the posts in the way, on the side where nothing is.
      const way = a.last ? 1 : -1;
      const edge = way > 0 ? a.x + a.w : a.x;
      const bow = Math.min(24, 13 + (c.y - a.y) / 30);
      lines.push({ from: [edge - way * 5, a.y + a.h * 0.62], a: [edge + way * bow, a.y + a.h + gap * 0.12], b: [edge + way * bow * 1.25, c.y - gap * 0.12], to: [edge - way * 5, c.y + Math.min(22, c.h * 0.4)] });
    } else {
      const middle = Math.max(7, gap * 0.5);
      const x = a.x + a.w * 0.5;
      lines.push({ from: [x - 9, a.y + a.h - 5], a: [x - 15, a.y + a.h + middle], b: [x + 13, c.y - middle], to: [x + 5, c.y + 5] });
    }
  }
  return (
    <svg className={`tl-links ${fresh ? 'fresh-ink' : ''}`} aria-hidden="true">
      {lines.map((line, index) => {
        const d = `M${line.from}C${line.a} ${line.b} ${line.to}`;
        return (
          <g key={index}>
            <path className="halo" d={d} />
            <path className={line.same ? 'same' : 'ink'} pathLength={1} d={d} />
            <circle cx={line.from[0]} cy={line.from[1]} r={4.5} />
            {line.same ? null : <circle cx={line.to[0]} cy={line.to[1]} r={3} />}
          </g>
        );
      })}
    </svg>
  );
}

/** All of it in small, with a frame around the part in view. Drag the frame, or press anywhere to go there. */
function Overview({ layout, frame, colorOf, selected, onMove }: { layout: Layout<Item>; frame: RefObject<HTMLDivElement | null>; colorOf: (id: string) => CSSProperties; selected: Item | null; /** The middle of the view, as parts of the whole. */ onMove: (x: number, y: number) => void }) {
  const held = useRef<{ x: number; y: number } | null>(null);
  const at = (event: Pointer<HTMLDivElement>) => {
    const edge = event.currentTarget.getBoundingClientRect();
    return { x: (event.clientX - edge.left) / edge.width, y: (event.clientY - edge.top) / edge.height };
  };
  const down = (event: Pointer<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const press = at(event);
    const edge = event.currentTarget.getBoundingClientRect();
    const shown = frame.current!.getBoundingClientRect();
    const middle = { x: ((shown.left + shown.right) / 2 - edge.left) / edge.width, y: ((shown.top + shown.bottom) / 2 - edge.top) / edge.height };
    const inside = event.clientX >= shown.left && event.clientX <= shown.right && event.clientY >= shown.top && event.clientY <= shown.bottom;
    held.current = inside ? { x: middle.x - press.x, y: middle.y - press.y } : { x: 0, y: 0 };
    if (!inside) onMove(press.x, press.y);
  };
  const move = (event: Pointer<HTMLDivElement>) => {
    if (!held.current) return;
    const now = at(event);
    onMove(now.x + held.current.x, now.y + held.current.y);
  };
  const drop = () => { held.current = null; };
  const marks = useMemo(() => layout.boxes.map((box) => <rect key={`${box.item.key}-${box.thread}`} x={box.x} y={box.y} width={box.w} height={box.h} style={colorOf(box.item.by)} className={box.item === selected ? 'sel' : ''} />), [layout, selected]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="tl-map" aria-hidden="true" title="Drag the frame to move" onPointerDown={down} onPointerMove={move} onPointerUp={drop} onPointerCancel={drop}>
      <svg viewBox={`0 0 ${layout.width} ${layout.height}`} preserveAspectRatio="none">{marks}</svg>
      <div ref={frame} className="tl-frame" />
    </div>
  );
}

export function Timeline({ runId, live, posts, agents, onRead }: { runId: string; live: boolean; posts: Post[]; agents: Agent[]; /** Show a post on the board itself. */ onRead: (id: number) => void }) {
  const [zoom, setZoom] = useState<Zoom>(null);
  const [squeeze, setSqueeze] = useState(true);
  const [map, setMap] = useState(true);
  const [wholeWindow, setWholeWindow] = useState(false);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [fresh, setFresh] = useState(false);
  const [shutThreads, setShutThreads] = useState<Set<number>>(new Set());
  const [shutColumns, setShutColumns] = useState<Set<string>>(new Set());
  /** `room` counts the row for details as well, so that opening it does not change the size of everything. */
  const [size, setSize] = useState({ width: 0, height: 0, room: 0 });
  const [near, setNear] = useState({ from: -1000, to: 3000 });
  const work = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const view = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  const responding = live && posts.some((post) => post.marks.some((mark) => mark.kind === 'responding' && !mark.done));
  const items = useMemo(() => itemsOf(posts, responding ? Date.now() : null), [posts, responding]);
  const subject = useMemo(() => ({
    items, threads: threadsOf(items), shutThreads, shutColumns, squeeze,
    people: [...(items.some((item) => item.by === USER) ? [{ id: USER, name: 'You' }] : []), ...agents.map(({ id, name }) => ({ id, name }))],
  }), [items, agents, shutThreads, shutColumns, squeeze]);
  const fit = useMemo(() => (size.width && items.length ? fitted(subject, size.width, size.room - HEADS) : null), [subject, size.width, size.room, items.length]);
  const drawn = useMemo(() => (fit ? layOut(subject, zoomed(zoom, fit)) : null), [subject, fit, zoom]);
  const beyond = !!drawn && (drawn.width > size.width + 2 || drawn.height + HEADS > size.room + 2);

  // What the listeners below need to know, as of the last time it was drawn.
  const latest = useRef<{ drawn: Layout<Item> | null; fit: Size | null }>({ drawn: null, fit: null });
  latest.current = { drawn, fit };
  /** Where the view was last, since the page moves it by itself when the grid gets smaller. */
  const place = useRef({ left: 0, top: 0, end: false });
  /** What has to stay under the pointer while the grid changes size. */
  const hold = useRef<{ x: number; y: number; spot: Spot } | null>(null);

  const showFrame = () => {
    const [element, { drawn: now }] = [view.current, latest.current];
    if (!element || !now || !frame.current) return;
    const { scrollLeft, scrollTop, clientWidth, clientHeight } = element;
    const part = (from: number, length: number, all: number) => {
      const size = Math.min(1, Math.max(0.02, length / all));
      return [Math.min(1 - size, Math.max(0, from / all)), size] as const;
    };
    const [left, width] = part(scrollLeft, clientWidth, now.width);
    const [top, height] = part(scrollTop, clientHeight - HEADS, now.height);
    Object.assign(frame.current.style, { left: `${left * 100}%`, width: `${width * 100}%`, top: `${top * 100}%`, height: `${height * 100}%` });
  };
  const moved = () => {
    const element = view.current;
    if (!element?.clientWidth) return;
    place.current = { left: element.scrollLeft, top: element.scrollTop, end: element.scrollTop + element.clientHeight >= element.scrollHeight - 6 };
    // Only what is near the view is drawn.
    const from = Math.floor(element.scrollTop / 500) * 500 - 1000;
    const to = from + element.clientHeight + 2500;
    setNear((old) => (old.from === from && old.to === to ? old : { from, to }));
    showFrame();
  };
  /** Keep what is at a point of the view where it is, whatever happens to the size of the grid. */
  const keep = (clientX?: number, clientY?: number) => {
    const [element, { drawn: now }] = [view.current, latest.current];
    if (!element || !now) return;
    const edge = element.getBoundingClientRect();
    const x = clientX === undefined ? element.clientWidth / 2 : clientX - edge.left;
    const y = clientY === undefined ? element.clientHeight / 2 : clientY - edge.top;
    hold.current = { x, y, spot: spotAt(now, element.scrollLeft + x, element.scrollTop + y - HEADS) };
  };
  const zoomBy = (factor: number, clientX?: number, clientY?: number) => {
    keep(clientX, clientY);
    setZoom((old) => (latest.current.fit ? zoomTo(old, latest.current.fit, (old?.times ?? 1) * factor) : old));
  };

  useLayoutEffect(() => {
    const measure = () => {
      // Hidden while another part of the run is open.
      if (!view.current?.clientWidth) return;
      const next = { width: view.current.clientWidth, height: view.current.clientHeight, room: work.current!.clientHeight };
      setSize((old) => (old.width === next.width && old.height === next.height && old.room === next.room ? old : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(work.current!);
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, []);

  // These have to be able to stop the browser from zooming the whole page, which React's own listeners cannot.
  useEffect(() => {
    // Also over the overview.
    const element = stage.current!;
    const wheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const by = event.deltaMode ? event.deltaY * 16 : event.deltaY;
      zoomBy(Math.exp(-Math.max(-25, Math.min(25, by)) * 0.01), event.clientX, event.clientY);
    };
    let apart = 0;
    const fingers = ({ touches }: TouchEvent) => {
      const [a, b] = [touches[0]!, touches[1]!];
      return { apart: Math.max(20, Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)), x: (a.clientX + b.clientX) / 2, y: (a.clientY + b.clientY) / 2 };
    };
    const touch = (event: TouchEvent) => {
      if (event.touches.length !== 2) return;
      event.preventDefault();
      const now = fingers(event);
      if (event.type === 'touchmove' && apart) zoomBy(now.apart / apart, now.x, now.y);
      apart = now.apart;
    };
    element.addEventListener('wheel', wheel, { passive: false });
    element.addEventListener('touchstart', touch, { passive: false });
    element.addEventListener('touchmove', touch, { passive: false });
    return () => {
      element.removeEventListener('wheel', wheel);
      element.removeEventListener('touchstart', touch);
      element.removeEventListener('touchmove', touch);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Whenever the grid changes size, the same thing stays in view.
  const before = useRef<Layout<Item> | null>(null);
  const opening = useRef(true);
  useLayoutEffect(() => {
    const element = view.current!;
    const old = before.current;
    if (!drawn || old === drawn) return;
    before.current = drawn;
    if (!old && fit) {
      // Too much to read at once: on the newest posts, at a size that can be read.
      if (fit.room < 1 || fit.lane < 60 || items.length > MANY) setZoom(readable(fit)); else opening.current = false;
      return;
    }
    if (opening.current) {
      opening.current = false;
      // The newest, or the beginning of a short run that has ended.
      const last = live || items.length > MANY;
      const first = drawn.boxes.reduce<Box<Item> | null>((best, box) => (!best || (last ? box.item.end > best.item.end : box.item.start < best.item.start) ? box : best), null);
      element.scrollTo(first ? first.x + first.w / 2 - element.clientWidth / 2 : 0, last ? element.scrollHeight : 0);
      moved();
      return;
    }
    const held = hold.current;
    hold.current = null;
    if (live && !held && place.current.end) element.scrollTop = element.scrollHeight;
    else if (old) {
      const { x, y, spot } = held ?? { x: AXIS, y: HEADS + 40, spot: spotAt(old, place.current.left + AXIS, place.current.top + 40) };
      const to = placeOf(drawn, spot);
      element.scrollTo(to.x - x, to.y + HEADS - y);
    }
    moved();
  }, [drawn]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(moved, [size, map, beyond]); // eslint-disable-line react-hooks/exhaustive-deps

  // A chosen post comes into view, also from under the details that open for it.
  const reveal = useRef<string | null>(null);
  useEffect(() => {
    const element = view.current!;
    const box = reveal.current && drawn?.boxes.find((candidate) => candidate.item.key === reveal.current);
    if (!box) return;
    const inner = { left: element.scrollLeft + AXIS, right: element.scrollLeft + element.clientWidth - 10, top: element.scrollTop + LABEL, bottom: element.scrollTop + element.clientHeight - HEADS - 10 };
    const nudge = (from: number, to: number, low: number, high: number) => (from >= low && to <= high ? 0 : to - from > high - low ? from - low : from < low ? from - low - 20 : to - high + 20);
    const [x, y] = [nudge(box.x, box.x + box.w, inner.left, inner.right), nudge(box.y, box.y + box.h, inner.top, inner.bottom)];
    // One that is taller than the view and already fills it is fine as it is.
    const fills = box.y < inner.top && box.y + box.h > inner.bottom;
    if (x || (y && !fills)) element.scrollBy({ left: x, top: fills ? 0 : y, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [selectedKey, size.height]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !view.current?.clientWidth) return;
      if (selectedKey) setSelectedKey(null); else setWholeWindow(false);
    };
    window.addEventListener('keydown', escape);
    return () => window.removeEventListener('keydown', escape);
  }, [selectedKey]);

  // Taking hold of the grid with the mouse. Fingers already move it by themselves.
  const grip = useRef<{ x: number; y: number; left: number; top: number; moving: boolean } | null>(null);
  const slipped = useRef(false);
  const press = (event: Pointer<HTMLDivElement>) => {
    slipped.current = false;
    const element = view.current!;
    const edge = element.getBoundingClientRect();
    if (event.pointerType === 'touch' || event.button > 1 || event.clientX - edge.left > element.clientWidth || event.clientY - edge.top > element.clientHeight) return;
    // The middle button would otherwise scroll by itself.
    if (event.button === 1) event.preventDefault();
    grip.current = { x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop, moving: false };
  };
  const drag = (event: Pointer<HTMLDivElement>) => {
    const [from, element] = [grip.current, view.current!];
    if (!from) return;
    if (!event.buttons) return release();
    const [x, y] = [event.clientX - from.x, event.clientY - from.y];
    if (!from.moving) {
      if (Math.hypot(x, y) < SLIP) return;
      from.moving = true;
      slipped.current = true;
      element.setPointerCapture(event.pointerId);
      element.classList.add('moving');
    }
    element.scrollTo(from.left - x, from.top - y);
  };
  const release = () => { grip.current = null; view.current?.classList.remove('moving'); };

  const selected = items.find((item) => item.key === selectedKey) ?? null;
  const seen = useLive<Seen | null>(selected?.post ? `/runs/${runId}/posts/${selected.id}/seen` : null, []);
  const record = seen.data?.postId === selected?.id ? seen.data : null;
  const stateOf = (item: Item): State => {
    if (!selected || !selected.post) return item === selected ? 'sel' : 'front';
    if (item === selected) return 'sel';
    if (!record) return 'front';
    if (item.id > selected.id || record.meanwhile.includes(item.id)) return 'later';
    return record.full.includes(item.id) ? 'front' : record.alert.includes(item.id) ? 'alert' : 'open';
  };
  const choose = (key: string | null) => { reveal.current = key; setSelectedKey(key); setFresh(true); };
  /** Choose a post from the details, wherever it is, and open what it is folded into. */
  const goTo = (id: number) => {
    const item = items.find((candidate) => candidate.post && candidate.id === id);
    if (!item) return;
    const inside = subject.threads.filter((thread) => item.threads.includes(thread.id));
    if (inside.some((thread) => shutThreads.has(thread.id))) setShutThreads(new Set([...shutThreads].filter((thread) => !item.threads.includes(thread))));
    if (inside.some((thread) => shutColumns.has(thread.by))) setShutColumns(new Set([...shutColumns].filter((column) => !inside.some((thread) => thread.by === column))));
    choose(item.key);
  };
  /** Show one post as large as it needs to be. */
  const closeUp = (key: string) => {
    const [box, element] = [drawn?.boxes.find((candidate) => candidate.item.key === key), view.current!];
    if (!box || !fit) return;
    // Its top left corner goes near the top left of the view.
    hold.current = { x: AXIS + 40, y: HEADS + 50, spot: spotAt(drawn!, box.x, box.y) };
    const { lane, room } = drawn!.size;
    const times = Math.max(1, timesFor(Math.min(380, element.clientWidth - 120) / lane), 14 / room);
    if (times > 1.01) setZoom((old) => zoomTo(old, fit, (old?.times ?? 1) * times));
    else element.scrollTo({ left: box.x - AXIS - 40, top: box.y - 50 });
  };
  const flip = <T,>(set: Set<T>, value: T) => { const next = new Set(set); if (!next.delete(value)) next.add(value); return next; };
  const keepUnder = (event: MouseEvent<HTMLElement>) => { const edge = event.currentTarget.getBoundingClientRect(); keep(edge.left + 4, Math.max(edge.top, view.current!.getBoundingClientRect().top + HEADS)); };
  const flipThread = (event: MouseEvent<HTMLElement>, id: number) => { keepUnder(event); setShutThreads(flip(shutThreads, id)); };
  const agentOf = (id: string) => agents.find((agent) => agent.id === id) ?? null;
  const recorded = posts.some((post) => post.startedAt !== null);
  const isNear = (top: number, height: number) => top + height > near.from && top < near.to;

  const range = zoom || fit ? Math.log(most(zoom?.base ?? fit!)) : 1;
  const level = zoom ? Math.max(0, Math.min(100, (Math.log(zoom.times) / range) * 100)) : 0;
  const keys = (event: Key<HTMLDivElement>) => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === '+' || event.key === '=') zoomBy(1.4);
    else if (event.key === '-') zoomBy(1 / 1.4);
    else if (event.key === '0') setZoom(null);
    else return;
    event.preventDefault();
  };

  return (
    <div className={`timeline ${wholeWindow ? 'whole' : ''}`}>
      <div className="row wrap tl-tools">
        <div className="row" role="group" aria-label="Zoom">
          <button className="btn chipbtn" aria-label="Zoom out" disabled={!zoom} onClick={() => zoomBy(1 / 1.4)}>−</button>
          <input type="range" aria-label="Zoom" min={0} max={100} step={1} value={level} disabled={!fit} onChange={(event) => { const to = Math.exp((Number(event.target.value) / 100) * range); keep(); setZoom((old) => (fit ? zoomTo(old, fit, to) : old)); }} />
          <button className="btn chipbtn" aria-label="Zoom in" disabled={!fit || level > 99.5} onClick={() => zoomBy(1.4)}>+</button>
          <button className={`btn chipbtn ${zoom ? '' : 'on'}`} aria-pressed={!zoom} onClick={() => setZoom(null)}>Fit all</button>
        </div>
        <label className="check small"><input type="checkbox" checked={squeeze} onChange={(event) => setSqueeze(event.target.checked)} /> Squeeze quiet stretches</label>
        <label className="check small"><input type="checkbox" checked={map} onChange={(event) => setMap(event.target.checked)} /> Overview</label>
        {subject.threads.length > 1 ? <button className="btn chipbtn" onClick={() => { keep(); setShutThreads(shutThreads.size ? new Set() : new Set(subject.threads.map((thread) => thread.id))); }}>{shutThreads.size ? 'Open threads' : 'Collapse threads'}</button> : null}
        <button className="btn chipbtn" aria-pressed={wholeWindow} onClick={() => setWholeWindow(!wholeWindow)}>{wholeWindow ? 'Leave whole window' : 'Whole window'}</button>
        <span className="small muted tl-hint">Drag to move. Ctrl and wheel, or pinch, to zoom.</span>
      </div>
      {items.length && !recorded ? <p className="small muted">This run is from before the app recorded when prompts were gathered, so each post is shown at the time it was made and nothing is known about what its author had seen.</p> : null}
      <div ref={work} className="tl-work">
        <div ref={stage} className="tl-stage">
          <div ref={view} className="tl-view" role="group" aria-label="Timeline of posts" tabIndex={0} onScroll={moved} onKeyDown={keys}
            onPointerDown={press} onPointerMove={drag} onPointerUp={release} onPointerCancel={release}
            onClickCapture={(event) => { if (slipped.current) { slipped.current = false; event.stopPropagation(); } }}
            onClick={(event) => { if (!(event.target as HTMLElement).closest('button')) choose(null); }}>
            {!items.length ? <p className="muted">No posts yet.</p> : null}
            {drawn ? (
              <>
                <div className="tl-heads" style={{ width: Math.max(drawn.width, size.width) }}>
                  <div className="tl-corner" />
                  {drawn.columns.map((column) => {
                    const agent = agentOf(column.id);
                    return (
                      <button key={column.id} className={`tl-head ${column.width < 112 ? 'slim' : ''}`} style={{ left: column.x, width: column.width - Math.min(4, column.width / 8) }} aria-expanded={!column.shut} title={`${column.shut ? 'Open' : 'Collapse'} ${column.name === 'You' ? 'your' : `${column.name}’s`} column`} onClick={(event) => { keepUnder(event); setShutColumns(flip(shutColumns, column.id)); }}>
                        <span className="tl-name">{agent ? <AgentIcon agent={agent} size={column.width < 112 ? 24 : 32} /> : <span className="icon tl-you" />}<span>{column.name}</span></span>
                      </button>
                    );
                  })}
                </div>
                <div className={`tl-grid ${drawn.size.lane < 60 ? 'tiny' : drawn.size.lane < 100 ? 'snug' : ''}`} style={{ height: drawn.height, width: Math.max(drawn.width, size.width) }}>
                  <div className="tl-times" style={{ width: TIMES }}>
                    {ticksOf(drawn, items).filter((tick) => isNear(tick.y, 1)).map((tick) => <span key={tick.at} style={{ top: tick.y }}>{tick.at % 60_000 ? `:${(tick.at / 1000) % 60}`.replace(/:(.)$/, ':0$1') : short(tick.at)}</span>)}
                    {selected?.post && record ? <span className="prompt" title={`Prompt gathered at ${seconds(record.gatheredAt)}`} style={{ top: drawn.y(record.gatheredAt) }}>{short(record.gatheredAt)}</span> : null}
                  </div>
                  {selected?.post && record ? <div className="tl-after" style={{ top: drawn.y(record.gatheredAt) }} /> : null}
                  {drawn.columns.map((column) => <div key={column.id} className="tl-col" style={{ left: column.x - 5 }} />)}
                  {ticksOf(drawn, items).filter((tick) => isNear(tick.y, 1)).map((tick) => <div key={tick.at} className="tl-tick" style={{ top: tick.y }} />)}
                  {drawn.size.room < 0.6 ? null : drawn.quiet.filter((gap) => isNear(drawn.y(gap.from), 30)).map((gap) => <div key={gap.from} className="tl-quiet" style={{ top: drawn.y(gap.from) + 5 }}><span>About {count(Math.max(1, Math.round((gap.to - gap.from) / 60_000)), 'minute')} with no posts</span></div>)}
                  {drawn.columns.flatMap((column) => (column.shut ? [] : column.threads.map((thread) => {
                    const shut = shutThreads.has(thread.id);
                    const [top, x] = [drawn.y(thread.start), column.x + thread.x];
                    const height = Math.max(drawn.size.room < 1 ? 4 : 12, drawn.y(thread.end) - top);
                    if (!isNear(top - LABEL, height + LABEL)) return null;
                    return (
                      <div key={`${column.id}${thread.id}`}>
                        {drawn.size.room < 0.8 ? null : <button className="tl-fold" style={{ left: x, top: top - LABEL - 2 }} aria-expanded={!shut} aria-label={`${shut ? 'Open' : 'Collapse'} thread ${thread.id}`} onClick={(event) => flipThread(event, thread.id)}>{shut ? (drawn.size.lane < 14 ? '+' : `+${thread.items.length}`) : drawn.size.lane < 60 ? '−' : `− Thread #${thread.id}`}</button>}
                        {shut ? <button className="tl-strip" style={{ ...paint(agentOf(column.id)), left: x, width: thread.width, top, height }} title={`Thread #${thread.id}, ${count(thread.items.length, 'post')}`} aria-label={`Open thread ${thread.id}, ${count(thread.items.length, 'post')}`} onClick={(event) => flipThread(event, thread.id)} /> : null}
                      </div>
                    );
                  })))}
                  {drawn.boxes.filter((entry) => isNear(entry.y, entry.h) || entry.item === selected).map(({ item, thread, x, y, w, h }) => {
                    const state = stateOf(item);
                    const narrow = w === 14;
                    let lines = Math.floor((h - 30) / LINE);
                    const tags = item.tags.filter(() => lines > 1 && lines-- > 0);
                    const words = !narrow && h >= 15 && w >= 16;
                    return (
                      <button key={`${item.key}-${thread}`} className={`${narrow ? 'tl-strip' : `tl-post ${h < 26 ? 'low' : ''} ${item.post ? '' : 'writing'}`} ${state}`} aria-pressed={item === selected} onClick={() => choose(item === selected ? null : item.key)} onDoubleClick={() => { choose(item.key); closeUp(item.key); }}
                        aria-label={`${item.post ? `#${item.id} ` : ''}${item.name}: ${item.text.slice(0, 200)}`} title={narrow || lines < 1 ? `${item.post ? `#${item.id} ` : ''}${item.name}: ${item.text.slice(0, 200)}` : undefined} style={{ ...paint(agentOf(item.by)), left: x, width: w, top: y, height: h }}>
                        {words ? <span className="tl-in"><span className="tl-no">{item.post && w >= 24 ? `#${item.id}` : ''}</span><b>{item.name}</b>{lines > 0 ? <span className="tl-text" style={{ WebkitLineClamp: lines }}>{item.text.slice(0, 1200)}</span> : null}{tags.map((tag) => <span key={tag} className="tl-tag">{tag}</span>)}</span> : null}
                      </button>
                    );
                  })}
                  {live ? <div className="tl-mark" style={{ top: drawn.height - 20 }}><span className="now">Now</span></div> : null}
                  {selected ? <Connections key={selected.key} selected={selected} boxes={drawn.boxes} fresh={fresh} /> : null}
                </div>
                {/* So that the end of the grid can be moved out from under the overview. */}
                {beyond && map ? <div className="tl-spare" /> : null}
              </>
            ) : null}
          </div>
          {drawn && beyond && map ? <Overview layout={drawn} frame={frame} selected={selected} colorOf={(id) => paint(agentOf(id))} onMove={(x, y) => {
            const element = view.current!;
            element.scrollTo(x * drawn.width - element.clientWidth / 2, y * drawn.height - (element.clientHeight - HEADS) / 2);
          }} /> : null}
        </div>
        {selected ? <Details item={selected} seen={record} loading={!!selected.post && !seen.data && !seen.error && recorded} items={items} agentOf={agentOf} onChoose={goTo} onRead={onRead} onCloseUp={() => closeUp(selected.key)} onClose={() => choose(null)} /> : null}
      </div>
    </div>
  );
}

/** Round times, at the first step that leaves room between them. */
function ticksOf(layout: Layout<Item>, items: Item[]): Array<{ at: number; y: number }> {
  const first = items.reduce((least, item) => Math.min(least, item.start), Infinity);
  const until = items.reduce((last, item) => Math.max(last, item.end), 0);
  const step = [5, 10, 30, 60, 120, 300, 600, 1800, 3600, 14_400, 86_400].map((s) => s * 1000).find((ms) => (ms / 1000) * layout.size.scale >= 34) ?? 86_400_000;
  const ticks: Array<{ at: number; y: number }> = [];
  for (let at = Math.ceil(first / step) * step; at <= until && ticks.length < 5000; at += step) {
    const gap = layout.quiet.find((stretch) => at > stretch.from && at < stretch.to);
    if (gap) { at = Math.max(at, Math.floor(gap.to / step) * step); continue; }
    const y = layout.y(at);
    if (!ticks.length || y - ticks.at(-1)!.y >= 24) ticks.push({ at, y });
  }
  return ticks;
}

/** What is known about the selected post, in a row of its own under the grid. */
function Details({ item, seen, loading, items, agentOf, onChoose, onRead, onCloseUp, onClose }: { item: Item; seen: Seen | null; loading: boolean; items: Item[]; agentOf: (id: string) => Agent | null; onChoose: (id: number) => void; onRead: (id: number) => void; onCloseUp: () => void; onClose: () => void }) {
  const byId = new Map(items.filter((other) => other.post).map((other) => [other.id, other]));
  const agent = agentOf(item.by);
  const { post } = item;
  const order = [...byId.keys()].sort((a, b) => a - b);
  const [previous, next] = post ? [order[order.indexOf(item.id) - 1], order[order.indexOf(item.id) + 1]] : [];
  const answers = post ? items.filter((other) => other.post && other.repliesTo.includes(item.id)).map((other) => other.id) : [];
  const refs = (title: string, state: State, ids: number[], files: string[] = []) => {
    const shown = ids.filter((id) => byId.has(id));
    return shown.length || files.length ? (
      <section>
        <h3>{title}</h3>
        <div className="tl-refs">
          {shown.map((id) => { const other = byId.get(id)!; return <button key={id} className={state} style={paint(agentOf(other.by))} title={other.text.slice(0, 300)} onClick={() => onChoose(id)}>#{id} {other.name}</button>; })}
          {files.map((file) => <span key={file}>{file}</span>)}
        </div>
      </section>
    ) : null;
  };
  return (
    <div className="tl-panel" key={item.key}>
      <div className="row wrap tl-panel-head">
        <div className="tl-who" aria-live="polite">{agent ? <AgentIcon agent={agent} size={32} /> : <span className="icon tl-you" />}<span>{item.name} {post ? `#${item.id}` : item.name === 'You' ? 'are responding' : 'is responding'}</span></div>
        <span className="small muted">{post?.startedAt ? `Prompt gathered ${seconds(post.startedAt)}, posted ${seconds(post.at)}` : post ? `Posted ${seconds(post.at)}` : `Since ${seconds(item.start)}`}</span>
        <span className="spacer" />
        {post ? <>
          <button className="btn chipbtn" disabled={previous === undefined} onClick={() => onChoose(previous!)}>Previous post</button>
          <button className="btn chipbtn" disabled={next === undefined} onClick={() => onChoose(next!)}>Next post</button>
          <button className="btn chipbtn" onClick={onCloseUp}>Zoom to it</button>
          <button className="btn chipbtn" onClick={() => onRead(item.id)}>Read it on the board</button>
        </> : null}
        <button className="btn chipbtn" onClick={onClose}>Close</button>
      </div>
      <div className="tl-facts">
        {post ? <section className="tl-words"><p>{item.text}</p></section> : null}
        {refs(post ? 'Replies to' : 'Replying to', 'front', item.repliesTo)}
        {refs('Answered by', 'front', answers)}
        {refs('Written without seeing', 'later', post?.unseen ?? [])}
        {loading ? <p className="muted">Loading…</p> : null}
        {post?.authorId === USER ? <p className="muted">Your posts have no prompt, so there is nothing to compare.</p> : null}
        {seen ? (
          <>
            {refs(`In front of ${item.name}`, 'front', seen.full, seen.files.full.map((file) => file.path))}
            {refs('Part of it', 'front', [], seen.files.part.map(file => file.path+' ('+file.lines+')'))}
            {refs('Alert only, not opened', 'alert', seen.alert, seen.files.alert)}
            {refs('There, but no alert', 'open', seen.available)}
            {refs(`Arrived while ${item.name} was writing`, 'later', seen.meanwhile, seen.files.meanwhile.map((file) => `${file.path} (${file.by})`))}
            {seen.earlier.length ? <section><h3>Earlier in this turn</h3><div className="small tl-earlier">{seen.earlier.slice(-12).map((entry, index) => <div key={index}>{seconds(entry.at)} {entry.what}</div>)}</div></section> : null}
            {seen.after ? <p className="small muted">{count(seen.after, 'more post')} came after #{item.id}.</p> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

/** One agent's posts in order, each once, with what it did in between. */
export function ByAgent({ posts, agents, activity, onRead }: { posts: Post[]; agents: Agent[]; activity: Array<{ id: number; at: number; agent: string | null; kind: string; summary: string }>; onRead: (id: number) => void }) {
  const [who, setWho] = useState<string | null>(null);
  const agent = agents.find((candidate) => candidate.id === who) ?? agents[0];
  if (!agent) return null;
  const names = new Map(posts.map((post) => [post.id, post.authorId === USER ? 'you' : post.author]));
  const mine = posts.filter((post) => post.authorId === agent.id);
  const did = activity.filter((entry) => entry.agent === agent.name && !['turn', 'provider', 'run', 'post'].includes(entry.kind));
  const steps = (from: number, to: number) => did.filter((entry) => entry.at > from && entry.at <= to);
  const Steps = ({ entries }: { entries: typeof did }) => (entries.length > 5
    ? <details className="steps small muted"><summary>{count(entries.length, 'step')}</summary>{entries.map((entry) => <div key={entry.id}>{seconds(entry.at)} {entry.summary}</div>)}</details>
    : <div className="steps small muted">{entries.map((entry) => <div key={entry.id}>{seconds(entry.at)} {entry.summary}</div>)}</div>);
  return (
    <div className="by-agent">
      <div className="row wrap" role="group" aria-label="Agent">
        {agents.map((candidate) => <button key={candidate.id} className={`btn chipbtn face ${candidate === agent ? 'on' : ''}`} aria-pressed={candidate === agent} onClick={() => setWho(candidate.id)}><AgentIcon agent={candidate} size={20} /> {candidate.name}</button>)}
      </div>
      {mine.map((post, index) => (
        <div key={post.id}>
          <Steps entries={steps(mine[index - 1]?.at ?? 0, post.at)} />
          <article className="by-post" style={paint(agent)}>
            <div className="small"><strong>#{post.id}</strong> {post.startedAt ? `${seconds(post.startedAt)} to ` : ''}{seconds(post.at)}{post.repliesTo.length ? `, replies to ${post.repliesTo.map((id) => `#${id} (${names.get(id) ?? 'somebody'})`).join(', ')}` : ', started a thread'}</div>
            <p>{plain(post.body).slice(0, 700)}{plain(post.body).length > 700 ? '…' : ''}</p>
            {post.unseen.length ? <div className="small"><strong>Written without seeing {post.unseen.map((id) => `#${id} (${names.get(id) ?? 'somebody'})`).join(', ')}</strong></div> : null}
            <button className="btn link small flush" onClick={() => onRead(post.id)}>Read it on the board</button>
          </article>
        </div>
      ))}
      {mine.length ? null : <p className="muted">{agent.name} has not posted.</p>}
      <Steps entries={steps(mine.at(-1)?.at ?? 0, Infinity)} />
    </div>
  );
}
