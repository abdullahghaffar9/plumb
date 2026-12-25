import type { Drawing } from './document.js';
import type { ColorName, Kind, Shape } from './shapes.js';

/** What the front page shows: a small plan made on the board itself, with room left to try the pen. */
export function fillStarter(drawing: Drawing): void {
  let z = 0;
  const put = (id: string, kind: Kind, x: number, y: number, w: number, h: number, color: ColorName, more: Partial<Shape> = {}) =>
    drawing.add({ id, kind, x, y, w, h, color, z: z++, ...more });
  drawing.doc.transact(() => {
    put('door', 'rect', 0, 0, 190, 104, 'paper', { text: 'Order comes in' });
    put('ask', 'diamond', 290, -34, 200, 172, 'sun', { text: 'In stock?' });
    put('pack', 'rect', 600, 0, 190, 104, 'sky', { text: 'Pack it' });
    put('make', 'rect', 295, 250, 190, 104, 'coral', { text: 'Make one' });
    put('ship', 'ellipse', 612, 238, 166, 128, 'pink', { text: 'Ship by 4 pm' });
    for (const [id, from, to] of [['a1', 'door', 'ask'], ['a2', 'ask', 'pack'], ['a3', 'ask', 'make'], ['a4', 'pack', 'ship'], ['a5', 'make', 'ship']] as const)
      put(id, 'arrow', 0, 0, 1, 1, 'paper', { from, to });
    put('yes', 'text', 527, 14, 40, 24, 'paper', { text: 'Yes' });
    put('no', 'text', 404, 176, 30, 24, 'paper', { text: 'No' });
  });
}
