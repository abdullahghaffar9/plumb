import { useEffect, useRef, useState } from 'react';
import * as Y from 'yjs';
import { Mark } from './board.js';
import type { Presence } from './connection.js';
import { Drawing } from './document.js';
import { Editor, type Peers } from './editor.js';
import type { Point } from './geometry.js';
import { go } from './main.js';
import { CLASSES, THRESHOLD, inspect } from './recognise/index.js';
import { drawMat, drawShapes, strokePath } from './render.js';
import { COLORS, type ColorName, type Shape } from './shapes.js';

const SHAPE: Record<string, string> = { rect: 'Box', ellipse: 'Circle', triangle: 'Triangle', diamond: 'Diamond', star: 'Star', hexagon: 'Hexagon', line: 'Line', other: 'Not a shape' };

const ORDER = CLASSES.map((name, i) => ({ name, i })).sort((a, b) => Number(a.name === 'other') - Number(b.name === 'other'));

/** The explanation, made of working parts of the real thing. */
export function How() {
  useEffect(() => { document.title = 'How Plumb works'; return () => { document.title = 'Plumb: draw rough, get it straight'; }; }, []);
  const home = (e: React.MouseEvent) => { e.preventDefault(); go('/'); };
  return (
    <div className="how">
      <nav>
        <a className="brand" href="/" onClick={home}><Mark /> Plumb</a>
        <button className="strong" onClick={home}>Open the board</button>
      </nav>
      <svg className="bob" viewBox="0 0 200 640" aria-hidden="true"><g><path d="M100-400v750" stroke="#17312b" strokeWidth="5" /><path d="M88 344h24v22H88z" fill="#17312b" /><path d="M34 366h132l-22 104-44 130-44-130z" fill="#ffd23f" /><path d="M100 366h66l-22 104-44 130z" fill="#eab61c" /><path d="M34 366h132l-5 24H39z" fill="#17312b" /></g></svg>
      <h1>How a wobbly box becomes a box</h1>
      <p className="lead">Everything below is the working code from the board, not a video. Draw on it, break it, overload it.</p>

      <section>
        <header>
          <h2>A small network judges each stroke</h2>
          <p>It gets 64 points from your stroke and returns how likely each shape is. It has 42,544 trained numbers, learned from 141,563 sketches, and runs in this page. If nothing passes {THRESHOLD * 100}%, it leaves your drawing alone.</p>
        </header>
        <Network />
      </section>

      <section>
        <header>
          <h2>Two people can work while cut off</h2>
          <p>Each person has a complete copy of the board. Cut the cable, move a shape on one side and recolour the same shape on the other. Join them again and both changes survive.</p>
        </header>
        <Pair />
      </section>

      <section>
        <header>
          <h2>It stays quick when the board fills up</h2>
          <p>Shapes are painted on a canvas and only the visible ones are drawn. A screen that refreshes 60 times a second leaves 16.7 ms for each picture. Add shapes until your computer gives up.</p>
        </header>
        <Crowd />
      </section>

      <section>
        <header><h2>The rest of it</h2></header>
        <dl className="parts">
          <div><dt>One small server per board</dt><dd>Each board gets its own object on Cloudflare’s network, which passes changes between people and sleeps when nobody is there.</dd></div>
          <div><dt>Earlier versions</dt><dd>The server keeps a copy every five minutes while someone draws. Going back is a normal change, so it can be undone too.</dd></div>
          <div><dt>Undo is yours alone</dt><dd>Undo takes back your own last change, never someone else’s, even if they drew after you.</dd></div>
          <div><dt>Works offline</dt><dd>Shared boards are also saved in your browser. Close the laptop on a train, open it later and your changes are sent.</dd></div>
        </dl>
      </section>

      <footer>
        <p>Now go and draw badly</p>
        <button className="strong" onClick={home}>Open the board</button>
        <p>Made by <a href="https://abdullahghaffar.vercel.app">Abdullah Ghaffar</a>. The training script, the tests and everything else are <a href="https://github.com/abdullahghaffar9/plumb">on GitHub</a>.</p>
      </footer>
    </div>
  );
}

/** Sizes a canvas to its box and calls `paint` again whenever that changes. */
function setUp(canvas: HTMLCanvasElement, paint: () => void): () => void {
  const fit = () => {
    canvas.width = Math.round(canvas.clientWidth * devicePixelRatio);
    canvas.height = Math.round(canvas.clientHeight * devicePixelRatio);
    paint();
  };
  const size = new ResizeObserver(fit);
  size.observe(canvas);
  return () => size.disconnect();
}

