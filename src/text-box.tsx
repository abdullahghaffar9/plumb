import { useEffect, useRef } from 'react';
import type { Editor } from './editor.js';
import { FONT, LINE_HEIGHT, fontSize, textWidth } from './render.js';
import { COLORS, type Shape } from './shapes.js';

const ruler = document.createElement('canvas').getContext('2d')!;

/** A real text field laid exactly over the shape, so typing, selection and phone keyboards all work normally. */
export function TextBox({ editor, shape }: { editor: Editor; shape: Shape }) {
  const field = useRef<HTMLTextAreaElement>(null);
  const loose = shape.kind === 'text';
  const { zoom } = editor.camera;
  const size = fontSize(shape);
  const at = editor.toScreen(shape);

  useEffect(() => {
    // The press that opened this field is still finishing. Focus after it, or the canvas takes focus back.
    const t = setTimeout(() => { field.current?.focus(); field.current?.select(); });
    return () => clearTimeout(t);
  }, []);

  const type = (text: string) => {
    if (!loose) return editor.setText(shape.id, text);
    ruler.font = `650 ${size}px ${FONT}`;
    const lines = text.split('\n');
    editor.setText(shape.id, text, { w: Math.max(20, ...lines.map((l) => ruler.measureText(l).width)), h: lines.length * size * LINE_HEIGHT });
  };

  const width = loose ? Math.max(shape.w + size * 2, 80) : textWidth(shape);
  const centred = !loose && shape.kind !== 'note';
  return (
    <textarea
      ref={field}
      aria-label="Text"
      value={shape.text ?? ''}
      onChange={(e) => type(e.target.value)}
      onBlur={() => editor.stopEditing()}
      onKeyDown={(e) => {
        if (e.key === 'Escape' || (e.key === 'Enter' && (e.ctrlKey || e.metaKey))) e.currentTarget.blur();
        e.stopPropagation();
      }}
      className="text-box"
      style={{
        left: at.x + (centred ? (shape.w * zoom - width * zoom) / 2 : loose ? 0 : 14 * zoom),
        top: at.y + (centred ? 0 : loose ? 0 : 14 * zoom),
        width,
        height: centred ? shape.h : loose ? shape.h : shape.h - 28,
        transform: `scale(${zoom})`,
        fontSize: size,
        fontWeight: loose ? 650 : 550,
        lineHeight: LINE_HEIGHT,
        textAlign: centred ? 'center' : 'left',
        whiteSpace: loose ? 'pre' : 'pre-wrap',
        color: loose ? COLORS[shape.color] : shape.color === 'ink' ? COLORS.paper : COLORS.ink,
        background: 'transparent',
        alignContent: shape.kind === 'triangle' ? 'end' : 'center',
        ...(shape.kind === 'note' && { alignContent: 'start' }),
      }}
    />
  );
}
