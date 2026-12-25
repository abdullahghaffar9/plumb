import { describe, expect, it } from 'vitest';
import * as Y from 'yjs';
import { Drawing } from '../src/document.js';
import { edgePoint, ends, hit, resize, snap } from '../src/geometry.js';
import { probabilities, recognise } from '../src/recognise/index.js';
import type { Shape } from '../src/shapes.js';
import trained from '../src/recognise/weights.json';
import strokes from './strokes.json';

const box = (id: string, more: Partial<Shape> = {}): Shape => ({ id, kind: 'rect', x: 0, y: 0, w: 100, h: 60, color: 'paper', z: 1, ...more });
const wobble = (points: [number, number][]) => {
  const out = [];
  for (let i = 0; i + 1 < points.length; i++)
    for (let t = 0; t < 1; t += 0.05) out.push({ x: points[i]![0] + (points[i + 1]![0] - points[i]![0]) * t + Math.sin(i * 7 + t * 20) * 2, y: points[i]![1] + (points[i + 1]![1] - points[i]![1]) * t + Math.cos(i * 5 + t * 17) * 2 });
  return out;
};

describe('recogniser', () => {
  it('gives the same answers as the trained model', () => {
    for (const s of strokes) {
      const p = probabilities(s.points.map(([x, y]) => ({ x: x!, y: y! })))!;
      s.probs.forEach((want, i) => expect(p[i], `${s.label}: ${trained.classes[i]}`).toBeCloseTo(want, 1));
    }
  });
  it('straightens a wobbly box and evens out nearly equal sides', () => {
    const r = recognise(wobble([[10, 10], [205, 14], [200, 196], [12, 200], [10, 12]]));
    expect(r?.kind).toBe('rect');
    expect(r?.w).toBe(r?.h);
  });
  it('levels an almost level line', () => {
    expect(recognise(wobble([[0, 0], [300, 9]]))).toMatchObject({ kind: 'line', h: 0 });
  });
  it('leaves handwriting-sized marks and taps alone', () => {
    expect(recognise(wobble([[0, 0], [20, 0], [20, 20], [0, 20], [0, 0]]))).toBeUndefined();
    expect(recognise([{ x: 5, y: 5 }])).toBeUndefined();
  });
});

/** Two people with their own copies, connected only when `meet` is called. */
function pair() {
  const a = new Drawing();
  const b = new Drawing();
  const meet = () => {
    Y.applyUpdate(b.doc, Y.encodeStateAsUpdate(a.doc, Y.encodeStateVector(b.doc)));
    Y.applyUpdate(a.doc, Y.encodeStateAsUpdate(b.doc, Y.encodeStateVector(a.doc)));
  };
  return { a, b, meet };
}

describe('working together', () => {
  it('keeps both changes when two people edit one shape offline', () => {
    const { a, b, meet } = pair();
    a.add(box('s'));
    meet();
    a.change('s', { x: 500 });
    b.change('s', { color: 'coral' });
    meet();
    expect(a.find('s')).toMatchObject({ x: 500, color: 'coral' });
    expect(b.all()).toEqual(a.all());
  });

  it('undoes only your own work', () => {
    const { a, b, meet } = pair();
    a.add(box('mine'));
    b.add(box('theirs'));
    meet();
    a.undo();
    meet();
    expect(b.all().map((s) => s.id)).toEqual(['theirs']);
  });

  it('undoes a whole drag at once', () => {
    const d = new Drawing();
    d.add(box('s'));
    d.startStep();
    for (let x = 1; x <= 50; x++) d.change('s', { x });
    d.endStep();
    d.undo();
    expect(d.find('s')?.x).toBe(0);
    d.redo();
    expect(d.find('s')?.x).toBe(50);
  });

  it('lets go of arrows when their shape is deleted, and undo joins them again', () => {
    const d = new Drawing();
    d.add(box('s'));
    d.add(box('arrow', { kind: 'arrow', from: 's' }));
    d.remove(['s']);
    expect(d.find('arrow')?.from).toBeUndefined();
    d.undo();
    expect(d.find('arrow')?.from).toBe('s');
  });

  it('restores an old version as an edit that can be undone', () => {
    const d = new Drawing();
    d.add(box('kept', { text: 'before' }));
    d.add(box('later-deleted'));
    const old = Y.encodeStateAsUpdate(d.doc);
    d.change('kept', { text: 'after' });
    d.remove(['later-deleted']);
    d.add(box('new'));
    d.restore(old);
    expect(d.all().map((s) => [s.id, s.text])).toEqual([['kept', 'before'], ['later-deleted', undefined]]);
    d.undo();
    expect(d.all().map((s) => [s.id, s.text])).toEqual([['kept', 'after'], ['new', undefined]]);
  });

  it('ignores broken shapes from someone else', () => {
    const d = new Drawing();
    d.doc.getMap<Y.Map<unknown>>('shapes').set('bad', new Y.Map([['id', 'bad'], ['kind', 'rect'], ['x', 'NaN']] as [string, unknown][]));
    expect(d.all()).toEqual([]);
  });
});

describe('geometry', () => {
  const find = (list: Shape[]) => (id: string) => list.find((s) => s.id === id);
  it('stops arrows at the edge of what they point to', () => {
    const list = [box('a'), box('b', { x: 300 })];
    const [from, to] = ends(box('arrow', { kind: 'arrow', from: 'a', to: 'b' }), find(list));
    expect(from).toEqual({ x: 107, y: 30 });
    expect(to).toEqual({ x: 293, y: 30 });
    expect(edgePoint(box('c', { kind: 'ellipse' }), { x: 50, y: -100 })).toEqual({ x: 50, y: 0 });
  });
  it('knows inside from outside for slanted shapes', () => {
    const t = box('t', { kind: 'triangle', w: 100, h: 100 });
    expect(hit(t, { x: 50, y: 60 }, 4, find([]))).toBe(true);
    expect(hit(t, { x: 5, y: 10 }, 4, find([]))).toBe(false);
  });
  it('resizes, keeps proportions, and flips past the far side', () => {
    const b = { x: 0, y: 0, w: 100, h: 50 };
    expect(resize(b, 'se', { x: 200, y: 60 }, true)).toEqual({ x: 0, y: 0, w: 200, h: 100 });
    expect(resize(b, 'w', { x: 140, y: 0 }, false)).toEqual({ x: 100, y: 0, w: 40, h: 50 });
  });
  it('lines edges up only when close', () => {
    const other = [{ x: 200, y: 0, w: 50, h: 50 }];
    expect(snap({ x: 197, y: 300, w: 50, h: 50 }, other, 6)).toMatchObject({ dx: 3, dy: 0 });
    expect(snap({ x: 100, y: 300, w: 50, h: 50 }, other, 6).guides).toEqual([]);
  });
});