/** A shaky triangle, so the exhibit says something before anyone touches it. */
const FIRST: Point[] = [[190, 60], [292, 236], [84, 230], [196, 66]].flatMap(([x, y], i, all) => {
  const next = all[i + 1];
  return next ? Array.from({ length: 20 }, (_, k) => ({ x: x! + ((next[0]! - x!) * k) / 19 + Math.sin(k / 2 + i) * 3, y: y! + ((next[1]! - y!) * k) / 19 + Math.cos(k / 3 + i) * 3 })) : [];
});

function Network() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [points, setPoints] = useState<Point[]>(FIRST);
  const [touched, setTouched] = useState(false);
  const drawing = useRef(false);
  const started = performance.now();
  const seen = points.length > 1 ? inspect(points) : undefined;
  const ms = performance.now() - started;
  const answer = seen?.answer ?? new Float32Array(CLASSES.length);
  const best = answer.indexOf(Math.max(...answer));

  const paint = useRef(() => {});
  paint.current = () => {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
    drawMat(ctx, { x: 0, y: 0, zoom: 1 }, el.clientWidth, el.clientHeight);
    if (!seen) return;
    ctx.fillStyle = COLORS.paper;
    ctx.fill(strokePath(points.map((p) => [p.x, p.y] as const)));
    for (const p of seen.sampled) {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 4.2, 0, 7);
      ctx.fillStyle = COLORS.sun;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = COLORS.ink;
      ctx.stroke();
    }
  };
  useEffect(() => setUp(canvas.current!, () => paint.current()), []);
  useEffect(() => paint.current());
  // Centre the first sketch once the size of the pad is known.
  useEffect(() => {
    const el = canvas.current!;
    setPoints(FIRST.map((p) => ({ x: p.x + el.clientWidth / 2 - 190, y: p.y + el.clientHeight / 2 - 165 })));
  }, []);

  const add = (e: React.PointerEvent) => {
    const r = canvas.current!.getBoundingClientRect();
    const events = e.nativeEvent.getCoalescedEvents?.() ?? [];
    const more = (events.length ? events : [e.nativeEvent]).map((c) => ({ x: c.clientX - r.left, y: c.clientY - r.top }));
    setPoints((now) => [...now, ...more.filter((p, i) => { const last = i ? more[i - 1]! : now.at(-1); return !last || Math.hypot(p.x - last.x, p.y - last.y) > 1; })].slice(-1500));
  };

  return (
    <div className="exhibit network">
      <div className="pad">
        <canvas
          ref={canvas}
          aria-label="Draw here to see what the network thinks"
          style={{ cursor: 'crosshair', touchAction: 'none', inlineSize: '100%' }}
          onPointerDown={(e) => { drawing.current = true; e.currentTarget.setPointerCapture(e.pointerId); setTouched(true); setPoints([]); }}
          onPointerMove={(e) => { if (drawing.current) add(e); }}
          onPointerUp={() => { drawing.current = false; }}
          onPointerCancel={() => { drawing.current = false; }}
        />
        {!touched && <p>Draw over this. The yellow dots are all it sees.</p>}
      </div>
      <div className="answer">
        <p className="outcome">{!seen ? 'Keep going' : answer[best]! < THRESHOLD ? 'Not sure enough. Your drawing would stay as it is.' : CLASSES[best] === 'other' ? 'Not a shape. Your drawing would stay as it is.' : `${SHAPE[CLASSES[best]!]}. Decided in ${Math.max(0.1, ms).toFixed(1)} ms.`}</p>
        <ol>
          {ORDER.map(({ name, i }) => (
            <li key={name} className={i === best && seen ? 'best' : ''}><label>{SHAPE[name]}</label><span><i style={{ transform: `scaleX(${answer[i]})` }} /></span><b>{(answer[i]! * 100).toFixed(1)}%</b></li>
          ))}
        </ol>
      </div>
      <div className="layers">
        <p>What each layer computed. One row for each detector, left to right along your stroke. Bright means it found what it looks for.</p>
        {(['First layer', 'Second', 'Third', 'Fourth'] as const).map((name, i) => {
          const layer = seen?.seen[i];
          return <figure key={name}><Heat layer={layer} /><figcaption>{name}, {[24, 32, 48, 48][i]} detectors</figcaption></figure>;
        })}
      </div>
    </div>
  );
}

