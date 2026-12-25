import { bounds, boxOf, contains, corners, ends, hit, isInside, middle, resize, snap, union, type Box, type Guide, type Handle, type Point } from './geometry.js';
import type { Presence } from './connection.js';
import type { Drawing } from './document.js';
import { recognise, type Tidy } from './recognise/index.js';
import { LINE_HEIGHT, drawGuides, drawMat, drawPencil, drawShape, drawShapes, strokePath, type Camera } from './render.js';
import { COLORS, holdsText, isClosed, isLine, type ColorName, type Kind, type Shape } from './shapes.js';

export type Tool = 'select' | 'hand' | 'pen' | 'erase' | Exclude<Kind, 'pen'>;

type Gesture =
  | { type: 'pan'; last: Point }
  | { type: 'draw'; points: [number, number][] }
  | { type: 'erase'; gone: Set<string> }
  | { type: 'create'; start: Point; shape: Shape }
  | { type: 'maybe-move'; start: Point; hitId: string; already: boolean }
  | { type: 'move'; start: Point; from: Map<string, Point>; box: Box; others: Box[] }
  | { type: 'resize'; handle: Handle; box: Box; from: Map<string, Shape> }
  | { type: 'end'; id: string; which: 'from' | 'to' }
  | { type: 'marquee'; start: Point; now: Point; keep: string[] };

/** What the editor needs to show other people. A server connection has it, and so does a cable between two boards on one page. */
export interface Peers {
  readonly others: ReadonlyMap<number, Presence>;
  setPresence(change: Partial<Presence>): void;
}

interface Morph { id: string; from: [number, number][]; to: [number, number][]; started: number }

const HANDLES: readonly Handle[] = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
const MORPH_MS = 240;
const ease = (t: number) => 1 - (1 - t) ** 4;
export const newId = (): string => crypto.randomUUID().replaceAll('-', '').slice(0, 14);
export const personColor = (hue: number): string => `hsl(${hue} 85% 72%)`;

/** Everything that happens on the canvas: tools, selection, camera and drawing. React only draws the panels around it. */
export class Editor {
  tool: Tool = 'select';
  color: ColorName = 'paper';
  tidy = true;
  selection = new Set<string>();
  editing: string | undefined;
  camera: Camera = { x: 0, y: 0, zoom: 1 };
  /** Set right after a sketch becomes a clean shape, so the toolbar can offer to put the sketch back. */
  justTidied: { kind: Tidy['kind']; sure: number; ms: number } | undefined;
  /** A pencil lying on the board or drawing by itself, for the opening of the front page. */
  pencil: { at: Point; lifted: boolean } | undefined;

  private ctx: CanvasRenderingContext2D;
  private width = 0;
  private height = 0;
  private gesture: Gesture | undefined;
  private pointers = new Map<number, Point>();
  private pinch: { distance: number; middle: Point } | undefined;
  private space = false;
  private guides: Guide[] = [];
  private morph: Morph | undefined;
  private queued = false;
  private hover: string | undefined;
  private clipboard: Shape[] = [];
  private cursors = new Map<number, { at: Point; to: Point }>();
  private off: (() => void)[] = [];
  private watchers = new Set<() => void>();
  private reduced = matchMedia('(prefers-reduced-motion: reduce)');

  constructor(private readonly canvas: HTMLCanvasElement, readonly drawing: Drawing, readonly connection: () => Peers | undefined, embedded = false) {
    this.ctx = canvas.getContext('2d')!;
    const on = <K extends keyof HTMLElementEventMap>(el: HTMLElement | Window, name: K, run: (e: HTMLElementEventMap[K]) => void, options?: AddEventListenerOptions) => {
      el.addEventListener(name, run as EventListener, options);
      this.off.push(() => el.removeEventListener(name, run as EventListener, options));
    };
    on(canvas, 'pointerdown', this.down);
    on(canvas, 'pointermove', this.move);
    on(canvas, 'pointerup', this.up);
    on(canvas, 'pointercancel', this.up);
    on(canvas, 'pointerleave', () => this.connection()?.setPresence({ cursor: null }));
    on(canvas, 'dblclick', this.doubleClick);
    // Inside a longer page the wheel scrolls the page, and keys belong to the board that was clicked last.
    if (!embedded) on(canvas, 'wheel', this.wheel, { passive: false });
    on(embedded ? canvas : window, 'keydown', this.keyDown);
    on(window, 'keyup', (e) => { if (e.code === 'Space') { this.space = false; this.cursor(); } });
    this.off.push(drawing.watch(() => {
      for (const id of this.selection) if (!drawing.find(id)) this.selection.delete(id);
      if (this.editing && !drawing.find(this.editing)) this.editing = undefined;
      this.changed();
    }));
    const size = new ResizeObserver(() => this.fit());
    size.observe(canvas);
    this.off.push(() => size.disconnect());
    this.fit();
  }

  destroy(): void {
    for (const f of this.off) f();
  }

  watch = (run: () => void): (() => void) => {
    this.watchers.add(run);
    return () => this.watchers.delete(run);
  };

