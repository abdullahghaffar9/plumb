import type { ReactNode } from 'react';
import { useEditor } from './board.js';
import type { Editor, Tool } from './editor.js';
import { COLORS, holdsText, type ColorName } from './shapes.js';

const icon = (d: ReactNode) => <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round">{d}</svg>;

const TOOLS: [Tool, string, string, ReactNode][] = [
  ['select', 'Select', 'V', <path d="M6 3.500 18.500 12l-5.700 1.300L10 19z" fill="currentColor" />],
  ['hand', 'Move the board', 'H', <path d="M12 3v18M3 12h18M12 3 9.500 5.500M12 3l2.500 2.500M12 21l-2.500-2.500M12 21l2.500-2.500M3 12l2.500-2.500M3 12l2.500 2.500M21 12l-2.500-2.500M21 12l-2.500 2.500" />],
  ['pen', 'Pen', 'P', <path d="M4 20l1.200-4.600L16.500 4.100a1.800 1.800 0 0 1 2.600 0l.8.8a1.800 1.800 0 0 1 0 2.600L8.600 18.800zM14.500 6.200l3.300 3.300" />],
  ['rect', 'Box', 'R', <path d="M4 6h16v12H4z" />],
  ['ellipse', 'Circle', 'O', <ellipse cx="12" cy="12" rx="8.500" ry="8.500" />],
  ['diamond', 'Diamond', 'D', <path d="M12 3l9 9-9 9-9-9z" />],
  ['triangle', 'Triangle', 'G', <path d="M12 4l9 16H3z" />],
  ['arrow', 'Arrow', 'A', <path d="M4 20 19 5M10 5h9v9" />],
  ['text', 'Text', 'T', <path d="M5 7V5h14v2M12 5v14M9 19h6" />],
  ['note', 'Sticky note', 'N', <path d="M4 4h16v10l-6 6H4zM14 20v-6h6" />],
  ['erase', 'Eraser', 'E', <path d="M9 20h11M5 14.500 13.500 6a2 2 0 0 1 2.800 0l2.700 2.700a2 2 0 0 1 0 2.800L10.500 20H8l-3-3a1.800 1.800 0 0 1 0-2.500zM9.500 10l5.500 5.500" />],
];

export function Tools({ editor }: { editor: Editor }) {
  useEditor(editor);
  return (
    <div className="tools paper" role="toolbar" aria-label="Tools">
      {TOOLS.map(([tool, name, key, drawing]) => (
        <button key={tool} aria-label={name} aria-pressed={editor.tool === tool} data-tip={`${name} (${key})`} onClick={() => editor.setTool(tool)}>
          {icon(drawing)}
        </button>
      ))}
      <button aria-label="Undo" data-tip="Undo (Ctrl Z)" disabled={!editor.drawing.canUndo} onClick={() => editor.undo()}>{icon(<path d="M8 5 4 9l4 4M4 9h10a5.500 5.500 0 0 1 0 11h-3" />)}</button>
      <button aria-label="Redo" data-tip="Redo (Ctrl Shift Z)" disabled={!editor.drawing.canRedo} onClick={() => editor.redo()}>{icon(<path d="m16 5 4 4-4 4M20 9H10a5.500 5.500 0 0 0 0 11h3" />)}</button>
    </div>
  );
}

const COLOR_NAMES: Record<ColorName, string> = { paper: 'White', sun: 'Yellow', coral: 'Orange', pink: 'Pink', sky: 'Blue', ink: 'Dark green' };

export function Colors({ editor }: { editor: Editor }) {
  const picked = editor.selected();
  const current = picked.length ? picked[0]!.color : editor.color;
  return (
    <div className="colors paper" role="group" aria-label="Colour">
      {(Object.keys(COLORS) as ColorName[]).map((c) => (
        <button key={c} aria-label={COLOR_NAMES[c]} aria-pressed={c === current} style={{ background: COLORS[c] }} onClick={() => editor.setColor(c)} />
      ))}
      <label className="tidy">
        <input type="checkbox" checked={editor.tidy} onChange={(e) => { editor.tidy = e.target.checked; editor.changed(); }} />
        Straighten
      </label>
    </div>
  );
}

/** Actions for what is selected, just above it. */
export function Selection({ editor }: { editor: Editor }) {
  const box = editor.selectionBox();
  if (!box) return null;
  const at = editor.toScreen({ x: box.x + box.w / 2, y: box.y });
  const one = editor.selection.size === 1 ? editor.selected()[0] : undefined;
  const top = at.y - 64 < 70 ? editor.toScreen({ x: 0, y: box.y + box.h }).y + 18 : at.y - 64;
  return (
    <div className="actions paper" style={{ left: Math.min(innerWidth - 190, Math.max(190, at.x)), top: Math.min(innerHeight - 190, Math.max(70, top)) }}>
      {one && holdsText(one) && <button onClick={() => editor.startEditing(one.id)}>{one.text ? 'Edit text' : 'Add text'}</button>}
      <button onClick={() => editor.duplicate()}>Copy</button>
      <button onClick={() => editor.order('front')}>To front</button>
      <button onClick={() => editor.order('back')}>To back</button>
      <button onClick={() => editor.remove()}>Delete</button>
    </div>
  );
}