/** One layer's output: a row for each detector, left to right along the stroke. Brighter means it fired harder. */
function Heat({ layer }: { layer: { rows: number; values: Float32Array } | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const el = canvas.current!;
    if (!layer) return el.getContext('2d')!.clearRect(0, 0, el.width, el.height);
    const { rows, values } = layer;
    const columns = values.length / rows;
    el.width = columns;
    el.height = rows;
    const picture = new ImageData(columns, rows);
    const top = Math.max(...values) || 1;
    values.forEach((v, i) => {
      const t = Math.min(1, (v / top) * 1.5);
      picture.data.set([23 + (255 - 23) * t, 49 + (210 - 49) * t, 43 + (63 - 43) * t, 255], i * 4);
    });
    el.getContext('2d')!.putImageData(picture, 0, 0);
  }, [layer]);
  return <canvas ref={canvas} aria-hidden="true" />;
}

const PEOPLE = [{ name: 'Mira', hue: 48 }, { name: 'Joon', hue: 200 }];
const START: Omit<Shape, 'z'>[] = [
  { id: 'a', kind: 'rect', x: 0, y: 0, w: 170, h: 96, color: 'sun', text: 'Write the draft' },
  { id: 'b', kind: 'ellipse', x: 250, y: 70, w: 170, h: 116, color: 'sky', text: 'Read it aloud' },
  { id: 'c', kind: 'rect', x: 30, y: 180, w: 170, h: 96, color: 'pink', text: 'Send it' },
  { id: 'ab', kind: 'arrow', x: 0, y: 0, w: 1, h: 1, color: 'paper', from: 'a', to: 'b' },
  { id: 'bc', kind: 'arrow', x: 0, y: 0, w: 1, h: 1, color: 'paper', from: 'b', to: 'c' },
];

/** Two complete copies of a board joined by a cable. The merging is the same as between two computers. */
function Pair() {
  const canvases = [useRef<HTMLCanvasElement>(null), useRef<HTMLCanvasElement>(null)] as const;
  const [editors, setEditors] = useState<Editor[]>([]);
  const [joined, setJoined] = useState(true);
  const [waiting, setWaiting] = useState([0, 0]);
  const cable = useRef(true);
  const [, redraw] = useState(0);

  useEffect(() => {
    const drawings = [new Drawing(), new Drawing()] as const;
    const seen = [new Map<number, Presence>(), new Map<number, Presence>()] as const;
    const me: Presence[] = PEOPLE.map((p) => ({ ...p, cursor: null, selection: [], stroke: null }));
    const made = drawings.map((d, i) => {
      const peers: Peers = {
        others: seen[i]!,
        setPresence: (change) => {
          Object.assign(me[i]!, change);
          if (!cable.current) return;
          seen[1 - i]!.set(0, { ...me[i]! });
          made[1 - i]?.draw();
        },
      };
      return new Editor(canvases[i]!.current!, d, () => peers, true);
    });
    drawings.forEach((d, i) => d.doc.on('update', (update: Uint8Array, from: unknown) => {
      if (from === 'cable') return;
      if (cable.current) Y.applyUpdate(drawings[1 - i]!.doc, update, 'cable');
      else setWaiting((w) => w.map((n, k) => (k === i ? n + 1 : n)));
    }));
    drawings[0].edit(() => START.forEach((s, z) => drawings[0].add({ ...s, z })));
    drawings.forEach((d) => d.forget());
    const off = made.map((e) => {
      const place = () => e.zoomToFit(1.2, { left: 40, top: 56, bottom: 76 });
      const size = new ResizeObserver(place);
      size.observe(canvases[made.indexOf(e)]!.current!);
      const stop = e.watch(() => redraw((n) => n + 1));
      return () => { size.disconnect(); stop(); };
    });
    setEditors(made);
    Object.assign(window, { plumbPair: made }); // For the end-to-end tests.
    return () => {
      off.forEach((f) => f());
      made.forEach((e) => e.destroy());
      drawings.forEach((d) => d.doc.destroy());
    };
  }, []);

  const flip = () => {
    cable.current = !joined;
    setJoined(!joined);
    const [a, b] = editors.map((e) => e.drawing.doc) as [Y.Doc, Y.Doc];
    if (joined) editors.forEach((e) => { (e.connection()!.others as Map<number, Presence>).clear(); e.draw(); });
    else {
      // What a reconnect does: each side says what it has, and gets only what it is missing.
      const toB = Y.encodeStateAsUpdate(a, Y.encodeStateVector(b));
      const toA = Y.encodeStateAsUpdate(b, Y.encodeStateVector(a));
      Y.applyUpdate(b, toB, 'cable');
      Y.applyUpdate(a, toA, 'cable');
      setWaiting([0, 0]);
    }
  };
  const board = (i: 0 | 1) => (
    <div>
      <canvas ref={canvases[i]} tabIndex={0} aria-label={`${PEOPLE[i]!.name}’s board`} />
      <p className="paper who">{PEOPLE[i]!.name}</p>
      {editors[i] && <Kit editor={editors[i]} />}
    </div>
  );
  const total = waiting[0]! + waiting[1]!;
  return (
    <div className="exhibit pair">
      {board(0)}
      <div className="cable">
        <svg viewBox="0 0 176 416" preserveAspectRatio="none" aria-hidden="true">
          {joined ? <path d="M0 150C50 270 126 40 176 150" fill="none" stroke="#17312b" strokeWidth="6" /> : <path d="M0 150C30 176 44 214 40 262M176 150C146 172 128 204 134 250" fill="none" stroke="#17312b" strokeWidth="6" strokeLinecap="round" />}
        </svg>
        <button className="paper" onClick={flip}>{joined ? 'Cut the cable' : 'Join them again'}</button>
        <p className="waiting" role="status">{joined ? '' : total === 0 ? 'Now change something on both sides' : `${total} ${total === 1 ? 'change' : 'changes'} waiting`}</p>
      </div>
      {board(1)}
    </div>
  );
}