  /** Something the panels show has changed. */
  changed(): void {
    for (const w of this.watchers) w();
    this.draw();
  }

  // Commands, used by the panels and the keyboard

  setTool(tool: Tool): void {
    this.tool = tool;
    this.justTidied = undefined;
    if (tool !== 'select') this.select([]);
    this.cursor();
    this.changed();
  }

  setColor(color: ColorName): void {
    this.color = color;
    if (this.selection.size) this.drawing.edit(() => this.selection.forEach((id) => this.drawing.change(id, { color })));
    this.changed();
  }

  select(ids: Iterable<string>): void {
    this.selection = new Set(ids);
    this.connection()?.setPresence({ selection: [...this.selection] });
    this.changed();
  }

  selected(): Shape[] {
    return [...this.selection].map(this.drawing.find).filter((s) => s !== undefined);
  }

  remove(): void {
    this.drawing.remove(this.selection);
    this.select([]);
  }

  duplicate(): void {
    this.paste(this.selected(), 24);
  }

  order(where: 'front' | 'back'): void {
    const shapes = this.selected().sort((a, b) => a.z - b.z);
    this.drawing.edit(() => {
      if (where === 'front') for (const s of shapes) this.drawing.change(s.id, { z: this.drawing.top() });
      else for (const s of shapes.reverse()) this.drawing.change(s.id, { z: this.drawing.bottom() });
    });
  }

  undo(): void { this.justTidied = undefined; this.drawing.undo(); this.changed(); }
  redo(): void { this.drawing.redo(); this.changed(); }

  setText(id: string, text: string, size?: { w: number; h: number }): void {
    this.drawing.change(id, { text, ...size });
  }

  startEditing(id: string): void {
    this.drawing.startStep();
    this.editing = id;
    this.select([id]);
  }

  stopEditing(): void {
    const s = this.editing && this.drawing.find(this.editing);
    if (this.editing === undefined) return;
    this.editing = undefined;
    if (s && s.kind === 'text' && !s.text?.trim()) this.drawing.remove([s.id]);
    this.drawing.endStep();
    this.changed();
  }

  zoomBy(factor: number, at: Point = { x: this.width / 2, y: this.height / 2 }): void {
    const zoom = Math.min(6, Math.max(0.08, this.camera.zoom * factor));
    const p = this.toBoard(at);
    this.camera = { x: p.x - at.x / zoom, y: p.y - at.y / zoom, zoom };
    this.changed();
  }

  /** Shows everything on the board, inside the part of the screen the panels leave free. */
  zoomToFit(limit = 1.4, free: { left: number; top: number; bottom?: number } = { left: this.width < 640 ? 24 : 60, top: 130 }): void {
    const box = union(this.drawing.all().map((s) => bounds(s, this.drawing.find)));
    if (!box) this.camera = { x: -this.width / 2, y: -this.height / 2, zoom: 1 };
    else {
      const w = this.width - free.left - Math.min(60, free.left);
      const h = this.height - free.top - (free.bottom ?? (this.width < 640 ? 200 : 150));
      const zoom = Math.max(0.08, Math.min(limit, w / (box.w || 1), h / (box.h || 1)));
      const c = middle(box);
      this.camera = { x: c.x - (free.left + w / 2) / zoom, y: c.y - (free.top + h / 2) / zoom, zoom };
    }
    this.changed();
  }

  toScreen(p: Point): Point {
    return { x: (p.x - this.camera.x) * this.camera.zoom, y: (p.y - this.camera.y) * this.camera.zoom };
  }

  // Pointer

  private toBoard(p: Point): Point {
    return { x: p.x / this.camera.zoom + this.camera.x, y: p.y / this.camera.zoom + this.camera.y };
  }

  private at(e: { clientX: number; clientY: number }): Point {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  }

  private topmost(p: Point, only: (s: Shape) => boolean = () => true): Shape | undefined {
    const slack = 7 / this.camera.zoom;
    return this.drawing.all().findLast((s) => only(s) && hit(s, p, slack, this.drawing.find));
  }

  private down = (e: PointerEvent): void => {
    if (this.editing) this.stopEditing();
    this.canvas.focus({ preventScroll: true });
    this.canvas.setPointerCapture(e.pointerId);
    const screen = this.at(e);
    this.pointers.set(e.pointerId, screen);
    this.justTidied = undefined;
    if (this.pointers.size === 2) return this.startPinch();
    if (this.pointers.size > 2 || this.gesture) return;
    const p = this.toBoard(screen);
    if (e.button === 1 || this.space || this.tool === 'hand') {
      this.gesture = { type: 'pan', last: screen };
      return this.cursor();
    }
    if (e.button !== 0) return;

    if (this.tool === 'pen') this.gesture = { type: 'draw', points: [[p.x, p.y]] };
    else if (this.tool === 'erase') {
      this.gesture = { type: 'erase', gone: new Set() };
      this.eraseAt(p);
    } else if (this.tool === 'text') {
      e.preventDefault();
      this.drawing.startStep();
      const h = (28 / Math.max(0.4, Math.min(1.5, this.camera.zoom))) * LINE_HEIGHT;
      const shape = this.make('text', { x: p.x, y: p.y - h / 2, w: 20, h });
      this.drawing.add({ ...shape, text: '' });
      this.tool = 'select';
      this.startEditing(shape.id);
      this.drawing.endStep();
    } else if (this.tool === 'select') this.pressSelect(p, screen, e.shiftKey);
    else {
      const shape = this.make(this.tool, { ...p, w: 0, h: 0 });
      if (isLine(shape)) {
        const from = this.topmost(p, isClosed)?.id;
        if (from) shape.from = from;
      }
      this.gesture = { type: 'create', start: p, shape };
    }
    this.draw();
  };

