/** Where everything on the timeline goes, for any size of view and any zoom. Nothing here draws. */

/** Someone's post on the grid, or a reply they said they are writing. */
export interface Placed { id: number; by: string; start: number; end: number; threads: number[]; text: string; tags: string[] }
export interface Thread<T extends Placed> { id: number; by: string; start: number; end: number; items: Array<{ item: T; lane: number }>; lanes: number; x: number; width: number }
export interface Column<T extends Placed> { id: string; name: string; shut: boolean; threads: Thread<T>[]; x: number; width: number }
export interface Box<T extends Placed> { item: T; thread: number; x: number; y: number; w: number; h: number; last: boolean }
/**
 * How large things are drawn: the width of a lane, pixels per second, and how
 * much room each post gets. At a room of 1 a post's author can be read; below
 * that it is only a mark, and above it more and more of its words fit.
 */
export interface Size { lane: number; scale: number; room: number }
/** Null while everything is fitted to the view. Otherwise a multiple of the size it was fitted to when zooming began. */
export type Zoom = { times: number; base: Size } | null;

/** Nothing for this long is squeezed. */
const QUIET_MS = 120_000;
const QUIET_PX = 34;
export const AXIS = 54;
const TOP = 30;
export const LABEL = 22;
/** Below the last post. */
const FOOT = 40;
export const LINE = 19.6;
/** A lane need not be wider than this for a post to read well. */
const WIDEST = 380;
const WIDEST_FITTED = 300;

