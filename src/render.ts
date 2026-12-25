import { getStroke } from 'perfect-freehand';
import { bounds, corners, ends, overlaps, type Box, type Guide, type Lookup, type Point } from './geometry.js';
import { COLORS, isClosed, isLine, type Shape } from './shapes.js';

export interface Camera { x: number; y: number; zoom: number }

export const MAT = '#1f6b5a';
const GRID = '#37806f';
const GRID_BOLD = '#5a9a8a';
export const FONT = "'Familjen Grotesk Variable', system-ui, sans-serif";
export const LINE_HEIGHT = 1.22;

/** A cutting mat: fine squares, a heavier line every fifth. Fades the fine ones out when zoomed far away. */
export function drawMat(ctx: CanvasRenderingContext2D, cam: Camera, w: number, h: number): void {
  ctx.fillStyle = MAT;
  ctx.fillRect(0, 0, w, h);
  let step = 24 * cam.zoom;
  while (step < 11) step *= 5;
  for (const bold of [false, true]) {
    const s = bold ? step * 5 : step;
    ctx.strokeStyle = bold ? GRID_BOLD : GRID;
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = (-cam.x * cam.zoom) % s; x < w; x += s) { ctx.moveTo(Math.round(x) + 0.5, 0); ctx.lineTo(Math.round(x) + 0.5, h); }
    for (let y = (-cam.y * cam.zoom) % s; y < h; y += s) { ctx.moveTo(0, Math.round(y) + 0.5); ctx.lineTo(w, Math.round(y) + 0.5); }
    ctx.globalAlpha = bold ? 0.55 : 0.6;
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // The numbers printed along the edges of a real mat, one for each heavy line.
  ctx.fillStyle = '#8fc0b2';
  ctx.font = `600 10px ${FONT}`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const s = step * 5;
  const label = (screen: number, from: number) => String(Math.round((screen / cam.zoom + from) / 120));
  for (let x = (((-cam.x * cam.zoom) % s) + s) % s; x < w; x += s) ctx.fillText(label(x, cam.x), x + 4, 7);
  for (let y = (((-cam.y * cam.zoom) % s) + s) % s; y < h; y += s) if (y > 16) ctx.fillText(label(y, cam.y), 4, y + 8);
}

/** A cut-paper pencil whose point is at `p`. Lifted, its shadow falls further away. */
export function drawPencil(ctx: CanvasRenderingContext2D, p: Point, lifted: boolean): void {
  const body = (shadow: boolean) => {
    const part = (color: string, points: number[]) => {
      ctx.fillStyle = shadow ? 'rgb(9 45 36 / 0.4)' : color;
      ctx.beginPath();
      for (let i = 0; i < points.length; i += 2) ctx.lineTo(points[i]!, points[i + 1]!);
      ctx.fill();
    };
    part('#f3d9b1', [0, 0, 26, -9, 26, 9]);
    part(COLORS.ink, [0, 0, 9, -3.2, 9, 3.2]);
    part(COLORS.sun, [24, -9, 138, -9, 138, 9, 24, 9]);
    if (!shadow) part('#eab61c', [24, 3, 138, 3, 138, 9, 24, 9]);
    part('#dfe5e2', [138, -9, 152, -9, 152, 9, 138, 9]);
    part(COLORS.pink, [152, -9, 166, -9, 170, -5, 170, 5, 166, 9, 152, 9]);
  };
  for (const shadow of [true, false]) {
    ctx.save();
    ctx.translate(p.x + (shadow ? (lifted ? 14 : 3) : 0), p.y + (shadow ? (lifted ? 18 : 4) : lifted ? -6 : 0));
    ctx.rotate(-0.95);
    body(shadow);
    ctx.restore();
  }
}

const strokes = new WeakMap<number[], { w: number; h: number; path: Path2D }>();

