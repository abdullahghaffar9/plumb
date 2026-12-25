import { isLine, type Kind, type Shape } from './shapes.js';

export interface Point { x: number; y: number }
export interface Box { x: number; y: number; w: number; h: number }
export type Lookup = (id: string) => Shape | undefined;

export const middle = (b: Box): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
export const overlaps = (a: Box, b: Box): boolean => a.x <= b.x + b.w && b.x <= a.x + a.w && a.y <= b.y + b.h && b.y <= a.y + a.h;
export const contains = (outer: Box, inner: Box): boolean =>
  inner.x >= outer.x && inner.y >= outer.y && inner.x + inner.w <= outer.x + outer.w && inner.y + inner.h <= outer.y + outer.h;

export const isInside = (b: Box, p: Point): boolean => p.x >= b.x && p.y >= b.y && p.x <= b.x + b.w && p.y <= b.y + b.h;

export function boxOf(a: Point, b: Point): Box {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) };
}

export function union(boxes: readonly Box[]): Box | undefined {
  if (!boxes.length) return undefined;
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map((b) => b.x + b.w)) - x, h: Math.max(...boxes.map((b) => b.y + b.h)) - y };
}

const UNIT: Partial<Record<Kind, readonly (readonly [number, number])[]>> = {
  rect: [[0, 0], [1, 0], [1, 1], [0, 1]],
  note: [[0, 0], [1, 0], [1, 1], [0, 1]],
  text: [[0, 0], [1, 0], [1, 1], [0, 1]],
  triangle: [[0.5, 0], [1, 1], [0, 1]],
  diamond: [[0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5]],
  hexagon: [[0.25, 0], [0.75, 0], [1, 0.5], [0.75, 1], [0.25, 1], [0, 0.5]],
  star: Array.from({ length: 10 }, (_, i) => {
    const r = i % 2 ? 0.2 : 0.5;
    const a = (i * Math.PI) / 5 - Math.PI / 2;
    // A five-pointed star does not fill a square. Stretch it so it fills its box.
    return [0.5 + (r * Math.cos(a)) / 0.951, (0.5 + r * Math.sin(a)) / 0.9045] as const;
  }),
};

export function corners(s: Pick<Shape, 'kind'> & Box): Point[] {
  return (UNIT[s.kind] ?? []).map(([x, y]) => ({ x: s.x + x * s.w, y: s.y + y * s.h }));
}

function insidePolygon(p: Point, poly: readonly Point[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]!;
    const b = poly[j]!;
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}

export function distanceToSegment(p: Point, a: Point, b: Point): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
}

/** Where a ray from the middle of a shape towards `target` leaves its outline. */
export function edgePoint(s: Shape, target: Point): Point {
  const c = middle(s);
  const dx = target.x - c.x;
  const dy = target.y - c.y;
  if (!dx && !dy) return c;
  if (s.kind === 'ellipse') {
    const k = 1 / Math.hypot(dx / (s.w / 2 || 1), dy / (s.h / 2 || 1));
    return { x: c.x + dx * k, y: c.y + dy * k };
  }
  let far = 0;
  const poly = corners(s);
  poly.forEach((a, i) => {
    const b = poly[(i + 1) % poly.length]!;
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const cross = dx * ey - dy * ex;
    if (Math.abs(cross) < 1e-9) return;
    const t = ((a.x - c.x) * ey - (a.y - c.y) * ex) / cross;
    const u = ((a.x - c.x) * dy - (a.y - c.y) * dx) / cross;
    if (t > far && u >= -1e-9 && u <= 1 + 1e-9) far = t;
  });
  return { x: c.x + dx * far, y: c.y + dy * far };
}

const GAP = 7;

/** The two ends of a line, taking into account the shapes it holds on to. */
export function ends(s: Shape, find: Lookup): [Point, Point] {
  let a: Point = { x: s.x, y: s.y };
  let b: Point = { x: s.x + s.w, y: s.y + s.h };
  const from = s.from ? find(s.from) : undefined;
  const to = s.to ? find(s.to) : undefined;
  const towardA = from ? middle(from) : a;
  const towardB = to ? middle(to) : b;
  if (from) a = away(edgePoint(from, towardB), towardB);
  if (to) b = away(edgePoint(to, towardA), towardA);
  return [a, b];
}