function Kit({ editor }: { editor: Editor }) {
  return (
    <div className="kit">
      <div className="paper">
        <button aria-pressed={editor.tool === 'select'} onClick={() => editor.setTool('select')}>Move</button>
        <button aria-pressed={editor.tool === 'pen'} onClick={() => editor.setTool('pen')}>Draw</button>
        {(['sun', 'coral', 'pink', 'sky'] as ColorName[]).map((c) => <button key={c} className="chip" aria-label={`Colour ${c}`} style={{ background: COLORS[c] }} onClick={() => editor.setColor(c)} />)}
      </div>
    </div>
  );
}

const KINDS = ['rect', 'ellipse', 'diamond', 'triangle', 'hexagon', 'star'] as const;
const PAPERS = ['paper', 'sun', 'coral', 'pink', 'sky'] as const;

/** Thousands of shapes in constant motion, with the time each picture takes. */
function Crowd() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [count, setCount] = useState(5000);
  const [ms, setMs] = useState(0);
  const [still] = useState(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
  const wanted = useRef(count);
  wanted.current = count;

  useEffect(() => {
    const el = canvas.current!;
    const ctx = el.getContext('2d')!;
    let frame = 0;
    let visible = false;
    let shapes: Shape[] = [];
    let times: number[] = [];
    const none = () => undefined;
    const paint = () => {
      const w = el.clientWidth;
      const h = el.clientHeight;
      if (shapes.length !== wanted.current) {
        const n = wanted.current;
        const across = Math.ceil(Math.sqrt((n * w) / h));
        shapes = Array.from({ length: n }, (_, i) => ({ id: String(i), kind: KINDS[(i * 7) % 6]!, color: PAPERS[(i * 11 + (i >> 3)) % 5]!, x: (i % across) * 60, y: Math.floor(i / across) * 60, w: 42, h: 42, z: i }));
      }
      const across = Math.ceil(Math.sqrt((shapes.length * w) / h));
      const zoom = w / (across * 60 + 20);
      const t = still ? 0 : performance.now() / 700;
      for (const [i, s] of shapes.entries()) { s.x = (i % across) * 60 + 14 + Math.sin(t + (i % across) / 5) * 9; s.y = Math.floor(i / across) * 60 + 14 + Math.cos(t + Math.floor(i / across) / 4) * 9; }
      const started = performance.now();
      ctx.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
      const cam = { x: 0, y: 0, zoom };
      drawMat(ctx, cam, w, h);
      drawShapes(ctx, shapes, cam, w, h, none);
      times.push(performance.now() - started);
      if (times.length === 20 || still) { setMs(times.reduce((a, b) => a + b) / times.length); times = []; }
      if (visible && !still) frame = requestAnimationFrame(paint);
    };
    const eye = new IntersectionObserver(([e]) => { cancelAnimationFrame(frame); visible = e!.isIntersecting; if (visible) frame = requestAnimationFrame(paint); });
    eye.observe(el);
    const off = setUp(el, paint);
    return () => { eye.disconnect(); off(); cancelAnimationFrame(frame); };
  }, [still]);

  return (
    <div className="exhibit crowd">
      <canvas ref={canvas} aria-label="Many moving shapes" />
      <div className="read">
        <p><b>{ms.toFixed(1)} ms</b>for each picture on your computer</p>
        <label>{count.toLocaleString('en')} shapes <input type="range" min={500} max={30000} step={500} value={count} onChange={(e) => setCount(e.target.valueAsNumber)} /></label>
      </div>
    </div>
  );
}