export function strokePath(points: readonly (readonly [number, number])[], size = 6): Path2D {
  const outline = getStroke(points as [number, number][], { size, thinning: 0.35, smoothing: 0.6, streamline: 0.35 });
  const path = new Path2D();
  outline.forEach(([x, y], i) => {
    const [nx, ny] = outline[(i + 1) % outline.length]!;
    if (i === 0) path.moveTo((x! + nx!) / 2, (y! + ny!) / 2);
    else path.quadraticCurveTo(x!, y!, (x! + nx!) / 2, (y! + ny!) / 2);
  });
  path.closePath();
  return path;
}

function penPath(s: Shape): Path2D {
  const points = s.points ?? [];
  const known = strokes.get(points);
  if (known && known.w === s.w && known.h === s.h) return known.path;
  const pairs: [number, number][] = [];
  for (let i = 0; i + 1 < points.length; i += 2) pairs.push([points[i]! * s.w, points[i + 1]! * s.h]);
  const path = strokePath(pairs);
  strokes.set(points, { w: s.w, h: s.h, path });
  return path;
}

export function outline(ctx: CanvasRenderingContext2D, s: Shape): void {
  ctx.beginPath();
  if (s.kind === 'ellipse') ctx.ellipse(s.x + s.w / 2, s.y + s.h / 2, s.w / 2, s.h / 2, 0, 0, Math.PI * 2);
  else {
    corners(s).forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y)));
    ctx.closePath();
  }
}

export function fontSize(s: Pick<Shape, 'kind' | 'h' | 'text'>): number {
  if (s.kind === 'text') return s.h / LINE_HEIGHT / Math.max(1, (s.text ?? '').split('\n').length);
  return s.kind === 'note' ? 19 : 18;
}

export function wrap(ctx: CanvasRenderingContext2D, text: string, width: number): string[] {
  const out: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const next = line ? `${line} ${word}` : word;
      if (line && ctx.measureText(next).width > width) {
        out.push(line);
        line = word;
      } else line = next;
    }
    out.push(line);
  }
  return out;
}

/** How much of a shape's width text may use before it pokes out of a slanted side. */
export const textWidth = (s: Pick<Shape, 'kind' | 'w'>): number =>
  s.kind === 'rect' || s.kind === 'note' ? s.w - 28 : s.kind === 'hexagon' || s.kind === 'ellipse' ? s.w * 0.72 : s.w * 0.52;

function drawText(ctx: CanvasRenderingContext2D, s: Shape): void {
  if (!s.text) return;
  const size = fontSize(s);
  ctx.font = `${s.kind === 'text' ? 650 : 550} ${size}px ${FONT}`;
  ctx.textBaseline = 'middle';
  if (s.kind === 'text') {
    ctx.fillStyle = COLORS[s.color] ?? COLORS.paper;
    ctx.textAlign = 'left';
    s.text.split('\n').forEach((line, i) => ctx.fillText(line, s.x, s.y + (i + 0.5) * size * LINE_HEIGHT));
    return;
  }
  ctx.fillStyle = s.color === 'ink' ? COLORS.paper : COLORS.ink;
  const lines = wrap(ctx, s.text, textWidth(s));
  const left = s.kind === 'note';
  ctx.textAlign = left ? 'left' : 'center';
  const x = left ? s.x + 14 : s.x + s.w / 2;
  const height = lines.length * size * LINE_HEIGHT;
  const top = left ? s.y + 14 : s.y + (s.kind === 'triangle' ? s.h * 0.64 : s.h / 2) - height / 2;
  lines.forEach((line, i) => ctx.fillText(line, x, top + (i + 0.5) * size * LINE_HEIGHT));
}

