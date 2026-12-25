import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { IndexeddbPersistence } from 'y-indexeddb';
import * as Y from 'yjs';
import { Connection } from './connection.js';
import { Drawing } from './document.js';
import { Editor, personColor } from './editor.js';
import { bounds, union } from './geometry.js';
import { go } from './main.js';
import { TextBox } from './text-box.js';
import { toPng } from './render.js';
import { fillStarter } from './starter.js';
import { Colors, Selection, Tools } from './tools.js';

const NAMES = ['Heron', 'Otter', 'Lynx', 'Magpie', 'Badger', 'Gecko', 'Ibis', 'Marten', 'Puffin', 'Tapir', 'Wren', 'Yak'];
const HUES = [48, 200, 14, 330, 95, 265, 170];
const me = (() => {
  const saved = sessionStorage.getItem('plumb-me');
  const fresh = { name: localStorage.getItem('plumb-name') ?? NAMES[Math.floor(Math.random() * NAMES.length)]!, hue: HUES[Math.floor(Math.random() * HUES.length)]! };
  const value = saved ? (JSON.parse(saved) as typeof fresh) : fresh;
  sessionStorage.setItem('plumb-me', JSON.stringify(value));
  return value;
})();

const newBoard = () => {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789';
  return Array.from(crypto.getRandomValues(new Uint32Array(12)), (n) => letters[n % letters.length]).join('');
};

/** Work done on the front page moves to the new board, so nothing drawn while trying it out is lost. */
let carried: Uint8Array | undefined;

export function Board({ id }: { id: string | undefined }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [editor, setEditor] = useState<Editor>();
  const [error, setError] = useState('');

  useEffect(() => {
    const drawing = new Drawing();
    if (carried && id) Y.applyUpdate(drawing.doc, carried);
    carried = undefined;
    let connection: Connection | undefined;
    const e = new Editor(canvas.current!, drawing, () => connection);
    let store: IndexeddbPersistence | undefined;
    if (!id) {
      fillStarter(drawing);
      e.tool = 'pen';
      // The headline sits beside the drawing on a wide screen and above it on a narrow one.
      e.zoomToFit(1.15, innerWidth > 960 ? { left: 480, top: 90 } : { left: 24, top: 330 });
    } else {
      connection = new Connection(id, drawing.doc, () => e.changed());
      connection.setPresence(me);
      e.zoomToFit();
      // Fit once more when the saved drawing arrives, but not after the person has started moving around.
      const stop = drawing.watch(() => { stop(); setTimeout(() => e.zoomToFit(), 60); });
      try {
        store = new IndexeddbPersistence(`plumb-${id}`, drawing.doc);
      } catch {
        setError('This browser is not saving a copy on this device. Changes made offline will be lost if you close the page.');
      }
    }
    setEditor(e);
    Object.assign(window, { plumb: { editor: e, drawing } }); // For the end-to-end tests, and for curious people with the console open.
    return () => {
      e.destroy();
      connection?.close();
      void store?.destroy();
      drawing.doc.destroy();
      setEditor(undefined);
    };
  }, [id]);

  return (
    <main>
      <canvas ref={canvas} tabIndex={0} aria-label="Drawing board" />
      {editor && <Panels editor={editor} id={id} />}
      {error && <p className="paper notice" role="alert">{error} <button onClick={() => setError('')}>Close</button></p>}
    </main>
  );
}

/** Redraws the panels whenever the editor says something they show has changed. */
export function useEditor(editor: Editor): void {
  const version = useRef(0);
  useSyncExternalStore(
    (run) => editor.watch(() => { version.current++; run(); }),
    () => version.current,
  );
}

function Panels({ editor, id }: { editor: Editor; id: string | undefined }) {
  useEditor(editor);
  const [history, setHistory] = useState(false);
  const connection = editor.connection();
  const editing = editor.editing && editor.drawing.find(editor.editing);

  const start = () => {
    carried = Y.encodeStateAsUpdate(editor.drawing.doc);
    go(`/b/${newBoard()}`);
  };

  return (
    <>
      <header className="top">
        <a className="brand paper" href="/" onClick={(e) => { e.preventDefault(); go('/'); }}>Plumb</a>
        {id && connection && <Link status={connection.status} />}
        <div className="right">
          {id && connection && <People connection={connection} />}
          {id && <SavePicture editor={editor} />}
          {id && <button className="paper" aria-expanded={history} onClick={() => setHistory(!history)}>History</button>}
          {id ? <Share /> : <button className="paper strong" onClick={start}>Start a shared board</button>}
        </div>
      </header>

      {!id && (
        <section className="intro">
          <h1>Draw rough. Get it straight.</h1>
          <p>Try the pen now: a wobbly box becomes a box, and a line between two shapes becomes an arrow that follows them. Then share the board and draw together.</p>
          <a href="https://github.com/abdullahghaffar9/plumb">See the code</a>
        </section>
      )}

      {history && id && <History id={id} editor={editor} close={() => setHistory(false)} />}
      {editing && <TextBox key={editing.id} editor={editor} shape={editing} />}
      {!editing && editor.tool === 'select' && editor.selection.size > 0 && <Selection editor={editor} />}

      <footer className="bottom">
        {editor.justTidied && (
          <button className="paper put-back" onClick={() => editor.undo()}>Keep my sketch instead</button>
        )}
        <div className="bar">
          <Tools editor={editor} />
          <Colors editor={editor} />
        </div>
      </footer>
      <div className="zoom paper">
        <button aria-label="Zoom out" onClick={() => editor.zoomBy(0.8)}>−</button>
        <button aria-label="Show everything" onClick={() => editor.zoomToFit()}>{Math.round(editor.camera.zoom * 100)}%</button>
        <button aria-label="Zoom in" onClick={() => editor.zoomBy(1.25)}>+</button>
      </div>
    </>
  );
}

