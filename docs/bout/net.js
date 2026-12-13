// Link between two screens of one match.
// Uses the same WebSocket relay as Boxsmith / Rubens Tube (6-digit rooms, host + remotes),
// plus a BroadcastChannel so two tabs in one browser can play without the relay.
export const DEFAULT_RELAY = "wss://marktheartist-boxsmith-relay.hf.space/ws";

export function relayUrl() {
  const q = new URLSearchParams(location.search).get("relay");
  if (q) localStorage.setItem("bout.relay", q);
  return localStorage.getItem("bout.relay") || DEFAULT_RELAY;
}

export function newRoomCode() {
  return String(Math.floor(100000 + Math.random() * 900000));
}

export class Link {
  constructor(room, role, onMsg, onStatus) {
    this.room = room; this.role = role; this.onMsg = onMsg; this.onStatus = onStatus || (() => {});
    this.id = Math.random().toString(36).slice(2, 10);
    this.seq = 0; this.last = new Map(); this.closed = false; this.backoff = 1000; this.ws = null;
    try {
      this.bc = new BroadcastChannel("piston-bout-" + room);
      this.bc.onmessage = (e) => this._handle(e.data);
    } catch { this.bc = null; }
    this._connect();
  }

  _connect() {
    if (this.closed) return;
    let ws;
    try { ws = new WebSocket(relayUrl()); } catch { return this._retry(); }
    this.ws = ws;
    this.onStatus("connecting");
    ws.onopen = () => { this.backoff = 1000; ws.send(JSON.stringify({ t: "join", room: this.room, role: this.role })); };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (["joined", "peers", "hostgone", "hostback", "nohost", "error"].includes(m.t)) return this.onStatus(m.t, m);
      this._handle(m);
    };
    ws.onclose = () => { if (this.ws === ws) { this.ws = null; this.onStatus("offline"); this._retry(); } };
    ws.onerror = () => {};
  }

  _retry() {
    if (this.closed) return;
    setTimeout(() => this._connect(), this.backoff);
    this.backoff = Math.min(15000, this.backoff * 2);
  }

  _handle(m) {
    if (!m || typeof m !== "object" || m.from === this.id || m.room !== this.room) return;
    if (m.role === this.role) return; // only listen to the other side
    const prev = this.last.get(m.from) || 0;
    if (m.s <= prev) return; // already seen (arrived on both channels)
    this.last.set(m.from, m.s);
    this.onMsg(m);
  }

  send(obj) {
    obj.from = this.id; obj.s = ++this.seq; obj.room = this.room; obj.role = this.role;
    if (this.bc) this.bc.postMessage(obj);
    if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(obj));
  }

  close() {
    this.closed = true;
    if (this.bc) this.bc.close();
    if (this.ws) { const w = this.ws; this.ws = null; w.close(); }
  }
}
