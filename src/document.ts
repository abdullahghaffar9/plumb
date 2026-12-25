import * as Y from 'yjs';
import type { Shape } from './shapes.js';

/** Marks changes made by this person, so undo never touches anyone else's work. */
const MINE = Symbol('mine');

/**
 * The shared drawing. Every shape is its own map of properties, so one person can move a shape while another
 * recolours it and both changes survive.
 */
export class Drawing {
  readonly doc = new Y.Doc();
  private readonly map = this.doc.getMap<Y.Map<unknown>>('shapes');
  private readonly cache = new Map<string, Shape>();
  private sorted: Shape[] | undefined;
  private readonly undoer = new Y.UndoManager(this.map, { trackedOrigins: new Set([MINE]), captureTimeout: 0 });
  private watchers = new Set<() => void>();
  private depth = 0;

  constructor() {
    this.map.observeDeep((events) => {
      for (const e of events) {
        if (e.target === this.map) for (const id of e.changes.keys.keys()) this.refresh(id);
        else this.refresh(e.path[0] as string);
      }
      this.sorted = undefined;
      for (const w of this.watchers) w();
    });
  }

  find = (id: string): Shape | undefined => this.cache.get(id);

  /** Bottom to top. */
  all(): readonly Shape[] {
    return (this.sorted ??= [...this.cache.values()].sort((a, b) => a.z - b.z || (a.id < b.id ? -1 : 1)));
  }

  top(): number {
    return (this.all().at(-1)?.z ?? 0) + 1;
  }

  bottom(): number {
    return (this.all()[0]?.z ?? 0) - 1;
  }

  /** Everything inside is one change for other people, and one step to undo. */
  edit(run: () => void): void {
    this.doc.transact(run, MINE);
  }

  /** Several edits that should undo together, such as every frame of one drag. */
  startStep(): void {
    if (this.depth++ === 0) {
      this.undoer.stopCapturing();
      this.undoer.captureTimeout = Number.MAX_SAFE_INTEGER;
    }
  }

  endStep(): void {
    if (this.depth > 0 && --this.depth === 0) {
      this.undoer.captureTimeout = 0;
      this.undoer.stopCapturing();
    }
  }

  add(shape: Shape): void {
    this.edit(() => this.map.set(shape.id, new Y.Map(Object.entries(shape).filter(([, v]) => v !== undefined))));
  }

  change(id: string, props: Partial<Shape>): void {
    const target = this.map.get(id);
    if (!target) return; // Someone else deleted it.
    this.edit(() => {
      for (const [k, v] of Object.entries(props)) {
        if (v === undefined) target.delete(k);
        else if (target.get(k) !== v) target.set(k, v);
      }
    });
  }

  remove(ids: Iterable<string>): void {
    const gone = new Set(ids);
    this.edit(() => {
      for (const s of this.cache.values()) {
        // Lines that held on to a deleted shape stay where they were.
        if (s.from && gone.has(s.from)) this.change(s.id, { from: undefined } as Partial<Shape>);
        if (s.to && gone.has(s.to)) this.change(s.id, { to: undefined } as Partial<Shape>);
      }
      for (const id of gone) this.map.delete(id);
    });
  }

  /** Nothing before this can be undone. */
  forget(): void { this.undoer.clear(); }
  undo(): void { this.undoer.undo(); }
  redo(): void { this.undoer.redo(); }
  get canUndo(): boolean { return this.undoer.canUndo(); }
  get canRedo(): boolean { return this.undoer.canRedo(); }

  /** Makes the board look like an earlier version, as a normal edit: others see it live, and it can be undone. */
  restore(version: Uint8Array): void {
    const old = Drawing.read(version);
    this.edit(() => {
      for (const id of [...this.cache.keys()]) if (!old.has(id)) this.map.delete(id);
      for (const [id, shape] of old) {
        if (!this.map.has(id)) this.add(shape);
        else {
          const now = this.cache.get(id)!;
          const cleared = Object.fromEntries(Object.keys(now).filter((k) => !(k in shape)).map((k) => [k, undefined]));
          this.change(id, { ...cleared, ...shape });
        }
      }
    });
  }

  static read(version: Uint8Array): Map<string, Shape> {
    const doc = new Y.Doc();
    Y.applyUpdate(doc, version);
    const out = new Map<string, Shape>();
    doc.getMap<Y.Map<unknown>>('shapes').forEach((v, id) => {
      const s = toShape(v);
      if (s) out.set(id, s);
    });
    doc.destroy();
    return out;
  }

  watch(run: () => void): () => void {
    this.watchers.add(run);
    return () => this.watchers.delete(run);
  }

  private refresh(id: string): void {
    const value = this.map.get(id);
    const shape = value && toShape(value);
    if (shape) this.cache.set(id, shape);
    else this.cache.delete(id);
  }
}

/** Boards are shared with strangers, so a broken or hostile shape must be ignored, not crash the page. */
function toShape(value: Y.Map<unknown>): Shape | undefined {
  const s = value.toJSON() as Shape;
  const numbers = [s.x, s.y, s.w, s.h, s.z].every(Number.isFinite);
  return typeof s.id === 'string' && typeof s.kind === 'string' && numbers ? s : undefined;
}