  private pressSelect(p: Point, screen: Point, add: boolean): void {
    const grabbed = this.handleAt(screen);
    if (grabbed) {
      this.drawing.startStep();
      if (grabbed.type === 'end') this.gesture = grabbed;
      else this.gesture = { type: 'resize', handle: grabbed.handle, box: this.selectionBox()!, from: new Map(this.selected().map((s) => [s.id, { ...s, ...bounds(s, this.drawing.find) }])) };
      return;
    }
    const s = this.topmost(p);
    if (!s) {
      this.gesture = { type: 'marquee', start: p, now: p, keep: add ? [...this.selection] : [] };
      if (!add) this.select([]);
      return;
    }
    const already = this.selection.has(s.id);
    if (!already) this.select(add ? [...this.selection, s.id] : [s.id]);
    else if (add) return this.select([...this.selection].filter((id) => id !== s.id));
    this.gesture = { type: 'maybe-move', start: p, hitId: s.id, already };
  }

  private move = (e: PointerEvent): void => {
    const screen = this.at(e);
    if (this.pointers.has(e.pointerId)) this.pointers.set(e.pointerId, screen);
    if (this.pinch) return this.movePinch();
    const p = this.toBoard(screen);
    const g = this.gesture;
    this.connection()?.setPresence({ cursor: [Math.round(p.x), Math.round(p.y)] });
    if (!g) return this.point(p, screen);

    switch (g.type) {
      case 'pan':
        this.camera = { ...this.camera, x: this.camera.x - (screen.x - g.last.x) / this.camera.zoom, y: this.camera.y - (screen.y - g.last.y) / this.camera.zoom };
        g.last = screen;
        return this.changed();
      case 'draw': {
        // Browsers bundle fast movement into one event. Unpack it or quick curves turn into corners.
        const events = e.getCoalescedEvents?.() ?? [];
        for (const c of events.length ? events : [e]) {
          const q = this.toBoard(this.at(c));
          const last = g.points.at(-1)!;
          if (Math.hypot(q.x - last[0], q.y - last[1]) * this.camera.zoom > 1.5) g.points.push([q.x, q.y]);
        }
        this.connection()?.setPresence({ stroke: g.points.slice(-600).flat().map(Math.round) });
        break;
      }
      case 'erase':
        this.eraseAt(p);
        break;
      case 'create':
        this.shapeTo(g.shape, g.start, p, e.shiftKey);
        break;
      case 'maybe-move': {
        if (Math.hypot(p.x - g.start.x, p.y - g.start.y) * this.camera.zoom < 4) return;
        if (e.altKey) this.paste(this.selected(), 0);
        const moving = this.selected();
        const box = this.selectionBox();
        if (!box) return;
        this.drawing.startStep();
        const others = this.drawing.all().filter((s) => !this.selection.has(s.id) && !isLine(s) && s.kind !== 'pen').map((s) => bounds(s, this.drawing.find));
        this.gesture = { type: 'move', start: g.start, from: new Map(moving.map((s) => [s.id, { x: s.x, y: s.y }])), box, others };
        return this.move(e);
      }
      case 'move': {
        let dx = p.x - g.start.x;
        let dy = p.y - g.start.y;
        if (e.shiftKey) Math.abs(dx) > Math.abs(dy) ? (dy = 0) : (dx = 0);
        const s = e.ctrlKey || e.metaKey ? { dx: 0, dy: 0, guides: [] } : snap({ ...g.box, x: g.box.x + dx, y: g.box.y + dy }, g.others, 6 / this.camera.zoom);
        this.guides = s.guides;
        this.drawing.edit(() => g.from.forEach((from, id) => this.drawing.change(id, { x: from.x + dx + s.dx, y: from.y + dy + s.dy })));
        break;
      }
      case 'resize': {
        const keep = e.shiftKey !== [...g.from.values()].some((s) => s.kind === 'text');
        const box = resize(g.box, g.handle, p, keep);
        const sx = box.w / (g.box.w || 1);
        const sy = box.h / (g.box.h || 1);
        this.drawing.edit(() => g.from.forEach((s, id) => {
          if (isLine(s)) return;
          this.drawing.change(id, { x: box.x + (s.x - g.box.x) * sx, y: box.y + (s.y - g.box.y) * sy, w: Math.max(4, s.w * sx), h: Math.max(4, s.h * sy) });
        }));
        break;
      }
      case 'end': {
        const s = this.drawing.find(g.id);
        if (!s) return;
        const target = this.topmost(p, (o) => isClosed(o) && o.id !== (g.which === 'from' ? s.to : s.from))?.id;
        const end = { x: s.x + s.w, y: s.y + s.h };
        this.hover = target;
        this.drawing.change(g.id, g.which === 'from'
          ? { x: p.x, y: p.y, w: end.x - p.x, h: end.y - p.y, from: target! }
          : { w: p.x - s.x, h: p.y - s.y, to: target! });
        break;
      }
      case 'marquee': {
        g.now = p;
        const box = boxOf(g.start, p);
        this.select([...g.keep, ...this.drawing.all().filter((s) => contains(box, bounds(s, this.drawing.find))).map((s) => s.id)]);
        break;
      }
    }
    this.draw();
  };

