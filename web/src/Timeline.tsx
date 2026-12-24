import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { count, useLive } from './api';
import { AgentIcon, clothColor, cutColor, type Look } from './Blocks';
import { USER, type Post } from './Board';

/** What a post's author had in front of it; see server/seen.ts. */
interface Seen {
  postId: number; gatheredAt: number; turn: number; full: number[]; alert: number[]; available: number[]; meanwhile: number[]; after: number;
  files: { full: Array<{ path: string; revision: string }>; alert: string[]; meanwhile: Array<{ path: string; by: string }> };
  earlier: Array<{ at: number; what: string }>;
}

type Agent = Look & { id: string; name: string };
/** A post on the grid, or a reply that somebody said they are writing. */
interface Item { key: string; post: Post | null; id: number; by: string; name: string; start: number; end: number; threads: number[]; repliesTo: number[]; text: string; tags: string[] }
interface Thread { id: number; by: string; start: number; end: number; items: Array<{ item: Item; lane: number }>; lanes: number; x: number; width: number }
interface Column { id: string; name: string; agent: Agent | null; shut: boolean; threads: Thread[]; x: number; width: number }
interface Box { item: Item; thread: number; x: number; y: number; w: number; h: number; last: boolean }
type State = 'sel' | 'front' | 'alert' | 'open' | 'later';