export function threadsOf<T extends Placed>(items: T[]): Thread<T>[] {
  const threads = new Map<number, T[]>();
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

/** What is shown, before it has a size. */
export interface Subject<T extends Placed> {
  items: T[];
  threads: Thread<T>[];
  people: Array<{ id: string; name: string }>;
  shutThreads: Set<number>;
  shutColumns: Set<string>;
  squeeze: boolean;
}

/** Everything across is measured in lanes. */
function across<T extends Placed>({ threads, people, shutThreads, shutColumns }: Subject<T>, lane: number): { columns: Column<T>[]; width: number } {
  let x = AXIS;
  // Below a lane that can hold a number, everything else shrinks along with it.
  const small = Math.min(1, lane / 18);
  const [between, apart, folded, least] = [4 * small, 10 * small, 24 * small, 30 * small];
  const columns = people.map(({ id, name }) => {
    const column: Column<T> = { id, name, shut: shutColumns.has(id), threads: [], x, width: 0 };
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

/** The height that shows a post's words, as far as they are worth showing here. */
function whole(item: Placed, lane: number): number {
  const perLine = Math.max(4, (lane - 22) / 7);
  return 14 + LINE * (1 + Math.ceil(Math.min(item.text.length, 1200) / perLine) + item.tags.length);
}

/**
 * Where each moment is, from top to bottom. Time runs evenly, except that quiet
 * stretches are squeezed and that a post always gets the room it needs: then
 * that moment is stretched for everyone, so that boxes are side by side only
 * when their posts really were written at the same time.
 */
function down<T extends Placed>(columns: Column<T>[], { items, shutThreads, squeeze }: Subject<T>, { lane, scale, room }: Size) {
  // A post that is folded away needs no room.
  const shows = new Set(columns.flatMap((column) => (column.shut ? [] : column.threads.filter((thread) => !shutThreads.has(thread.id)).flatMap((thread) => thread.items.map(({ item }) => item)))));
  const least = (item: T) => (shows.has(item) ? Math.min(29 * room, Math.max(29, whole(item, lane))) : 0);
  const shrunk = Math.min(1, room);

  const moments = [...new Set(items.flatMap((item) => [item.start, item.end]))].sort((a, b) => a - b);
  const position = new Map<number, number>();
  const quiet: Array<{ from: number; to: number }> = [];
  const ending = new Map<number, T[]>();
  const starting = new Map<number, number>();
  for (const item of items) {
    ending.set(item.end, [...(ending.get(item.end) ?? []), item]);
    starting.set(item.start, Math.max(starting.get(item.start) ?? 0, item.end));
  }
  // A thread's label needs room below the thread above it.
  const after = new Map<number, number>();
  for (const column of columns) for (const thread of column.threads) for (const other of column.threads) {
    if (other.end < thread.start) after.set(thread.start, Math.max(after.get(thread.start) ?? 0, other.end));
  }
  let busyUntil = -Infinity;
  let last = TOP;
  moments.forEach((at, index) => {
    const before = moments[index - 1];
    let y = TOP;
    if (before !== undefined) {
      const silent = squeeze && busyUntil <= before && at - before > QUIET_MS;
      if (silent) quiet.push({ from: before, to: at });
      y = last + (silent ? (QUIET_PX + LABEL) * shrunk : ((at - before) / 1000) * scale);
    }
    for (const item of ending.get(at) ?? []) y = Math.max(y, position.get(item.start)! + least(item));
    const above = after.get(at);
    if (above !== undefined) y = Math.max(y, position.get(above)! + (LABEL + 5) * shrunk);
    position.set(at, y);
    last = y;
    busyUntil = Math.max(busyUntil, starting.get(at) ?? -Infinity);
  });
  const places = moments.map((at) => position.get(at)!);
  /** The first index whose value is not below. */
  const search = (values: number[], value: number) => {
    let low = 0;
    let high = values.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (values[middle]! < value) low = middle + 1; else high = middle;
    }
    return low;
  };
  const between = (from: number[], to: number[], value: number) => {
    const index = search(from, value);
    if (index === 0) return to[0] ?? 0;
    if (index === from.length) return to.at(-1)!;
    const [a, b] = [from[index - 1]!, from[index]!];
    return to[index - 1]! + ((value - a) / (b - a)) * (to[index]! - to[index - 1]!);
  };
  return {
    y: (at: number) => (moments.length ? between(moments, places, at) : TOP),
    at: (y: number) => between(places, moments, y),
    quiet, last,
  };
}

export type Layout<T extends Placed> = ReturnType<typeof layOut<T>>;

export function layOut<T extends Placed>(subject: Subject<T>, size: Size) {
  const { columns, width } = across(subject, size.lane);
  const { y, at, quiet, last } = down(columns, subject, size);
  const between = Math.min(4, (4 * size.lane) / 18);
  const boxes: Box<T>[] = [];
  for (const column of columns) for (const thread of column.threads) {
    if (column.shut) for (const { item } of thread.items) boxes.push({ item, thread: thread.id, x: column.x + 7, y: y(item.start), w: 14, h: Math.max(3, y(item.end) - y(item.start)), last: true });
    else if (!subject.shutThreads.has(thread.id)) for (const { item, lane } of thread.items) boxes.push({ item, thread: thread.id, x: column.x + thread.x + lane * (size.lane + between), y: y(item.start), w: size.lane, h: Math.max(2, y(item.end) - y(item.start) - Math.min(2, 2 * size.room)), last: lane === thread.lanes - 1 });
  }
  return { size, columns, width, boxes, quiet, y, at, last, height: last + FOOT };
}

/** The largest size at which all of it is in view at once, but no larger than a short run is worth. */
export function fitted<T extends Placed>(subject: Subject<T>, width: number, height: number): Size {
  let lane = WIDEST_FITTED;
  while (lane > 1 && across(subject, lane).width > width) lane -= lane > 120 ? 4 : lane > 18 ? 1 : 0.5;
  const { columns } = across(subject, lane);
  const size: Size = { lane, scale: 9, room: 1 };
  const over = () => down(columns, subject, size).last + FOOT > height;
  while (size.scale > 0.1 && over()) size.scale *= 0.88;
  // Too much to read at once: then as marks, to see the whole of it and zoom in from there.
  while (size.room > 0.02 && over()) { size.room *= 0.88; size.scale *= 0.88; }
  return size;
}

/** Lanes grow slower than time does, so that zooming in shows more words before it needs moving sideways. */
const widening = (times: number) => Math.sqrt(times);
/** How far to zoom for lanes to be so many times as wide. */
export const timesFor = (wider: number) => wider * wider;

/** The size after zooming. Never smaller than what fits. */
export function zoomed(zoom: Zoom, fit: Size): Size {
  if (!zoom) return fit;
  const { times, base } = zoom;
  return { lane: Math.max(fit.lane, Math.min(base.lane * widening(times), Math.max(base.lane, WIDEST))), scale: Math.max(fit.scale, base.scale * times), room: Math.max(fit.room, base.room * times) };
}

/** As far as it makes sense to go: every post whole, and seconds apart. */
export const most = (base: Size) => Math.max(timesFor(WIDEST / base.lane), 14 / base.room, 8 / base.scale);

/** Zoom to a multiple of the fitted size; back to fitting once nothing is larger than that. */
export function zoomTo(zoom: Zoom, fit: Size, times: number): Zoom {
  const base = zoom?.base ?? fit;
  const next = Math.min(times, most(base));
  return next <= Math.min(timesFor(fit.lane / base.lane), fit.scale / base.scale, fit.room / base.room) * 1.001 ? null : { times: next, base };
}

/** The zoom at which each post shows its author and first few lines. */
export function readable(fit: Size): Zoom {
  return zoomTo(null, fit, Math.max(1, 3 / fit.room, timesFor(150 / fit.lane)));
}

/** A place on the grid that means the same at any size: a moment, and how far into whose column. */
export interface Spot { column: number; part: number; at: number; beyond: number }

export function spotAt<T extends Placed>(layout: Layout<T>, x: number, y: number): Spot {
  const column = Math.max(0, layout.columns.findLastIndex((candidate) => candidate.x <= x));
  const { x: from, width } = layout.columns[column]!;
  const held = Math.min(Math.max(y, TOP), layout.last);
  return { column, part: (x - from) / width, at: layout.at(held), beyond: y - held };
}

export function placeOf<T extends Placed>(layout: Layout<T>, spot: Spot): { x: number; y: number } {
  const column = layout.columns[Math.min(spot.column, layout.columns.length - 1)]!;
  return { x: column.x + spot.part * column.width, y: layout.y(spot.at) + spot.beyond };
}
