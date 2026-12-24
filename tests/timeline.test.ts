import { describe, expect, it } from 'vitest';
import { AXIS, fitted, layOut, placeOf, readable, spotAt, threadsOf, zoomTo, zoomed, type Placed, type Subject } from '../web/src/timeline-layout.js';

const people = ['a', 'b', 'c', 'd'].map((id) => ({ id, name: id }));
const about = (items: Placed[], more: Partial<Subject<Placed>> = {}): Subject<Placed> => ({ items, threads: threadsOf(items), people, shutThreads: new Set(), shutColumns: new Set(), squeeze: true, ...more });
const post = (id: number, start: number, end: number, thread = id, text = 'word '.repeat(80)): Placed => ({ id, by: people[id % 4]!.id, start: start * 1000, end: end * 1000, threads: [thread], text, tags: [] });
/** Posts that overlap, in threads of five, with a long silence now and then. */
const many = (amount: number) => about(Array.from({ length: amount }, (_, index) => post(index + 1, index * 9 + Math.floor(index / 40) * 900, index * 9 + 20 + (index % 7) * 4 + Math.floor(index / 40) * 900, index - (index % 5) + 1)));

describe('the size of the timeline', () => {
  it('fits a short run and a long one in the view', () => {
    for (const amount of [1, 12, 200]) {
      const layout = layOut(many(amount), fitted(many(amount), 1300, 500));
      expect(layout.width).toBeLessThanOrEqual(1300);
      expect(layout.height).toBeLessThanOrEqual(500);
    }
  });

  it('gives posts more room with every step in, and returns to fitting on the way out', () => {
    const subject = many(200);
    const fit = fitted(subject, 1300, 500);
    let zoom = zoomTo(null, fit, 1.5);
    let height = layOut(subject, fit).height;
    for (let step = 0; step < 6; step += 1) {
      const next = layOut(subject, zoomed(zoom, fit)).height;
      expect(next).toBeGreaterThan(height);
      height = next;
      zoom = zoomTo(zoom, fit, zoom!.times * 1.5);
    }
    for (let step = 0; step < 12 && zoom; step += 1) zoom = zoomTo(zoom, fit, zoom.times / 1.5);
    expect(zoom).toBeNull();
  });

  it('opens a long run where every post can be read', () => {
    const subject = many(200);
    const fit = fitted(subject, 1300, 500);
    expect(fit.room).toBeLessThan(1);
    const layout = layOut(subject, zoomed(readable(fit), fit));
    expect(Math.min(...layout.boxes.map((box) => box.h))).toBeGreaterThan(60);
    expect(layout.boxes[0]!.w).toBeGreaterThanOrEqual(149);
  });

  it('never goes below what fits when the view grows after zooming in', () => {
    const subject = many(30);
    const zoom = zoomTo(null, fitted(subject, 400, 300), 1.05);
    const wide = fitted(subject, 1600, 900);
    expect(zoomed(zoom, wide).lane).toBeGreaterThanOrEqual(wide.lane);
  });
});

describe('places on the timeline', () => {
  it('finds the same place again at another size', () => {
    const subject = many(60);
    const fit = fitted(subject, 1300, 500);
    const [small, large] = [layOut(subject, fit), layOut(subject, zoomed(zoomTo(null, fit, 8), fit))];
    for (const box of [small.boxes[3]!, small.boxes[40]!]) {
      const after = large.boxes.find((other) => other.item === box.item && other.thread === box.thread)!;
      const spot = placeOf(large, spotAt(small, box.x + box.w / 2, box.y + box.h / 2));
      expect(spot.x).toBeGreaterThan(after.x);
      expect(spot.x).toBeLessThan(after.x + after.w);
      expect(spot.y).toBeGreaterThan(after.y);
      expect(spot.y).toBeLessThan(after.y + after.h);
    }
  });

  it('keeps boxes apart and to the right of the times', () => {
    const { boxes } = layOut(many(40), fitted(many(40), 1300, 500));
    boxes.forEach((a, index) => {
      expect(a.x).toBeGreaterThanOrEqual(AXIS);
      for (const b of boxes.slice(index + 1)) expect(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01).toBe(true);
    });
  });

  it('copes with a thread that starts at the very moment another ends', () => {
    const layout = layOut(about([{ ...post(4, 0, 10), id: 4 }, { ...post(8, 10, 20), id: 8 }]), { lane: 200, scale: 2, room: 1 });
    expect(layout.boxes.every((box) => Number.isFinite(box.y) && box.h > 0)).toBe(true);
    expect(Number.isFinite(layout.height)).toBe(true);
  });
});