/** Nothing for this long is squeezed. */
const QUIET_MS = 120_000;
const QUIET_PX = 34;
const AXIS = 54;
const TOP = 30;
const LABEL = 22;
const ZOOMS = ['Fit', 'Taller', 'Tallest'] as const;
/** From here on the older threads start out collapsed, and the newest are in view first. */
const MANY = 60;
const KEEP_OPEN = 12;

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
      tags: [...post.marks.filter((mark) => mark.kind === 'on_it').map((mark) => `${mark.authorId === USER ? 'You are' : `${mark.author} is`} ${mark.done ? 'done' : 'on it'}`), ...(threads.length > 1 ? [`Also in ${threads.slice(1).map((id) => `#${id}`).join(', ')}`] : [])],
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

function threadsOf(items: Item[]): Thread[] {
  const threads = new Map<number, Item[]>();
  for (const item of items) for (const id of item.threads) threads.set(id, [...(threads.get(id) ?? []), item]);
  return [...threads].map(([id, members]) => {
    const sorted = [...members].sort((a, b) => a.start - b.start || a.id - b.id);
    // Side by side when they were being written at the same time.
    const ends: number[] = [];
    const placed = sorted.map((item) => {
      let lane = ends.findIndex((end) => end <= item.start);
      if (lane < 0) lane = ends.length;
      ends[lane] = item.end;
      return { item, lane };
    });
    const root = members.find((item) => item.id === id) ?? sorted[0]!;
    return { id, by: root.by, start: sorted[0]!.start, end: Math.max(...sorted.map((item) => item.end)), items: placed, lanes: ends.length, x: 0, width: 0 };
  }).sort((a, b) => a.start - b.start);
}

/** Everything across is measured in lanes, so that the grid can be made to fit any width. */
function across(threads: Thread[], people: Array<{ id: string; name: string; agent: Agent | null }>, lane: number, shutThreads: Set<number>, shutColumns: Set<string>): { columns: Column[]; width: number } {
  let x = AXIS;
  // Below a lane that can hold a number, everything else shrinks along with it.
  const small = Math.min(1, lane / 18);
  const [between, apart, folded, least] = [4 * small, 10 * small, 24 * small, 30 * small];
  const columns = people.map(({ id, name, agent }) => {
    const column: Column = { id, name, agent, shut: shutColumns.has(id), threads: [], x, width: 0 };
    let inner = least;
    if (!column.shut) {
      for (const from of threads) {
        if (from.by !== id) continue;
        const thread = { ...from, width: shutThreads.has(from.id) ? folded : from.lanes * (lane + between) - between };
        // The first place that is free for as long as the thread lasts.
        const beside = column.threads.filter((other) => other.end > thread.start && thread.end > other.start);
        thread.x = [0, ...beside.map((other) => other.x + other.width + apart)].sort((a, b) => a - b)
          .find((place) => beside.every((other) => place >= other.x + other.width + apart - 0.01 || place + thread.width + apart <= other.x + 0.01))!;
        inner = Math.max(inner, thread.x + thread.width);
        column.threads.push(thread);
      }
    } else column.threads = threads.filter((thread) => thread.by === id);
    column.width = inner + 12 * small;
    x += column.width;
    return column;
  });
  return { columns, width: x };
}

/**
 * Where each moment is, from top to bottom. Time runs evenly, except that quiet
 * stretches are squeezed and that a post always gets room for its author's
 * name: then that moment is stretched for everyone, so that boxes are side by
 * side only when their posts really were written at the same time.
 */
function down(columns: Column[], items: Item[], scale: number, least: (item: Item) => number, squeeze: boolean): { y: (at: number) => number; quiet: Array<{ from: number; to: number }>; height: number } {
  const moments = [...new Set(items.flatMap((item) => [item.start, item.end]))].sort((a, b) => a - b);
  const position = new Map<number, number>();
  const quiet: Array<{ from: number; to: number }> = [];
  const ending = new Map<number, Item[]>();
  for (const item of items) ending.set(item.end, [...(ending.get(item.end) ?? []), item]);
  // A thread's label needs room below the thread above it.
  const after = new Map<number, number[]>();
  for (const column of columns) for (const thread of column.threads) for (const other of column.threads) if (other.end <= thread.start) after.set(thread.start, [...(after.get(thread.start) ?? []), other.end]);
  let busyUntil = -Infinity;
  const starting = new Map<number, number>();
  for (const item of items) starting.set(item.start, Math.max(starting.get(item.start) ?? 0, item.end));
  let last = TOP;
  moments.forEach((at, index) => {
    const before = moments[index - 1];
    let y = TOP;
    if (before !== undefined) {
      const silent = squeeze && busyUntil <= before && at - before > QUIET_MS;
      if (silent) quiet.push({ from: before, to: at });
      y = last + (silent ? QUIET_PX + LABEL : ((at - before) / 1000) * scale);
    }
    for (const item of ending.get(at) ?? []) y = Math.max(y, position.get(item.start)! + least(item));
    for (const end of after.get(at) ?? []) y = Math.max(y, position.get(end)! + LABEL + 5);
    position.set(at, y);
    last = y;
    busyUntil = Math.max(busyUntil, starting.get(at) ?? -Infinity);
  });
  const y = (at: number) => {
    const known = position.get(at);
    if (known !== undefined) return known;
    let low = 0;
    let high = moments.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (moments[middle]! < at) low = middle + 1; else high = middle;
    }
    const [a, b] = [moments[low - 1], moments[low]];
    if (a === undefined) return TOP;
    if (b === undefined) return last;
    return position.get(a)! + ((at - a) / (b - a)) * (position.get(b)! - position.get(a)!);
  };
  return { y, quiet, height: last };
}

/** Loose curves from the selected post to what it answers and to its replies, and between its own copies. */
function Connections({ selected, boxes, fresh }: { selected: Item; boxes: Box[]; fresh: boolean }) {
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

export function Timeline({ runId, live, posts, agents, onRead }: { runId: string; live: boolean; posts: Post[]; agents: Agent[]; /** Show a post on the board itself. */ onRead: (id: number) => void }) {
  const [zoom, setZoom] = useState(0);
  const [squeeze, setSqueeze] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [fresh, setFresh] = useState(false);
  const [flipped, setFlipped] = useState<Set<number>>(new Set());
  const [shutColumns, setShutColumns] = useState<Set<string>>(new Set());
  const [size, setSize] = useState({ width: 0, room: 600, bar: 0 });
  const box = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ from: 0, to: 3000 });

  useLayoutEffect(() => {
    const element = box.current!;
    const measure = () => {
      const top = element.getBoundingClientRect().top + window.scrollY;
      setSize((old) => {
        const next = { width: element.clientWidth, room: window.innerHeight - Math.min(top, 330) - 50 - 60, bar: document.querySelector('.controls')?.clientHeight ?? 0 };
        return old.width === next.width && old.room === next.room && old.bar === next.bar ? old : next;
      });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    window.addEventListener('resize', measure);
    // Only what is near the window is drawn.
    const scrolled = () => {
      const from = Math.floor(-element.getBoundingClientRect().top / 500) * 500 - 1000;
      setView((old) => (old.from === from ? old : { from, to: from + window.innerHeight + 2500 }));
    };
    scrolled();
    window.addEventListener('scroll', scrolled, { passive: true });
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', scrolled);
    };
  }, []);
  useEffect(() => {
    const clear = (event: KeyboardEvent) => { if (event.key === 'Escape') setSelectedKey(null); };
    window.addEventListener('keydown', clear);
    return () => window.removeEventListener('keydown', clear);
  }, []);

  const responding = live && posts.some((post) => post.marks.some((mark) => mark.kind === 'responding' && !mark.done));
  const items = useMemo(() => itemsOf(posts, responding ? Date.now() : null), [posts, responding]);
  const threads = useMemo(() => threadsOf(items), [items]);
  const people = useMemo(() => {
    const known = agents.map((agent) => ({ id: agent.id, name: agent.name, agent }));
    return [...(items.some((item) => item.by === USER) ? [{ id: USER, name: 'You', agent: null }] : []), ...known];
  }, [items, agents]);
  const old = useMemo(() => new Set(items.length > MANY ? [...threads].sort((a, b) => b.end - a.end).slice(KEEP_OPEN).map((thread) => thread.id) : []), [items.length > MANY, threads]);
  const shutThreads = useMemo(() => new Set(threads.map((thread) => thread.id).filter((id) => old.has(id) !== flipped.has(id))), [threads, old, flipped]);

  const drawn = useMemo(() => {
    if (!size.width || !items.length) return null;
    let lane = 230;
    while (lane > 1 && across(threads, people, lane, shutThreads, shutColumns).width > size.width) lane -= lane > 120 ? 4 : lane > 18 ? 1 : 0.5;
    const { columns } = across(threads, people, lane, shutThreads, shutColumns);
    const tiny = lane < 60;
    const between = Math.min(4, (4 * lane) / 18);
    // A post that is folded away needs no room.
    const shows = new Set(columns.flatMap((column) => (column.shut ? [] : column.threads.filter((thread) => !shutThreads.has(thread.id)).flatMap((thread) => thread.items.map(({ item }) => item)))));
    const least = (item: Item) => (!shows.has(item) ? 0 : tiny ? 17 : item.by === USER && item.post ? 52 : 29);
    // As tall as there is room for, but no more than a short run is worth.
    let fit = 9;
    let result = down(columns, items, fit, least, squeeze);
    while (fit > 0.1 && result.height > size.room) result = down(columns, items, fit *= 0.88, least, squeeze);
    const scale = [fit, Math.max(1.65, fit * 1.6), Math.max(2.5, fit * 2.6)][zoom]!;
    if (zoom) result = down(columns, items, scale, least, squeeze);
    const { y, quiet, height } = result;
    const boxes: Box[] = [];
    for (const column of columns) for (const thread of column.threads) {
      if (column.shut) for (const { item } of thread.items) boxes.push({ item, thread: thread.id, x: column.x + 7, y: y(item.start), w: 14, h: Math.max(5, y(item.end) - y(item.start)), last: true });
      else if (!shutThreads.has(thread.id)) for (const { item, lane: at } of thread.items) boxes.push({ item, thread: thread.id, x: column.x + thread.x + at * (lane + between), y: y(item.start), w: lane, h: y(item.end) - y(item.start) - 2, last: at === thread.lanes - 1 });
    }
    // The first round step that leaves room between the times.
    const first = items.reduce((least, item) => Math.min(least, item.start), Infinity);
    const until = items.reduce((most, item) => Math.max(most, item.end), 0);
    const step = [60, 120, 300, 600, 1800, 3600, 14_400, 86_400].map((s) => s * 1000).find((ms) => (ms / 1000) * scale >= 34) ?? 86_400_000;
    const ticks: Array<{ at: number; y: number }> = [];
    for (let at = Math.ceil(first / step) * step; at <= until && ticks.length < 600; at += step) {
      const gap = quiet.find((stretch) => at > stretch.from && at < stretch.to);
      if (gap) { at = Math.max(at, Math.floor(gap.to / step) * step); continue; }
      const top = y(at);
      if (!ticks.length || top - ticks.at(-1)!.y >= 24) ticks.push({ at, y: top });
    }
    return { columns, lane, tiny, boxes, ticks, y, quiet, height: height + 40 };
  }, [items, threads, people, size, zoom, squeeze, shutThreads, shutColumns]);

  // The newest first, when there is more than fits.
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !drawn) return;
    opened.current = true;
    if (items.length > MANY && drawn.height > size.room + 100) box.current?.querySelector('.tl-end')?.scrollIntoView({ block: 'end' });
  }, [drawn, items.length, size.room]);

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
  const choose = (key: string | null) => { setSelectedKey(key); setFresh(true); };
  const flip = <T,>(set: Set<T>, value: T) => { const next = new Set(set); if (!next.delete(value)) next.add(value); return next; };
  const agentOf = (id: string) => agents.find((agent) => agent.id === id) ?? null;
  const recorded = posts.some((post) => post.startedAt !== null);
  const near = (top: number, height: number) => top + height > view.from && top < view.to;

  return (
    <div className="timeline">
      <div className="row wrap tl-tools">
        <div className="row" role="group" aria-label="Size">
          <button className="btn chipbtn" aria-label="Make it shorter" disabled={zoom === 0} onClick={() => setZoom(zoom - 1)}>−</button>
          <span className="small" aria-live="polite">{ZOOMS[zoom]}</span>
          <button className="btn chipbtn" aria-label="Make it taller" disabled={zoom === 2} onClick={() => setZoom(zoom + 1)}>+</button>
        </div>
        <label className="check"><input type="checkbox" checked={squeeze} onChange={(event) => setSqueeze(event.target.checked)} /> Squeeze quiet stretches</label>
        {old.size ? <button className="btn chipbtn" onClick={() => setFlipped(shutThreads.size ? new Set(old) : new Set())}>{shutThreads.size ? 'Open every thread' : 'Collapse older threads'}</button> : null}
      </div>
      {items.length && !recorded ? <p className="small muted">This run is from before the app recorded when prompts were gathered, so each post is shown at the time it was made and nothing is known about what its author had seen.</p> : null}
      <div className="tl-work">
        <div ref={box} className="tl-view" role="group" aria-label="Timeline of posts" onClick={(event) => { if (!(event.target as HTMLElement).closest('button')) choose(null); }}>
          {!items.length ? <p className="muted">No posts yet.</p> : null}
          {drawn ? (
            <>
              <div className="tl-heads" style={{ top: size.bar }}>
                {drawn.columns.map((column) => (
                  <button key={column.id} className={`tl-head ${column.width < 112 ? 'slim' : ''}`} style={{ left: column.x, width: column.width - 4 }} aria-expanded={!column.shut} title={`${column.shut ? 'Open' : 'Collapse'} ${column.name === 'You' ? 'your' : `${column.name}’s`} column`} onClick={() => setShutColumns(flip(shutColumns, column.id))}>
                    {column.agent ? <AgentIcon agent={column.agent} size={column.width < 112 ? 24 : 32} /> : <span className="icon tl-you" />}<span>{column.name}</span>
                  </button>
                ))}
              </div>
              <div className={`tl-grid ${drawn.tiny ? 'tiny' : drawn.lane < 100 ? 'snug' : ''}`} style={{ height: drawn.height }}>
                {selected?.post && record ? <div className="tl-after" style={{ top: drawn.y(record.gatheredAt) }} /> : null}
                {drawn.columns.map((column) => <div key={column.id} className="tl-col" style={{ left: column.x - 5 }} />)}
                {drawn.ticks.map((tick) => <div key={tick.at} className="tl-tick" style={{ top: tick.y }}><span>{short(tick.at)}</span></div>)}
                {drawn.quiet.map((gap) => <div key={gap.from} className="tl-quiet" style={{ top: drawn.y(gap.from) + 5 }}>About {count(Math.max(1, Math.round((gap.to - gap.from) / 60_000)), 'minute')} with no posts</div>)}
                {drawn.columns.flatMap((column) => (column.shut ? [] : column.threads.map((thread) => {
                  const shut = shutThreads.has(thread.id);
                  const [top, x] = [drawn.y(thread.start), column.x + thread.x];
                  const height = Math.max(12, drawn.y(thread.end) - top);
                  if (!near(top - LABEL, height + LABEL)) return null;
                  return (
                    <div key={`${column.id}${thread.id}`}>
                      <button className="tl-fold" style={{ left: x, top: top - LABEL - 2 }} aria-expanded={!shut} aria-label={`${shut ? 'Open' : 'Collapse'} thread ${thread.id}`} onClick={() => setFlipped(flip(flipped, thread.id))}>{shut ? (drawn.lane < 14 ? '+' : `+${thread.items.length}`) : drawn.tiny ? '−' : `− Thread #${thread.id}`}</button>
                      {shut ? <button className="tl-strip" style={{ ...paint(column.agent), left: x, width: thread.width, top, height }} aria-label={`Open thread ${thread.id}, ${count(thread.items.length, 'post')}`} onClick={() => setFlipped(flip(flipped, thread.id))} /> : null}
                    </div>
                  );
                })))}
                {drawn.boxes.filter((entry) => near(entry.y, entry.h) || entry.item === selected).map(({ item, thread, x, y, w, h }) => {
                  const state = stateOf(item);
                  const narrow = w === 14;
                  let lines = Math.floor((h - 30) / 19.6);
                  const tags = item.tags.filter(() => lines > 1 && lines-- > 0);
                  return (
                    <button key={`${item.key}-${thread}`} className={`${narrow ? 'tl-strip' : `tl-post ${state} ${item.post ? '' : 'writing'}`}`} aria-pressed={item === selected} onClick={() => choose(item === selected ? null : item.key)}
                      aria-label={`${item.post ? `#${item.id} ` : ''}${item.name}: ${item.text.slice(0, 200)}`} title={narrow || lines < 1 ? `${item.name}: ${item.text.slice(0, 200)}` : undefined} style={{ ...paint(agentOf(item.by)), left: x, width: w, top: y, height: h }}>
                      {narrow ? null : <span className="tl-in"><span className="tl-no">{item.post && drawn.lane >= 24 ? `#${item.id}` : ''}</span><b>{item.name}</b>{lines > 0 ? <span className="tl-text" style={{ WebkitLineClamp: lines }}>{item.text}</span> : null}{tags.map((tag) => <span key={tag} className="tl-tag">{tag}</span>)}</span>}
                    </button>
                  );
                })}
                {selected?.post && record ? <div className="tl-mark" style={{ top: drawn.y(record.gatheredAt) }}><span className={drawn.columns[0]!.width < 130 ? 'side' : ''}>{drawn.columns[0]!.width < 130 ? short(record.gatheredAt) : `Prompt at ${seconds(record.gatheredAt)}`}</span></div> : null}
                {live ? <div className="tl-mark" style={{ top: drawn.height - 26 }}><span className="now">Now</span></div> : null}
                {selected ? <Connections key={selected.key} selected={selected} boxes={drawn.boxes} fresh={fresh} /> : null}
              </div>
              <div className="tl-end" />
            </>
          ) : null}
        </div>
        <Details item={selected} seen={record} loading={!!selected?.post && !seen.data && !seen.error && recorded} items={items} agentOf={agentOf} onChoose={(id) => choose(`p${id}`)} onRead={onRead} />
      </div>
    </div>
  );
}

