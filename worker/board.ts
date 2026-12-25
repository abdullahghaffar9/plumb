import { DurableObject } from 'cloudflare:workers';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as sync from 'y-protocols/sync';
import * as Y from 'yjs';
import { MESSAGE } from '../src/messages.js';
import type { Env } from './index.js';

const MAX_PEOPLE = 20;
const MAX_MESSAGE = 512_000;
/** SQLite rows on Cloudflare hold at most 2 MB. */
const CHUNK = 1_000_000;
const MAX_BOARD = 20_000_000;
/** Edits are merged and written about once a second instead of one row per pointer move. */
const SAVE_AFTER_MS = 1_000;
const COMPACT_AFTER_ROWS = 200;
const VERSION_EVERY_MS = 5 * 60_000;
const KEEP_VERSIONS = 40;

interface Seat {
  /** Presence ids this socket has announced, so they can be removed when it goes. */
  client?: number;
  tokens: number;
  at: number;
}

/** One board. Holds the shared document, relays edits and pointers, and keeps the history. */
export class Board extends DurableObject<Env> {
  private readonly doc = new Y.Doc({ gc: true });
  private unsaved: Uint8Array[] = [];
  private saving: ReturnType<typeof setTimeout> | undefined;
  private rows = 0;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    const { sql } = ctx.storage;
    sql.exec('CREATE TABLE IF NOT EXISTS edits (id INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS base (part INTEGER PRIMARY KEY, data BLOB NOT NULL)');
    sql.exec('CREATE TABLE IF NOT EXISTS versions (id INTEGER NOT NULL, part INTEGER NOT NULL, at INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (id, part))');
    const base = join(sql.exec<{ data: ArrayBuffer }>('SELECT data FROM base ORDER BY part').toArray());
    if (base.length) Y.applyUpdate(this.doc, base);
    for (const { data } of sql.exec<{ data: ArrayBuffer }>('SELECT data FROM edits ORDER BY id')) {
      Y.applyUpdate(this.doc, new Uint8Array(data));
      this.rows++;
    }
    this.doc.on('update', (update: Uint8Array, from: unknown) => {
      this.unsaved.push(update);
      this.saving ??= setTimeout(() => this.save(), SAVE_AFTER_MS);
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MESSAGE.sync);
      sync.writeUpdate(e, update);
      this.broadcast(encoding.toUint8Array(e), from as WebSocket);
    });
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.headers.get('Upgrade') !== 'websocket') return this.history(new URL(request.url).pathname);
    const [client, server] = Object.values(new WebSocketPair()) as [WebSocket, WebSocket];
    if (this.ctx.getWebSockets().length >= MAX_PEOPLE) {
      server.accept();
      server.close(4003, 'full');
      return new Response(null, { status: 101, webSocket: client });
    }
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ tokens: 300, at: Date.now() } satisfies Seat);
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, MESSAGE.sync);
    sync.writeSyncStep1(e, this.doc);
    server.send(encoding.toUint8Array(e));
    // Ask everyone else to announce themselves to the newcomer.
    const ask = encoding.createEncoder();
    encoding.writeVarUint(ask, MESSAGE.whoIsHere);
    this.broadcast(encoding.toUint8Array(ask), server);
    return new Response(null, { status: 101, webSocket: client });
  }

  override webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    const seat = ws.deserializeAttachment() as Seat;
    if (typeof message === 'string' || message.byteLength > MAX_MESSAGE) return ws.close(1009, 'bad message');
    const now = Date.now();
    seat.tokens = Math.min(300, seat.tokens + ((now - seat.at) / 1000) * 60) - 1;
    seat.at = now;
    if (seat.tokens < 0) return ws.close(4008, 'too many messages');
    try {
      const bytes = new Uint8Array(message);
      const d = decoding.createDecoder(bytes);
      const kind = decoding.readVarUint(d);
      if (kind === MESSAGE.sync) {
        if (this.ctx.storage.sql.databaseSize > MAX_BOARD) return ws.close(4009, 'board is full');
        const e = encoding.createEncoder();
        encoding.writeVarUint(e, MESSAGE.sync);
        sync.readSyncMessage(d, e, this.doc, ws, (error) => { throw error; });
        if (encoding.length(e) > 1) ws.send(encoding.toUint8Array(e));
      } else if (kind === MESSAGE.presence) {
        seat.client = decoding.readVarUint(d);
        this.broadcast(bytes, ws);
      }
      ws.serializeAttachment(seat);
    } catch (e) {
      console.warn('Closed a socket after a message that could not be read', e);
      ws.close(1007, 'unreadable');
    }
  }

  override webSocketClose(ws: WebSocket): void {
    this.gone(ws);
  }

  override webSocketError(ws: WebSocket): void {
    this.gone(ws);
  }

  private gone(ws: WebSocket): void {
    const { client } = ws.deserializeAttachment() as Seat;
    if (client !== undefined) {
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, MESSAGE.left);
      encoding.writeVarUint(e, client);
      this.broadcast(encoding.toUint8Array(e), ws);
    }
    this.save();
  }

  private broadcast(message: Uint8Array, except?: WebSocket): void {
    for (const ws of this.ctx.getWebSockets()) if (ws !== except && ws.readyState === WebSocket.OPEN) ws.send(message);
  }

  private save(): void {
    if (this.saving) clearTimeout(this.saving);
    this.saving = undefined;
    if (!this.unsaved.length) return;
    const merged = Y.mergeUpdates(this.unsaved);
    const { sql } = this.ctx.storage;
    this.ctx.storage.transactionSync(() => {
      if (merged.length > CHUNK || ++this.rows > COMPACT_AFTER_ROWS) {
        const whole = Y.encodeStateAsUpdate(this.doc);
        sql.exec('DELETE FROM base');
        split(whole).forEach((part, i) => sql.exec('INSERT INTO base (part, data) VALUES (?, ?)', i, part));
        sql.exec('DELETE FROM edits');
        this.rows = 0;
      } else sql.exec('INSERT INTO edits (data) VALUES (?)', merged);

      const last = sql.exec<{ at: number | null }>('SELECT MAX(at) AS at FROM versions').one().at ?? 0;
      if (Date.now() - last > VERSION_EVERY_MS) {
        const id = Date.now();
        split(Y.encodeStateAsUpdate(this.doc)).forEach((part, i) => sql.exec('INSERT INTO versions (id, part, at, data) VALUES (?, ?, ?, ?)', id, i, id, part));
        sql.exec('DELETE FROM versions WHERE id NOT IN (SELECT DISTINCT id FROM versions ORDER BY id DESC LIMIT ?)', KEEP_VERSIONS);
      }
    });
    this.unsaved = [];
  }

  private history(path: string): Response {
    const { sql } = this.ctx.storage;
    const id = /\/versions\/(\d+)$/.exec(path)?.[1];
    if (!id) return Response.json(sql.exec('SELECT id, MAX(at) AS at FROM versions GROUP BY id ORDER BY id DESC').toArray());
    const data = join(sql.exec<{ data: ArrayBuffer }>('SELECT data FROM versions WHERE id = ? ORDER BY part', Number(id)).toArray());
    if (!data.length) return new Response('Not found', { status: 404 });
    return new Response(data as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/octet-stream' } });
  }
}

const split = (data: Uint8Array): Uint8Array[] =>
  Array.from({ length: Math.ceil(data.length / CHUNK) }, (_, i) => data.slice(i * CHUNK, (i + 1) * CHUNK));

function join(rows: { data: ArrayBuffer }[]): Uint8Array {
  const out = new Uint8Array(rows.reduce((n, r) => n + r.data.byteLength, 0));
  let at = 0;
  for (const { data } of rows) {
    out.set(new Uint8Array(data), at);
    at += data.byteLength;
  }
  return out;
}