function Link({ status }: { status: Connection['status'] }) {
  if (status === 'online') return null;
  const text = {
    connecting: 'Opening the board',
    offline: 'You are offline. Keep drawing: your changes will be added when you are back.',
    full: 'This board already has 20 people. You are seeing the copy saved on this device.',
  }[status];
  return <p className="paper status" role="status">{text}</p>;
}

function People({ connection }: { connection: Connection }) {
  const [name, setName] = useState(me.name);
  const others = [...connection.others.entries()];
  return (
    <div className="people paper">
      {others.slice(0, 5).map(([key, p]) => (
        <span key={key} className="person" style={{ background: personColor(p.hue) }} title={p.name}>{p.name.slice(0, 1).toUpperCase()}</span>
      ))}
      {others.length > 5 && <span>+{others.length - 5}</span>}
      <label style={{ background: personColor(me.hue) }}>
        <span className="hidden">Your name</span>
        <input
          value={name}
          maxLength={24}
          size={Math.max(3, name.length)}
          onChange={(e) => {
            setName(e.target.value);
            me.name = e.target.value.trim() || 'Guest';
            localStorage.setItem('plumb-name', me.name);
            sessionStorage.setItem('plumb-me', JSON.stringify(me));
            connection.setPresence(me);
          }}
        />
      </label>
    </div>
  );
}

function Share() {
  const [copied, setCopied] = useState(false);
  return (
    <button
      className="paper strong"
      onClick={() => void navigator.clipboard.writeText(location.href).then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 1800);
      })}
    >
      {copied ? 'Link copied' : 'Copy link'}
    </button>
  );
}

function SavePicture({ editor }: { editor: Editor }) {
  const save = async () => {
    const chosen = editor.selected();
    const shapes = chosen.length ? chosen : editor.drawing.all();
    const box = union(shapes.map((s) => bounds(s, editor.drawing.find)));
    if (!box) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(await toPng(shapes, box, editor.drawing.find));
    a.download = 'plumb.png';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return <button className="paper" disabled={editor.drawing.all().length === 0} onClick={() => void save()}>Save picture</button>;
}

function History({ id, editor, close }: { id: string; editor: Editor; close: () => void }) {
  const [versions, setVersions] = useState<{ id: number; at: number }[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    fetch(`/api/board/${id}/versions`).then((r) => (r.ok ? r.json() : Promise.reject(r))).then(setVersions, () => setFailed(true));
  }, [id]);
  const restore = async (version: number) => {
    const r = await fetch(`/api/board/${id}/versions/${version}`).catch(() => undefined);
    if (!r?.ok) return setFailed(true);
    editor.drawing.restore(new Uint8Array(await r.arrayBuffer()));
    editor.zoomToFit();
    close();
  };
  const time = new Intl.DateTimeFormat(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return (
    <aside className="paper history">
      <h2>Go back to an earlier version</h2>
      <p>Saved every five minutes while someone is drawing. Going back can be undone.</p>
      {failed && <p role="alert">The history could not be loaded. Check your connection and open it again.</p>}
      {!versions && !failed && <p>Loading</p>}
      {versions?.length === 0 && <p>Nothing saved yet. The first version appears once you draw.</p>}
      <ul>
        {versions?.map((v) => (
          <li key={v.id}>
            <Thumbnail url={`/api/board/${id}/versions/${v.id}`} />
            <button onClick={() => void restore(v.id)}>{time.format(v.at)}</button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

function Thumbnail({ url }: { url: string }) {
  const [src, setSrc] = useState<string>();
  useEffect(() => {
    let made: string | undefined;
    let gone = false;
    void fetch(url).then((r) => r.arrayBuffer()).then(async (b) => {
      const shapes = Drawing.read(new Uint8Array(b));
      const list = [...shapes.values()].sort((a, z) => a.z - z.z);
      const find = (key: string) => shapes.get(key);
      const box = union(list.map((s) => bounds(s, find)));
      if (!box) return;
      made = URL.createObjectURL(await toPng(list, box, find));
      if (gone) URL.revokeObjectURL(made);
      else setSrc(made);
    }).catch(() => {});
    return () => {
      gone = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [url]);
  return src ? <img src={src} alt="" /> : <span className="blank" />;
}
