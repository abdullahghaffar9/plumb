import type { Drawing } from './document.js';
import type { Editor } from './editor.js';
import { ends, middle, type Point } from './geometry.js';
import type { ColorName, Kind, Shape } from './shapes.js';

/** What the front page shows: a small plan made on the board itself, in the order a person would draw it. */
const PLAN: (Omit<Shape, 'z'>)[] = [
  closed('door', 'rect', 0, 0, 190, 104, 'paper', 'Order comes in'),
  closed('ask', 'diamond', 290, -34, 200, 172, 'sun', 'In stock?'),
  arrow('a1', 'door', 'ask'),
  closed('pack', 'rect', 600, 0, 190, 104, 'sky', 'Pack it'),
  arrow('a2', 'ask', 'pack'),
  closed('yes', 'text', 527, 14, 40, 24, 'paper', 'Yes'),
  closed('make', 'rect', 295, 250, 190, 104, 'coral', 'Make one'),
  arrow('a3', 'ask', 'make'),
  closed('no', 'text', 404, 176, 30, 24, 'paper', 'No'),
  closed('ship', 'ellipse', 612, 238, 166, 128, 'pink', 'Ship by 4 pm'),
  arrow('a4', 'pack', 'ship'),
  arrow('a5', 'make', 'ship'),
];

function closed(id: string, kind: Kind, x: number, y: number, w: number, h: number, color: ColorName, text: string) {
  return { id, kind, x, y, w, h, color, text };
}
function arrow(id: string, from: string, to: string) {
  return { id, kind: 'arrow' as const, x: 0, y: 0, w: 1, h: 1, color: 'paper' as const, from, to };
}

export function fillStarter(drawing: Drawing): void {
  drawing.edit(() => PLAN.forEach((s, z) => drawing.add({ ...s, z })));
  drawing.forget();
}

/**
 * Draws the plan with a pencil. Each shape starts as a shaky sketch and goes through the same network as a visitor's own,
 * so the opening is the product working. Any click or key finishes it at once.
 */
export async function playStarter(editor: Editor, signal: AbortSignal): Promise<void> {
  const { drawing } = editor;
  const made = new Map<string, string>(); // From the plan's names to the shapes the strokes became.
  const plan = new Map(PLAN.map((s) => [s.id, { ...s, z: 0 }]));
  const typing: Promise<void>[] = [];
  for (const wish of PLAN) {
    if (signal.aborted) break;
    if (wish.kind === 'text') {
      made.set(wish.id, wish.id);
      drawing.add({ ...wish, z: drawing.top() });
      continue;
    }
    const path = shaky(wish, (id) => plan.get(id));
    editor.color = wish.color;
    await editor.carry({ x: path[0]![0], y: path[0]![1] }, 190, signal);
    const id = await editor.perform(path, wish.kind === 'arrow' ? 260 : 620, signal);
    if (!id || signal.aborted) break;
    made.set(wish.id, id);
    // On a small screen a short stroke is too small to judge, and the app rightly leaves it alone. The plan still needs it.
    if (drawing.find(id)?.kind !== wish.kind) drawing.change(id, { ...wish, id, points: undefined, from: made.get(wish.from!), to: made.get(wish.to!) } as Partial<Shape>);
    // The sketch lands within a few units of the plan. Put it exactly there so the finished board is tidy.
    if (wish.kind !== 'arrow') {
      const { x, y, w, h, text } = wish;
      editor.settle(id, { x, y, w, h });
      typing.push(type(text!, (part) => drawing.change(id, { text: part }), signal));
    }
  }
  await Promise.all(typing);
  editor.pencil = undefined;
  editor.justTidied = undefined;
  editor.color = 'paper';
  if (signal.aborted || PLAN.some((s) => !made.has(s.id))) {
    drawing.remove(drawing.all().map((s) => s.id));
    fillStarter(drawing);
  }
  drawing.forget();
  editor.changed();
}

async function type(text: string, show: (part: string) => void, signal: AbortSignal): Promise<void> {
  for (let i = 1; i <= text.length && !signal.aborted; i++) {
    await new Promise((r) => setTimeout(r, 24));
    if (!signal.aborted) show(text.slice(0, i));
  }
}

/** The outline a person would draw for this shape: corners a little off, sides a little bent. */
function shaky(s: Omit<Shape, 'z'>, find: (id: string) => Shape | undefined): [number, number][] {
  const c = middle(s);
  const round: Point[] = Array.from({ length: 33 }, (_, i) => ({ x: c.x + (Math.cos(i / 5 - 2) * s.w) / 2, y: c.y + (Math.sin(i / 5 - 2) * s.h) / 2 }));
  const corners: Point[] =
    s.kind === 'arrow' ? ends({ ...s, z: 0 }, find)
    : s.kind === 'ellipse' ? round
    : s.kind === 'diamond' ? [{ x: c.x, y: s.y }, { x: s.x + s.w, y: c.y }, { x: c.x, y: s.y + s.h }, { x: s.x, y: c.y }, { x: c.x + 5, y: s.y - 3 }]
    : [{ x: s.x, y: s.y }, { x: s.x + s.w, y: s.y + 4 }, { x: s.x + s.w - 4, y: s.y + s.h }, { x: s.x - 3, y: s.y + s.h - 3 }, { x: s.x + 4, y: s.y - 4 }];
  const steps = s.kind === 'ellipse' ? 3 : 22;
  return corners.slice(1).flatMap((b, i) => {
    const a = corners[i]!;
    return Array.from({ length: steps }, (_, k): [number, number] => {
      const t = k / (steps - 1);
      const n = i * steps + k;
      return [a.x + (b.x - a.x) * t + Math.sin(n / 3.1) * 3.4, a.y + (b.y - a.y) * t + Math.cos(n / 4.3) * 3.4];
    });
  });
}