  private up = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pinch) {
      if (this.pointers.size < 2) this.pinch = undefined;
      return;
    }
    const g = this.gesture;
    this.gesture = undefined;
    this.guides = [];
    this.hover = undefined;
    if (!g) return;
    switch (g.type) {
      case 'draw':
        this.connection()?.setPresence({ stroke: null });
        if (e.type !== 'pointercancel') this.finishStroke(g.points);
        break;
      case 'create':
        this.finishCreate(g.shape);
        break;
      case 'erase':
        if (g.gone.size) this.drawing.remove(g.gone);
        break;
      case 'maybe-move':
        // A plain click on one of several selected shapes picks just that one.
        if (g.already && !e.shiftKey) this.select([g.hitId]);
        break;
      case 'move':
      case 'resize':
      case 'end':
        this.drawing.endStep();
        break;
    }
    this.cursor();
    this.changed();
  };

  private finishStroke(points: [number, number][]): void {
    const box = boxOf({ x: Math.min(...points.map((p) => p[0])), y: Math.min(...points.map((p) => p[1])) }, { x: Math.max(...points.map((p) => p[0])), y: Math.max(...points.map((p) => p[1])) });
    const w = Math.max(box.w, 0.01);
    const h = Math.max(box.h, 0.01);
    const round = (v: number) => Math.round(v * 1e4) / 1e4;
    const sketch: Shape = { ...this.make('pen', { ...box, w, h }), points: points.flatMap(([x, y]) => [round((x - box.x) / w), round((y - box.y) / h)]) };
    this.drawing.add(sketch);
    if (!this.tidy) return;

    const started = performance.now();
    const found = recognise(points.map(([x, y]) => ({ x, y })), this.camera.zoom);
    const ms = performance.now() - started;
    if (!found) return;
    const clean: Shape = { ...this.make(found.kind, found), id: sketch.id, z: sketch.z };
    if (found.kind === 'line') {
      // A line drawn from one shape to another was meant to connect them.
      const from = this.near(points[0]!);
      const to = this.near(points.at(-1)!);
      if (from && to && from !== to) Object.assign(clean, { kind: 'arrow', from, to });
    }
    // Two steps on purpose: one undo gives the sketch back.
    this.drawing.edit(() => {
      this.drawing.change(sketch.id, { ...clean, points: undefined } as Partial<Shape>);
    });
    this.justTidied = { kind: found.kind, sure: found.sure, ms };
    if (!this.reduced.matches) this.morph = { id: sketch.id, from: evenly(points, 72), to: tracing(clean, evenly(points, 72), this.drawing), started: performance.now() };
  }

  /** Draws a stroke by itself, as a person would, and returns what it became. */
  async perform(points: [number, number][], ms: number, signal: AbortSignal): Promise<string | undefined> {
    const count = Math.max(24, Math.round(ms / 8));
    const path = evenly(points, count);
    const drawn: [number, number][] = [path[0]!];
    this.gesture = { type: 'draw', points: drawn };
    await frames(ms, signal, (t) => {
      const upTo = Math.round((t < 0.5 ? 2 * t * t : 1 - (2 - 2 * t) ** 2 / 2) * (count - 1));
      while (drawn.length <= upTo) drawn.push(path[drawn.length]!);
      this.pencil = { at: { x: drawn.at(-1)![0], y: drawn.at(-1)![1] }, lifted: false };
      this.draw();
    });
    this.gesture = undefined;
    if (signal.aborted) return undefined;
    this.finishStroke(path);
    this.changed();
    return this.drawing.all().at(-1)?.id;
  }

  /** Changes where a shape that is still straightening will end up. */
  settle(id: string, box: Box): void {
    this.drawing.change(id, box);
    const s = this.drawing.find(id);
    if (this.morph?.id === id && s) this.morph.to = tracing(s, this.morph.from, this.drawing);
  }

  /** Moves the pencil through the air. */
  async carry(to: Point, ms: number, signal: AbortSignal): Promise<void> {
    const from = this.pencil?.at ?? { x: to.x + 260, y: to.y + 200 };
    await frames(ms, signal, (t) => {
      const e = ease(t);
      this.pencil = { at: { x: from.x + (to.x - from.x) * e, y: from.y + (to.y - from.y) * e }, lifted: t < 1 };
      this.draw();
    });
  }

  private near([x, y]: [number, number]): string | undefined {
    const slack = 26 / this.camera.zoom;
    return this.drawing.all().findLast((s) => isClosed(s) && isInside({ x: s.x - slack, y: s.y - slack, w: s.w + slack * 2, h: s.h + slack * 2 }, { x, y }))?.id;
  }

  private finishCreate(shape: Shape): void {
    const small = Math.hypot(shape.w, shape.h) * this.camera.zoom < 6;
    if (small && isLine(shape)) return;
    if (small) {
      // A click without dragging makes a shape of a normal size, centred on the pointer.
      const [w, h] = shape.kind === 'note' ? [200, 200] : shape.kind === 'rect' ? [180, 110] : [130, 130];
      Object.assign(shape, { x: shape.x - w / 2, y: shape.y - h / 2, w, h });
    }
    this.drawing.add(shape);
    this.tool = 'select';
    this.select([shape.id]);
    if (shape.kind === 'note') this.startEditing(shape.id);
  }

  private shapeTo(s: Shape, a: Point, b: Point, even: boolean): void {
    if (isLine(s)) {
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      if (even) {
        const step = Math.PI / 12;
        const angle = Math.round(Math.atan2(dy, dx) / step) * step;
        const length = Math.hypot(dx, dy);
        dx = Math.cos(angle) * length;
        dy = Math.sin(angle) * length;
      }
      Object.assign(s, { w: dx, h: dy });
      const to = this.topmost(b, (o) => isClosed(o) && o.id !== s.from)?.id;
      if (to) s.to = to;
      else delete s.to;
      this.hover = to;
      return;
    }
    if (even || s.kind === 'note') {
      const side = Math.max(Math.abs(b.x - a.x), Math.abs(b.y - a.y));
      b = { x: a.x + side * Math.sign(b.x - a.x || 1), y: a.y + side * Math.sign(b.y - a.y || 1) };
    }
    Object.assign(s, boxOf(a, b));
  }

  private make(kind: Kind, box: Box): Shape {
    const color = kind === 'note' && this.color === 'paper' ? 'sun' : this.color;
    return { id: newId(), kind, x: box.x, y: box.y, w: box.w, h: box.h, color, z: this.drawing.top() };
  }

  private eraseAt(p: Point): void {
    const g = this.gesture;
    if (g?.type !== 'erase') return;
    const s = this.topmost(p, (o) => !g.gone.has(o.id));
    if (s) g.gone.add(s.id);
  }

  private startPinch(): void {
    // The first finger may have begun a stroke. Two fingers always mean moving the board.
    if (this.gesture && ['move', 'resize', 'end'].includes(this.gesture.type)) this.drawing.endStep();
    this.gesture = undefined;
    this.connection()?.setPresence({ stroke: null });
    const [a, b] = [...this.pointers.values()] as [Point, Point];
    this.pinch = { distance: Math.hypot(a.x - b.x, a.y - b.y), middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
  }

  private movePinch(): void {
    const [a, b] = [...this.pointers.values()] as [Point, Point];
    const now = { distance: Math.hypot(a.x - b.x, a.y - b.y), middle: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 } };
    const was = this.pinch!;
    this.camera = { ...this.camera, x: this.camera.x - (now.middle.x - was.middle.x) / this.camera.zoom, y: this.camera.y - (now.middle.y - was.middle.y) / this.camera.zoom };
    this.pinch = now;
    this.zoomBy(now.distance / (was.distance || 1), now.middle);
  }

  private wheel = (e: WheelEvent): void => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 32 : 1;
    if (e.ctrlKey || e.metaKey) return this.zoomBy(Math.exp(-Math.max(-60, Math.min(60, e.deltaY * unit)) * 0.008), this.at(e));
    const [dx, dy] = e.shiftKey && !e.deltaX ? [e.deltaY, 0] : [e.deltaX, e.deltaY];
    this.camera = { ...this.camera, x: this.camera.x + (dx * unit) / this.camera.zoom, y: this.camera.y + (dy * unit) / this.camera.zoom };
    this.changed();
  };

  private doubleClick = (e: MouseEvent): void => {
    if (this.tool !== 'select') return;
    const p = this.toBoard(this.at(e));
    const s = this.topmost(p, holdsText);
    if (s) return this.startEditing(s.id);
    if (this.topmost(p)) return;
    this.tool = 'text';
    this.down(new PointerEvent('pointerdown', { clientX: e.clientX, clientY: e.clientY, button: 0 }));
    this.pointers.clear();
  };

  // Keyboard

  private keyDown = (e: KeyboardEvent): void => {
    const el = e.target as HTMLElement;
    if (el.closest('input, textarea, select, [contenteditable], dialog')) return;
    if (e.code === 'Space' && !el.closest('button')) {
      this.space = true;
      e.preventDefault();
      return this.cursor();
    }
    const run = this.command(e);
    if (!run) return;
    e.preventDefault();
    run();
  };

  private command(e: KeyboardEvent): (() => void) | undefined {
    const key = e.key.toLowerCase();
    if (e.ctrlKey || e.metaKey) {
      const mod: Record<string, () => void> = {
        z: () => (e.shiftKey ? this.redo() : this.undo()),
        y: () => this.redo(),
        a: () => { this.tool = 'select'; this.select(this.drawing.all().map((s) => s.id)); },
        d: () => this.duplicate(),
        c: () => { this.clipboard = structuredClone(this.selected()); },
        x: () => { this.clipboard = structuredClone(this.selected()); this.remove(); },
        v: () => { this.paste(this.clipboard, 24); this.clipboard = structuredClone(this.selected()); },
        '=': () => this.zoomBy(1.25), '+': () => this.zoomBy(1.25), '-': () => this.zoomBy(0.8), 0: () => this.zoomToFit(),
      };
      return mod[key];
    }
    const nudge = e.shiftKey ? 20 : 2;
    const by = (dx: number, dy: number) => () => this.drawing.edit(() => this.selected().forEach((s) => this.drawing.change(s.id, { x: s.x + dx, y: s.y + dy })));
    const plain: Record<string, () => void> = {
      v: () => this.setTool('select'), h: () => this.setTool('hand'), p: () => this.setTool('pen'), e: () => this.setTool('erase'),
      r: () => this.setTool('rect'), o: () => this.setTool('ellipse'), g: () => this.setTool('triangle'), d: () => this.setTool('diamond'),
      a: () => this.setTool('arrow'), l: () => this.setTool('line'), n: () => this.setTool('note'), t: () => this.setTool('text'),
      delete: () => this.remove(), backspace: () => this.remove(),
      escape: () => (this.tool === 'select' ? this.select([]) : this.setTool('select')),
      ']': () => this.order('front'), '[': () => this.order('back'),
      ...(this.selection.size && { arrowleft: by(-nudge, 0), arrowright: by(nudge, 0), arrowup: by(0, -nudge), arrowdown: by(0, nudge) }),
      ...(this.selection.size === 1 && { enter: () => { const s = this.selected()[0]; if (s && holdsText(s)) this.startEditing(s.id); } }),
    };
    return plain[key];
  }

  private paste(shapes: readonly Shape[], offset: number): void {
    if (!shapes.length) return;
    // Arrows between copied shapes should connect the copies, not the originals.
    const ids = new Map(shapes.map((s) => [s.id, newId()]));
    let z = this.drawing.top();
    this.drawing.edit(() => {
      for (const s of [...shapes].sort((a, b) => a.z - b.z)) {
        const copy = structuredClone({ ...s, id: ids.get(s.id)!, x: s.x + offset, y: s.y + offset, z: z++ });
        if (s.from) copy.from = ids.get(s.from) ?? s.from;
        if (s.to) copy.to = ids.get(s.to) ?? s.to;
        this.drawing.add(copy);
      }
    });
    this.select(ids.values());
  }

  // Handles

  selectionBox(): Box | undefined {
    return union(this.selected().map((s) => bounds(s, this.drawing.find)));
  }

  private singleLine(): Shape | undefined {
    const s = this.selected();
    return s.length === 1 && isLine(s[0]!) ? s[0] : undefined;
  }

  private lineEnds(s: Shape): [Point, Point] {
    return ends(s, this.drawing.find);
  }

  private handlePoints(): { handle: Handle; at: Point }[] {
    const box = this.selectionBox();
    if (!box || this.selected().every(isLine)) return [];
    const text = this.selected().every((s) => s.kind === 'text');
    return HANDLES.filter((h) => !text || h.length === 2).map((handle) => ({
      handle,
      at: this.toScreen({
        x: box.x + (handle.includes('w') ? 0 : handle.includes('e') ? box.w : box.w / 2),
        y: box.y + (handle.includes('n') ? 0 : handle.includes('s') ? box.h : box.h / 2),
      }),
    }));
  }

  private handleAt(p: Point): { type: 'resize'; handle: Handle } | { type: 'end'; id: string; which: 'from' | 'to' } | undefined {
    const close = (q: Point) => Math.hypot(q.x - p.x, q.y - p.y) < 11;
    const line = this.singleLine();
    if (line) {
      const [a, b] = this.lineEnds(line).map((q) => this.toScreen(q)) as [Point, Point];
      if (close(b)) return { type: 'end', id: line.id, which: 'to' };
      if (close(a)) return { type: 'end', id: line.id, which: 'from' };
      return undefined;
    }
    const h = this.handlePoints().find((q) => close(q.at));
    return h && { type: 'resize', handle: h.handle };
  }

  private point(p: Point, screen: Point): void {
    if (this.tool !== 'select' || this.space) return;
    const h = this.handleAt(screen);
    const css: Record<Handle, string> = { nw: 'nwse', se: 'nwse', ne: 'nesw', sw: 'nesw', n: 'ns', s: 'ns', e: 'ew', w: 'ew' };
    this.canvas.style.cursor = h ? (h.type === 'end' ? 'grab' : `${css[h.handle]}-resize`) : this.topmost(p) ? 'move' : 'default';
  }

  private cursor(): void {
    const pan = this.space || this.tool === 'hand';
    this.canvas.style.cursor = pan ? (this.gesture?.type === 'pan' ? 'grabbing' : 'grab') : this.tool === 'select' ? 'default' : this.tool === 'text' ? 'text' : 'crosshair';
  }

  // Drawing

  private fit(): void {
    const dpr = devicePixelRatio || 1;
    this.width = this.canvas.clientWidth;
    this.height = this.canvas.clientHeight;
    this.canvas.width = Math.round(this.width * dpr);
    this.canvas.height = Math.round(this.height * dpr);
    this.draw();
  }

  draw(): void {
    if (this.queued) return;
    this.queued = true;
    requestAnimationFrame(() => {
      this.queued = false;
      this.paint();
    });
  }

  private paint(): void {
    const { ctx, camera: cam, width, height } = this;
    const dpr = devicePixelRatio || 1;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawMat(ctx, cam, width, height);

    const g = this.gesture;
    const lifted = g?.type === 'move' ? this.selection : undefined;
    const find = this.drawing.find;
    const morphing = this.morph && performance.now() - this.morph.started < MORPH_MS ? this.morph : (this.morph = undefined);
    let shapes = this.drawing.all();
    if (g?.type === 'erase' && g.gone.size) shapes = shapes.filter((s) => !g.gone.has(s.id));
    // While someone types, a real text field shows the words instead.
    if (this.editing) shapes = shapes.map((s) => (s.id === this.editing ? { ...s, text: '' } : s));
    drawShapes(ctx, shapes, cam, width, height, find, lifted, morphing?.id);

    ctx.save();
    ctx.scale(cam.zoom, cam.zoom);
    ctx.translate(-cam.x, -cam.y);
    if (g?.type === 'create') drawShape(ctx, g.shape, find, true);
    if (g?.type === 'draw') {
      ctx.fillStyle = COLORS[this.color];
      ctx.fill(strokePath(g.points));
    }
    if (morphing) this.paintMorph(ctx, morphing);
    for (const o of this.connection()?.others.values() ?? []) {
      if (!o.stroke) continue;
      ctx.fillStyle = personColor(o.hue);
      const pairs: [number, number][] = [];
      for (let i = 0; i + 1 < o.stroke.length; i += 2) pairs.push([o.stroke[i]!, o.stroke[i + 1]!]);
      ctx.fill(strokePath(pairs));
    }
    ctx.restore();

    drawGuides(ctx, this.guides, cam);
    this.paintSelection(ctx);
    if (g?.type === 'marquee') {
      const a = this.toScreen(g.start);
      const b = this.toScreen(g.now);
      const m = boxOf(a, b);
      ctx.fillStyle = 'rgb(251 250 245 / 0.16)';
      ctx.fillRect(m.x, m.y, m.w, m.h);
      ctx.strokeStyle = COLORS.paper;
      ctx.lineWidth = 1.5;
      ctx.strokeRect(m.x, m.y, m.w, m.h);
    }
    if (this.pencil) drawPencil(ctx, this.toScreen(this.pencil.at), this.pencil.lifted);
    if (this.paintPeople(ctx) || morphing) this.draw();
  }

  private paintMorph(ctx: CanvasRenderingContext2D, m: Morph): void {
    const s = this.drawing.find(m.id);
    if (!s) return;
    const t = ease(Math.min(1, (performance.now() - m.started) / MORPH_MS));
    const points = m.from.map(([x, y], i) => [x + (m.to[i]![0] - x) * t, y + (m.to[i]![1] - y) * t] as [number, number]);
    const color = COLORS[s.color];
    if (isClosed(s)) {
      ctx.beginPath();
      points.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.globalAlpha = t;
      ctx.fillStyle = color;
      ctx.fill();
      ctx.globalAlpha = 1;
    }
    ctx.fillStyle = color;
    ctx.fill(strokePath(points));
  }

  private paintSelection(ctx: CanvasRenderingContext2D): void {
    if (this.editing) return;
    const frame = (s: Shape, color: string, width: number) => {
      const b = bounds(s, this.drawing.find);
      const a = this.toScreen(b);
      ctx.strokeStyle = color;
      ctx.lineWidth = width;
      ctx.strokeRect(a.x - 4, a.y - 4, b.w * this.camera.zoom + 8, b.h * this.camera.zoom + 8);
    };
    for (const o of this.connection()?.others.values() ?? []) for (const id of o.selection) {
      const s = this.drawing.find(id);
      if (s) frame(s, personColor(o.hue), 2);
    }
    const target = this.hover && this.drawing.find(this.hover);
    if (target) frame(target, COLORS.sun, 3);

    const dot = (p: Point) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 5.5, 0, Math.PI * 2);
      ctx.fillStyle = COLORS.paper;
      ctx.fill();
      ctx.strokeStyle = COLORS.ink;
      ctx.lineWidth = 2;
      ctx.stroke();
    };
    const line = this.singleLine();
    if (line) return this.lineEnds(line).forEach((p) => dot(this.toScreen(p)));
    const selected = this.selected();
    if (!selected.length || this.gesture?.type === 'move') return;
    const box = this.selectionBox()!;
    const a = this.toScreen(box);
    ctx.strokeStyle = COLORS.paper;
    ctx.lineWidth = 1.5;
    ctx.strokeRect(a.x, a.y, box.w * this.camera.zoom, box.h * this.camera.zoom);
    this.handlePoints().forEach((h) => dot(h.at));
  }

  /** Glides other people's pointers between updates. Returns true while any is still moving. */
  private paintPeople(ctx: CanvasRenderingContext2D): boolean {
    let moving = false;
    const others = this.connection()?.others;
    for (const id of this.cursors.keys()) if (!others?.get(id)?.cursor) this.cursors.delete(id);
    others?.forEach((o, id) => {
      if (!o.cursor) return;
      const to = { x: o.cursor[0], y: o.cursor[1] };
      const c = this.cursors.get(id) ?? { at: to, to };
      c.to = to;
      const gap = Math.hypot(to.x - c.at.x, to.y - c.at.y) * this.camera.zoom;
      c.at = gap < 0.5 ? to : { x: c.at.x + (to.x - c.at.x) * 0.35, y: c.at.y + (to.y - c.at.y) * 0.35 };
      if (gap >= 0.5) moving = true;
      this.cursors.set(id, c);
      const p = this.toScreen(c.at);
      const color = personColor(o.hue);
      ctx.fillStyle = color;
      ctx.strokeStyle = COLORS.ink;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x + 5, p.y + 19);
      ctx.lineTo(p.x + 9.5, p.y + 11);
      ctx.lineTo(p.x + 18, p.y + 8.5);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.font = "600 14px 'Familjen Grotesk Variable', system-ui, sans-serif";
      const w = ctx.measureText(o.name).width;
      ctx.beginPath();
      ctx.roundRect(p.x + 14, p.y + 19, w + 16, 25, 5);
      ctx.fill();
      ctx.fillStyle = COLORS.ink;
      ctx.textAlign = 'left';
      ctx.textBaseline = 'middle';
      ctx.fillText(o.name, p.x + 22, p.y + 32);
    });
    return moving;
  }
}