/** Leaves a little air between an arrow and the shape it points at. */
function away(edge: Point, toward: Point): Point {
  const d = Math.hypot(toward.x - edge.x, toward.y - edge.y) || 1;
  const gap = Math.min(GAP, d / 2);
  return { x: edge.x + ((toward.x - edge.x) / d) * gap, y: edge.y + ((toward.y - edge.y) / d) * gap };
}

export function bounds(s: Shape, find: Lookup): Box {
  if (!isLine(s)) return { x: s.x, y: s.y, w: s.w, h: s.h };
  const [a, b] = ends(s, find);
  return boxOf(a, b);
}

/** `slack` is how close counts, in board units, so thin lines stay easy to grab at any zoom. */
export function hit(s: Shape, p: Point, slack: number, find: Lookup): boolean {
  if (isLine(s)) return distanceToSegment(p, ...ends(s, find)) <= slack + 2;
  if (p.x < s.x - slack || p.y < s.y - slack || p.x > s.x + s.w + slack || p.y > s.y + s.h + slack) return false;
  if (s.kind === 'pen') {
    const pts = s.points ?? [];
    for (let i = 0; i + 3 < pts.length; i += 2) {
      const a = { x: s.x + pts[i]! * s.w, y: s.y + pts[i + 1]! * s.h };
      const b = { x: s.x + pts[i + 2]! * s.w, y: s.y + pts[i + 3]! * s.h };
      if (distanceToSegment(p, a, b) <= slack + 3) return true;
    }
    return pts.length === 2;
  }
  if (s.kind === 'ellipse') {
    const c = middle(s);
    return Math.hypot((p.x - c.x) / (s.w / 2 || 1), (p.y - c.y) / (s.h / 2 || 1)) <= 1;
  }
  return insidePolygon(p, corners(s));
}

export type Handle = 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w';

/** The new box after dragging one handle. Dragging past the far side flips it. */
export function resize(box: Box, handle: Handle, to: Point, keepRatio: boolean): Box {
  let l = box.x;
  let t = box.y;
  let r = box.x + box.w;
  let b = box.y + box.h;
  if (handle.includes('w')) l = to.x;
  if (handle.includes('e')) r = to.x;
  if (handle.includes('n')) t = to.y;
  if (handle.includes('s')) b = to.y;
  if (keepRatio && box.w && box.h) {
    const corner = handle.length === 2;
    const scale = corner ? Math.max(Math.abs(r - l) / box.w, Math.abs(b - t) / box.h) : /[ew]/.test(handle) ? Math.abs(r - l) / box.w : Math.abs(b - t) / box.h;
    const w = box.w * scale;
    const h = box.h * scale;
    if (corner) {
      if (handle.includes('w')) l = r - w * Math.sign(r - l || 1);
      else r = l + w * Math.sign(r - l || 1);
      if (handle.includes('n')) t = b - h * Math.sign(b - t || 1);
      else b = t + h * Math.sign(b - t || 1);
    } else if (/[ew]/.test(handle)) {
      t = box.y + (box.h - h) / 2;
      b = t + h;
    } else {
      l = box.x + (box.w - w) / 2;
      r = l + w;
    }
  }
  return boxOf({ x: l, y: t }, { x: r, y: b });
}

export interface Guide { axis: 'x' | 'y'; at: number; from: number; to: number }

/** Nudges a moving box so its edges or middle line up with other shapes, and says which lines to draw. */
export function snap(moving: Box, others: readonly Box[], reach: number): { dx: number; dy: number; guides: Guide[] } {
  const guides: Guide[] = [];
  const shift = { x: 0, y: 0 };
  for (const axis of ['x', 'y'] as const) {
    const size = axis === 'x' ? 'w' : 'h';
    const stops = (b: Box) => [b[axis], b[axis] + b[size] / 2, b[axis] + b[size]];
    let best = reach;
    let found: { at: number; other: Box } | undefined;
    for (const other of others)
      for (const at of stops(other))
        for (const mine of stops(moving)) {
          const d = Math.abs(at - mine);
          if (d < best) {
            best = d;
            shift[axis] = at - mine;
            found = { at, other };
          }
        }
    if (!found) continue;
    const cross = axis === 'x' ? 'y' : 'x';
    const crossSize = axis === 'x' ? 'h' : 'w';
    guides.push({
      axis,
      at: found.at,
      from: Math.min(moving[cross], found.other[cross]),
      to: Math.max(moving[cross] + moving[crossSize], found.other[cross] + found.other[crossSize]),
    });
  }
  return { dx: shift.x, dy: shift.y, guides };
}
