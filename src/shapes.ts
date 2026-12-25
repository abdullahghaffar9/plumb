export type Kind = 'rect' | 'ellipse' | 'triangle' | 'diamond' | 'hexagon' | 'star' | 'line' | 'arrow' | 'pen' | 'note' | 'text';

export interface Shape {
  id: string;
  kind: Kind;
  /** Top left corner. For lines and arrows: where they start. */
  x: number;
  y: number;
  /** Size. For lines and arrows: distance to the end point, which can be negative. */
  w: number;
  h: number;
  color: ColorName;
  /** Stacking order. */
  z: number;
  text?: string;
  /** Pen strokes: x, y pairs from 0 to 1 inside the box, so resizing never touches them. */
  points?: number[];
  /** Arrows and lines can hold on to a shape at either end, and follow it. */
  from?: string;
  to?: string;
}

export const COLORS = {
  paper: '#fbfaf5',
  sun: '#ffd23f',
  coral: '#ff8162',
  pink: '#f9aecb',
  sky: '#92d4f2',
  ink: '#17312b',
} as const;
export type ColorName = keyof typeof COLORS;

export const isLine = (s: Pick<Shape, 'kind'>): boolean => s.kind === 'line' || s.kind === 'arrow';
export const isClosed = (s: Pick<Shape, 'kind'>): boolean => !isLine(s) && s.kind !== 'pen' && s.kind !== 'text';
export const holdsText = (s: Pick<Shape, 'kind'>): boolean => !isLine(s) && s.kind !== 'pen';
