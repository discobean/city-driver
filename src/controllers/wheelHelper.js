// Client for the optional local node-hid wheel helper (../../wheel-helper/). When that process is
// running it owns the G29 over IOKit and can send commands browser WebHID can't reach on macOS. The
// WheelController prefers this transport when it's available and falls back to WebHID otherwise.
//
// Opt-in: connecting is gated behind a saved flag so keyboard/pad users never see failed-WebSocket noise
// in the console. The /controller page flips it with the "Use local wheel helper" button; once enabled
// it auto-connects on every load and quietly retries until the helper appears.

const HELPER_URL = "ws://127.0.0.1:8129";
const KEY = "cd_wheel_helper"; // "on" once the user opts in
const RETRY_MS = 4000;

export class WheelHelperClient {
  constructor() {
    this.ws = null;
    this.connected = false;  // socket open
    this.wheelReady = false; // helper reports a wheel is open
    this.deviceName = null;
    this.onChange = null;    // owner hook: fired on any state change
    this._rangeDeg = null;   // last requested range, re-sent the moment the socket opens
    this._timer = null;
    this._enabled = false;
    let on = false;
    try { on = localStorage.getItem(KEY) === "on"; } catch {}
    if (on) this.enable();
  }

  isEnabled() { return this._enabled; }
  isAvailable() { return this.connected && this.wheelReady; }

  enable() {
    this._enabled = true;
    try { localStorage.setItem(KEY, "on"); } catch {}
    this._connect();
    this.onChange?.();
  }

  disable() {
    this._enabled = false;
    try { localStorage.removeItem(KEY); } catch {}
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    if (this.ws) { try { this.ws.close(); } catch {} this.ws = null; }
    this.connected = this.wheelReady = false;
    this.onChange?.();
  }

  // Cache the desired range and push it if we're connected -- so setting the slider before the helper is
  // up still takes effect the instant it connects.
  setRange(deg) { this._rangeDeg = deg; this._send({ type: "range", deg }); }
  setNativeMode() { this._send({ type: "native" }); }

  _connect() {
    if (!this._enabled || this.ws || typeof WebSocket === "undefined") return;
    let ws;
    try { ws = new WebSocket(HELPER_URL); } catch { this._schedule(); return; }
    this.ws = ws;
    ws.onopen = () => {
      this.connected = true;
      if (this._rangeDeg != null) this._send({ type: "range", deg: this._rangeDeg });
      this.onChange?.();
    };
    ws.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === "status") {
        this.wheelReady = !!m.connected;
        this.deviceName = m.device || null;
        this.onChange?.();
      }
    };
    ws.onclose = () => {
      this.ws = null; this.connected = this.wheelReady = false;
      this.onChange?.();
      this._schedule();
    };
    ws.onerror = () => { try { ws.close(); } catch {} };
  }

  _schedule() {
    if (this._enabled && !this._timer) {
      this._timer = setTimeout(() => { this._timer = null; this._connect(); }, RETRY_MS);
    }
  }

  _send(obj) { if (this.connected) { try { this.ws.send(JSON.stringify(obj)); } catch {} } }
}
