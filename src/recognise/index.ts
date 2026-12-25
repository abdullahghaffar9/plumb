import type { Box, Point } from '../geometry.js';
import type { Kind } from '../shapes.js';
import trained from './weights.json';

/** Runs the small network from model/train.py. No library: it is three kinds of layer. */

const POINTS = 64;
const MIN_LENGTH = 40;

interface Layer { w: number[]; b: number[]; shape: number[]; stride: number }
const layers = (trained.layers as Layer[]).map((l) => ({ ...l, w: Float32Array.from(l.w), b: Float32Array.from(l.b) }));

export function resample(points: readonly Point[]): Point[] | undefined {
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1]! + Math.hypot(points[i]!.x - points[i - 1]!.x, points[i]!.y - points[i - 1]!.y));
  const total = along.at(-1) ?? 0;
  if (total === 0) return undefined;
  let j = 0;
  return Array.from({ length: POINTS }, (_, i) => {
    const at = (total * i) / (POINTS - 1);
    while (j < along.length - 2 && along[j + 1]! < at) j++;
    const a = points[j]!;
    const b = points[j + 1]!;
    const t = Math.min(1, (at - along[j]!) / (along[j + 1]! - along[j]! || 1));
    return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
  });
}

function features(p: readonly Point[]): Float32Array {
  const box = boxAround(p);
  const size = Math.max(box.w, box.h) || 1;
  const out = new Float32Array(4 * POINTS);
  for (let i = 0; i < POINTS; i++) {
    const a = p[i]!;
    const b = p[i + 1] ?? a;
    out[i] = (a.x - box.x - box.w / 2) / size;
    out[POINTS + i] = (a.y - box.y - box.h / 2) / size;
    const d = Math.max(Math.hypot(b.x - a.x, b.y - a.y) / size, 1e-6) * size;
    out[2 * POINTS + i] = (b.x - a.x) / d;
    out[3 * POINTS + i] = (b.y - a.y) / d;
  }
  return out;
}

/** `seen` collects what every layer computed, for the page that explains it. */
function forward(input: Float32Array, seen?: { rows: number; values: Float32Array }[]): Float32Array {
  let x = input;
  let length = POINTS;
  layers.forEach((l, n) => {
    const [outs, ins, kernel = 1] = l.shape as [number, number, number?];
    const conv = l.stride > 0;
    const outLength = conv ? Math.ceil(length / l.stride) : 1;
    const y = new Float32Array(outs * outLength);
    const pad = conv ? kernel >> 1 : 0;
    for (let o = 0; o < outs; o++)
      for (let t = 0; t < outLength; t++) {
        let sum = l.b[o]!;
        for (let i = 0; i < ins; i++) {
          if (!conv) sum += l.w[o * ins + i]! * x[i]!;
          else
            for (let k = 0; k < kernel; k++) {
              const at = t * l.stride + k - pad;
              if (at >= 0 && at < length) sum += l.w[(o * ins + i) * kernel + k]! * x[i * length + at]!;
            }
        }
        y[o * outLength + t] = n < layers.length - 1 ? Math.max(0, sum) : sum;
      }
    x = y;
    length = outLength;
    if (conv) seen?.push({ rows: outs, values: y });
  });
  const top = Math.max(...x);
  const e = x.map((v) => Math.exp(v - top));
  const total = e.reduce((a, b) => a + b);
  return e.map((v) => v / total);
}

export function probabilities(points: readonly Point[]): Float32Array | undefined {
  const p = resample(points);
  return p && forward(features(p));
}

/** Everything the network does with a stroke, step by step. */
export function inspect(points: readonly Point[]) {
  const seen: { rows: number; values: Float32Array }[] = [];
  const sampled = resample(points);
  if (!sampled) return undefined;
  const answer = forward(features(sampled), seen);
  return { sampled, seen, answer };
}
export const CLASSES: readonly string[] = trained.classes;
export const THRESHOLD: number = trained.threshold;

const boxAround = (p: readonly Point[]): Box => {
  const xs = p.map((q) => q.x);
  const ys = p.map((q) => q.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};

export type Tidy = Box & { kind: Extract<Kind, 'rect' | 'ellipse' | 'triangle' | 'diamond' | 'hexagon' | 'star' | 'line'>; sure: number };

/** The clean shape a sketch was meant to be, or undefined to leave the drawing as it is. `zoom` keeps small handwriting out. */
export function recognise(points: readonly Point[], zoom = 1): Tidy | undefined {
  const box = boxAround(points);
  const size = Math.max(box.w, box.h) * zoom;
  if (points.length < 2 || size < MIN_LENGTH) return undefined;
  const p = probabilities(points);
  if (!p) return undefined;
  const best = p.indexOf(Math.max(...p));
  const kind = trained.classes[best]!;
  if (kind === 'other' || p[best]! < trained.threshold) return undefined;

  if (kind === 'line') {
    const a = points[0]!;
    const b = points.at(-1)!;
    let dx = b.x - a.x;
    let dy = b.y - a.y;
    // Nearly level or upright means level or upright.
    if (Math.abs(dy) < Math.abs(dx) * 0.09) dy = 0;
    if (Math.abs(dx) < Math.abs(dy) * 0.09) dx = 0;
    return { kind, sure: p[best]!, x: a.x, y: a.y, w: dx, h: dy };
  }
  // Nearly equal sides means equal sides.
  if (Math.abs(box.w - box.h) < Math.max(box.w, box.h) * 0.14) {
    const side = (box.w + box.h) / 2;
    return { kind: kind as Tidy['kind'], sure: p[best]!, x: box.x + (box.w - side) / 2, y: box.y + (box.h - side) / 2, w: side, h: side };
  }
  return { kind: kind as Tidy['kind'], sure: p[best]!, ...box };
}
