// WebRTC transport to the Go server. One unreliable/unordered DataChannel carries
// all game traffic; signalling is a single HTTP POST (offer in, answer out).
//
// Responsibilities, and nothing else:
//   - open the connection, retry forever while the server is down
//   - parse inbound messages into events
//   - send our outbound messages
//
// It owns NO game state. It is an EventTarget; listen for:
//   "status"  -> detail: one of Status.*
//   "welcome" -> detail: { id, color, slot }
//   "snap"    -> detail: { players: [...] }
//   "skid"    -> detail: { id, color, segs: [...] }
//   "leave"   -> detail: { id }

import { signalUrl, RETRY_MS, Status } from "./protocol.js";

export class Net extends EventTarget {
  constructor() {
    super();
    this.pc = null;
    this.dc = null;
    this._attempting = false;
    this._stopped = false;
    this._retryTimer = null;
    this.connected = false;
    this._firstTry = true; // show "connecting" once; after that, failures show "offline"
  }

  // Begin the connect/retry loop. Idempotent.
  start() {
    this._stopped = false;
    this._connect();
  }

  stop() {
    this._stopped = true;
    clearTimeout(this._retryTimer);
    this._teardown();
  }

  // Send a plain object as JSON if the channel is open. Silently dropped if not
  // connected -- callers don't need to care about connection state.
  send(obj) {
    if (this.dc && this.dc.readyState === "open") {
      try {
        this.dc.send(JSON.stringify(obj));
      } catch {
        /* channel closing */
      }
    }
  }

  _emit(type, detail) {
    this.dispatchEvent(new CustomEvent(type, { detail }));
  }

  _scheduleRetry() {
    if (this._stopped) return;
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => this._connect(), RETRY_MS);
  }

  // Close the channel/peer. Pure cleanup -- it never emits status; the caller
  // decides what to broadcast (CONNECTING / DISCONNECTED) around it.
  _teardown() {
    if (this.dc) {
      try { this.dc.close(); } catch {}
      this.dc = null;
    }
    if (this.pc) {
      try { this.pc.close(); } catch {}
      this.pc = null;
    }
    this.connected = false;
  }

  async _connect() {
    if (this._attempting || this.connected || this._stopped) return;
    this._attempting = true;
    // Only flash "connecting" on the very first attempt. Once we've failed (server
    // down), every retry leaves the "server not running" prompt up instead of
    // flickering back to "connecting" twice a second.
    if (this._firstTry) this._emit("status", Status.CONNECTING);

    let pc;
    try {
      pc = new RTCPeerConnection({
        iceServers: [{ urls: "stun:stun.l.google.com:19302" }],
      });
      this.pc = pc;

      // We create the channel, so we are the offerer. Unreliable + unordered =
      // UDP-style: never block on a lost packet (we re-send fresh state anyway).
      const dc = pc.createDataChannel("game", { ordered: false, maxRetransmits: 0 });
      this.dc = dc;
      dc.onopen = () => {
        this.connected = true;
        this._attempting = false;
        this._firstTry = true; // a future drop should flash "connecting" again
        this._emit("status", Status.CONNECTED);
      };
      dc.onclose = () => this._dropAndRetry();
      dc.onmessage = (e) => this._onMessage(e.data);

      pc.onconnectionstatechange = () => {
        const s = pc.connectionState;
        if (s === "failed" || s === "disconnected" || s === "closed") {
          this._dropAndRetry();
        }
      };

      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await waitForIceGathering(pc);

      // POST our offer; the server answers. A network error here means the
      // server is down -> show disconnected and retry.
      const res = await fetch(signalUrl(), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(pc.localDescription),
      });
      if (!res.ok) throw new Error("signal http " + res.status);
      const answer = await res.json();
      // If we got torn down while awaiting, bail.
      if (this.pc !== pc) return;
      await pc.setRemoteDescription(answer);
      // dc.onopen will flip us to CONNECTED.
    } catch (err) {
      // Server down or handshake failed: show "server not running" and retry.
      this._attempting = false;
      this._firstTry = false;
      this._teardown();
      this._emit("status", Status.DISCONNECTED);
      this._scheduleRetry();
    }
  }

  _dropAndRetry() {
    if (this._stopped) return;
    this._attempting = false;
    this._firstTry = false;
    this._teardown();
    this._emit("status", Status.DISCONNECTED);
    this._scheduleRetry();
  }

  _onMessage(data) {
    let m;
    try { m = JSON.parse(data); } catch { return; }
    switch (m.t) {
      case "welcome":
        this._emit("welcome", { id: m.id, color: m.color, slot: m.slot });
        break;
      case "snap":
        this._emit("snap", { players: m.p || [] });
        break;
      case "skid":
        this._emit("skid", { id: m.id, color: m.color, segs: m.s || [] });
        break;
      case "leave":
        this._emit("leave", { id: m.id });
        break;
    }
  }
}

// Resolve once ICE candidates are fully gathered, so the single offer we POST
// carries everything (non-trickle). Falls back after a short timeout in case the
// "complete" event is missed.
function waitForIceGathering(pc) {
  if (pc.iceGatheringState === "complete") return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      pc.removeEventListener("icegatheringstatechange", check);
      resolve();
    };
    const check = () => {
      if (pc.iceGatheringState === "complete") done();
    };
    pc.addEventListener("icegatheringstatechange", check);
    setTimeout(done, 1500);
  });
}