/** Calls `run` every frame with 0 to 1, until the time is up or someone interrupts. */
function frames(ms: number, signal: AbortSignal, run: (t: number) => void): Promise<void> {
  return new Promise((resolve) => {
    const started = performance.now();
    const step = () => {
      if (signal.aborted) return resolve();
      const t = Math.min(1, (performance.now() - started) / ms);
      run(t);
      if (t < 1) requestAnimationFrame(step);
      else resolve();
    };
    step();
  });
}

/** `count` points spread evenly along a path. */
function evenly(points: readonly (readonly [number, number])[], count: number): [number, number][] {
  const along = [0];
  for (let i = 1; i < points.length; i++) along.push(along[i - 1]! + Math.hypot(points[i]![0] - points[i - 1]![0], points[i]![1] - points[i - 1]![1]));
  const total = along.at(-1)!;
  let j = 0;
  return Array.from({ length: count }, (_, i) => {
    const at = (total * i) / (count - 1);
    while (j < along.length - 2 && along[j + 1]! < at) j++;
    const a = points[j]!;
    const b = points[j + 1] ?? a;
    const t = Math.min(1, (at - along[j]!) / ((along[j + 1] ?? 0) - along[j]! || 1));
    return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
  });
}

/** The outline of a clean shape as points, matched up with the sketch so each point has the shortest way to travel. */
function tracing(s: Shape, sketch: readonly [number, number][], drawing: Drawing): [number, number][] {
  const n = sketch.length;
  if (isLine(s)) return evenly(ends(s, drawing.find).map((p) => [p.x, p.y] as const), n);
  const path = s.kind === 'ellipse'
    ? Array.from({ length: n }, (_, i) => [s.x + s.w / 2 + (Math.cos((i / n) * Math.PI * 2) * s.w) / 2, s.y + s.h / 2 + (Math.sin((i / n) * Math.PI * 2) * s.h) / 2] as [number, number])
    : evenly([...corners(s), corners(s)[0]!].map((p) => [p.x, p.y] as const), n + 1).slice(0, n);
  let best = path;
  let least = Infinity;
  for (const way of [path, path.toReversed()])
    for (let shift = 0; shift < n; shift++) {
      let sum = 0;
      for (let i = 0; i < n && sum < least; i++) {
        const [x, y] = way[(i + shift) % n]!;
        sum += (x - sketch[i]![0]) ** 2 + (y - sketch[i]![1]) ** 2;
      }
      if (sum < least) {
        least = sum;
        best = Array.from({ length: n }, (_, i) => way[(i + shift) % n]!);
      }
    }
  return best;
}