function Details({ item, seen, loading, items, agentOf, onChoose, onRead }: { item: Item | null; seen: Seen | null; loading: boolean; items: Item[]; agentOf: (id: string) => Agent | null; onChoose: (id: number) => void; onRead: (id: number) => void }) {
  if (!item) return <div className="tl-panel muted">{items.length ? 'Click a post to see what it connects to, and what its author had seen.' : null}</div>;
  const byId = new Map(items.filter((other) => other.post).map((other) => [other.id, other]));
  const agent = agentOf(item.by);
  const { post } = item;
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
    <div className="tl-panel" aria-live="polite">
      <div className="tl-who">{agent ? <AgentIcon agent={agent} size={42} /> : <span className="icon tl-you" />}<span>{item.name} {post ? `#${item.id}` : item.name === 'You' ? 'are responding' : 'is responding'}</span></div>
      <p>{post?.startedAt ? `Written ${seconds(post.startedAt)} to ${seconds(post.at)}` : post ? `Posted ${seconds(post.at)}` : `Since ${seconds(item.start)}`}{item.repliesTo.length ? <><br />{post ? 'Replies' : 'Replying'} to {item.repliesTo.map((id) => `#${id}`).join(', ')}</> : null}</p>
      {post ? <p className="tl-words">{item.text.slice(0, 700)}{item.text.length > 700 ? '…' : ''}</p> : null}
      {post?.unseen.length ? <p><strong>Written without seeing {post.unseen.map((id) => `#${id}`).join(', ')}</strong></p> : null}
      {post ? <p><button className="btn link small flush" onClick={() => onRead(item.id)}>Read it on the board</button></p> : null}
      {loading ? <p className="muted">Loading…</p> : null}
      {post?.authorId === USER ? <p className="muted">Your posts have no prompt, so there is nothing to compare.</p> : null}
      {seen ? (
        <>
          {refs(`Arrived while ${item.name} was writing`, 'later', seen.meanwhile, seen.files.meanwhile.map((file) => `${file.path} (${file.by})`))}
          {seen.after ? <p className="small muted">{count(seen.after, 'more post')} came after #{item.id}.</p> : null}
          {refs('There, but no alert', 'open', seen.available)}
          {refs('Alert only, not opened', 'alert', seen.alert, seen.files.alert)}
          {refs(`In front of ${item.name}`, 'front', seen.full, seen.files.full.map((file) => file.path))}
          {seen.earlier.length ? <section><h3>Earlier in this turn</h3><div className="small tl-earlier">{seen.earlier.slice(-12).map((entry, index) => <div key={index}>{seconds(entry.at)} {entry.what}</div>)}</div></section> : null}
        </>
      ) : null}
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