export function drawShape(ctx: CanvasRenderingContext2D, s: Shape, find: Lookup, lift = false, zoom = 1): void {
  const color = COLORS[s.color] ?? COLORS.paper;
  if (s.kind === 'pen') {
    ctx.save();
    ctx.translate(s.x, s.y);
    ctx.fillStyle = color;
    ctx.fill(penPath(s));
    ctx.restore();
    return;
  }
  if (isLine(s)) {
    const [a, b] = ends(s, find);
    drawLine(ctx, a, b, color, s.kind === 'arrow');
    return;
  }
  if (isClosed(s)) {
    // Paper lying on the mat: a hard, close shadow. Lifted paper casts a longer one.
    if (lift || zoom > 0.2) {
      ctx.save();
      ctx.translate(lift ? 7 : 2.5, lift ? 9 : 3);
      ctx.fillStyle = 'rgb(9 45 36 / 0.4)';
      outline(ctx, s);
      ctx.fill();
      ctx.restore();
    }
    ctx.fillStyle = color;
    outline(ctx, s);
    ctx.fill();
  }
  if (fontSize(s) * zoom > 3.5) drawText(ctx, s); // Smaller than that nobody can read it, and text is the slowest thing to draw.
}

function drawLine(ctx: CanvasRenderingContext2D, a: Point, b: Point, color: string, arrow: boolean): void {
  const length = Math.hypot(b.x - a.x, b.y - a.y);
  if (length < 1) return;
  const ux = (b.x - a.x) / length;
  const uy = (b.y - a.y) / length;
  const head = arrow ? Math.min(17, length * 0.5) : 0;
  ctx.strokeStyle = ctx.fillStyle = color;
  ctx.lineWidth = 4;
  ctx.lineCap = arrow ? 'butt' : 'round';
  ctx.beginPath();
  ctx.moveTo(a.x, a.y);
  ctx.lineTo(b.x - ux * head * 0.8, b.y - uy * head * 0.8);
  ctx.stroke();
  if (!arrow) return;
  ctx.beginPath();
  ctx.moveTo(b.x, b.y);
  ctx.lineTo(b.x - ux * head - uy * head * 0.55, b.y - uy * head + ux * head * 0.55);
  ctx.lineTo(b.x - ux * head + uy * head * 0.55, b.y - uy * head - ux * head * 0.55);
  ctx.fill();
}

/** Applies the camera, then draws only what is on screen. */
export function drawShapes(ctx: CanvasRenderingContext2D, shapes: readonly Shape[], cam: Camera, w: number, h: number, find: Lookup, lifted?: ReadonlySet<string>, hide?: string): void {
  const view: Box = { x: cam.x - 20, y: cam.y - 20, w: w / cam.zoom + 40, h: h / cam.zoom + 40 };
  ctx.save();
  ctx.scale(cam.zoom, cam.zoom);
  ctx.translate(-cam.x, -cam.y);
  for (const s of shapes) if (s.id !== hide && overlaps(bounds(s, find), view)) drawShape(ctx, s, find, lifted?.has(s.id), cam.zoom);
  ctx.restore();
}

export function drawGuides(ctx: CanvasRenderingContext2D, guides: readonly Guide[], cam: Camera): void {
  ctx.strokeStyle = COLORS.sun;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (const g of guides) {
    const at = (v: number, axis: 'x' | 'y') => (v - cam[axis]) * cam.zoom;
    if (g.axis === 'x') { ctx.moveTo(at(g.at, 'x'), at(g.from, 'y')); ctx.lineTo(at(g.at, 'x'), at(g.to, 'y')); }
    else { ctx.moveTo(at(g.from, 'x'), at(g.at, 'y')); ctx.lineTo(at(g.to, 'x'), at(g.at, 'y')); }
  }
  ctx.stroke();
}

/** The whole drawing as a picture, twice the size for sharp printing. */
export async function toPng(shapes: readonly Shape[], box: Box, find: Lookup): Promise<Blob> {
  const pad = 48;
  // Browsers refuse very large canvases, so huge boards are exported smaller.
  const scale = Math.min(2, 8000 / Math.max(box.w + pad * 2, box.h + pad * 2));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round((box.w + pad * 2) * scale);
  canvas.height = Math.round((box.h + pad * 2) * scale);
  const ctx = canvas.getContext('2d')!;
  const cam = { x: box.x - pad, y: box.y - pad, zoom: scale };
  ctx.fillStyle = MAT;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  drawShapes(ctx, shapes, cam, canvas.width, canvas.height, find);
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('The picture could not be made.'))), 'image/png'));
}
