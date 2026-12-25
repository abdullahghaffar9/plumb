import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import type * as Y from 'yjs';
import * as Yjs from 'yjs';
import { MESSAGE } from './messages.js';

export interface Presence {
  name: string;
  hue: number;
  /** Board coordinates, or null when the pointer has left. */
  cursor: [number, number] | null;
  selection: string[];
  /** The stroke being drawn right now, so others watch it appear. */
  stroke: number[] | null;
}

export type Status = 'connecting' | 'online' | 'offline' | 'full';

const EDITS_EVERY_MS = 40;
const PRESENCE_EVERY_MS = 50;

/** Keeps one browser in step with the board's server. Edits made offline are sent on reconnect. */
export class Connection {
  readonly others = new Map<number, Presence & { seen: number }>();
  status: Status = 'connecting';
  private ws: WebSocket | undefined;
  private attempts = 0;
  private closed = false;
  private pending: Uint8Array[] = [];
  private sendTimer: ReturnType<typeof setTimeout> | undefined;
  private presenceTimer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private me: Presence | undefined;

  constructor(private readonly board: string, private readonly doc: Y.Doc, private readonly changed: () => void) {
    doc.on('update', this.onUpdate);
    addEventListener('online', this.retryNow);
    addEventListener('offline', this.drop);
    this.open();
  }

  setPresence(change: Partial<Presence>): void {
    this.me = { name: 'Guest', hue: 0, cursor: null, selection: [], stroke: null, ...this.me, ...change };
    this.presenceTimer ??= setTimeout(() => {
      this.presenceTimer = undefined;
      this.sendPresence();
    }, PRESENCE_EVERY_MS);
  }

  close(): void {
    this.closed = true;
    this.flush();
    this.doc.off('update', this.onUpdate);
    removeEventListener('online', this.retryNow);
    removeEventListener('offline', this.drop);
    clearTimeout(this.retryTimer);
    clearTimeout(this.presenceTimer);
    this.ws?.close(1000);
  }

  private onUpdate = (update: Uint8Array, from: unknown): void => {
    if (from === this) return;
    this.pending.push(update);
    this.sendTimer ??= setTimeout(() => this.flush(), EDITS_EVERY_MS);
  };

  private flush(): void {
    clearTimeout(this.sendTimer);
    this.sendTimer = undefined;
    // Nothing is lost when offline: reconnecting compares both sides and sends what is missing.
    if (this.pending.length && this.ws?.readyState === WebSocket.OPEN) {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MESSAGE.sync);
      sync.writeUpdate(e, Yjs.mergeUpdates(this.pending));
      this.ws.send(encoding.toUint8Array(e) as Uint8Array<ArrayBuffer>);
    }
    this.pending = [];
  }

  private sendPresence(): void {
    if (!this.me || this.ws?.readyState !== WebSocket.OPEN) return;
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MESSAGE.presence);
    encoding.writeVarUint(e, this.doc.clientID);
    encoding.writeVarString(e, JSON.stringify(this.me));
    this.ws.send(encoding.toUint8Array(e) as Uint8Array<ArrayBuffer>);
  }

  private open(): void {
    if (this.closed) return;
    const url = new URL(`/api/board/${this.board}`, location.href);
    url.protocol = url.protocol.replace('http', 'ws');
    const ws = (this.ws = new WebSocket(url));
    ws.binaryType = 'arraybuffer';
    let heard = Date.now();
    const beat = setInterval(() => {
      if (Date.now() - heard > 40_000) this.drop();
      else if (ws.readyState === WebSocket.OPEN) ws.send('ping');
    }, 15_000);

    ws.onopen = () => {
      this.attempts = 0;
      this.set('online');
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MESSAGE.sync);
      sync.writeSyncStep1(e, this.doc);
      ws.send(encoding.toUint8Array(e) as Uint8Array<ArrayBuffer>);
      this.sendPresence();
    };
    ws.onmessage = ({ data }: MessageEvent<ArrayBuffer | string>) => {
      if (ws !== this.ws) return; // Already given up on. The new connection fetches whatever this one was bringing.
      heard = Date.now();
      if (typeof data !== 'string') this.receive(new Uint8Array(data));
    };
    ws.onclose = ({ code }) => {
      clearInterval(beat);
      if (ws !== this.ws || this.closed) return;
      if (code !== 4003) return this.lost();
      this.others.clear();
      this.set('full');
    };
  }

  private lost(): void {
    this.others.clear();
    this.set('offline');
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this.open(), Math.min(10_000, 400 * 2 ** this.attempts++) + Math.random() * 400);
  }

  private retryNow = (): void => {
    if (this.ws?.readyState === WebSocket.OPEN) return;
    clearTimeout(this.retryTimer);
    this.open();
  };

  /** Gives up on a dead connection now. Without a network, the browser can take a minute to report that it closed. */
  private drop = (): void => {
    const ws = this.ws;
    this.ws = undefined;
    ws?.close();
    if (ws && !this.closed) this.lost();
  };

  private receive(bytes: Uint8Array): void {
    const d = decoding.createDecoder(bytes);
    switch (decoding.readVarUint(d)) {
      case MESSAGE.sync: {
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, MESSAGE.sync);
        sync.readSyncMessage(d, e, this.doc, this);
        if (encoding.length(e) > 1) this.ws?.send(encoding.toUint8Array(e) as Uint8Array<ArrayBuffer>);
        return;
      }
      case MESSAGE.presence: {
        const id = decoding.readVarUint(d);
        const p = readPresence(decoding.readVarString(d));
        if (p) this.others.set(id, { ...p, seen: Date.now() });
        return this.changed();
      }
      case MESSAGE.left:
        this.others.delete(decoding.readVarUint(d));
        return this.changed();
      case MESSAGE.whoIsHere:
        return this.sendPresence();
    }
  }

  private set(status: Status): void {
    this.status = status;
    this.changed();
  }
}

function readPresence(text: string): Presence | undefined {
  try {
    const p = JSON.parse(text) as Presence;
    return {
      name: String(p.name).slice(0, 30),
      hue: Number(p.hue) || 0,
      cursor: Array.isArray(p.cursor) && p.cursor.every(Number.isFinite) ? [p.cursor[0], p.cursor[1]] : null,
      selection: Array.isArray(p.selection) ? p.selection.map(String).slice(0, 200) : [],
      stroke: Array.isArray(p.stroke) && p.stroke.every(Number.isFinite) ? p.stroke : null,
    };
  } catch {
    return undefined;
  }
}
