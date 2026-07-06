// WebHID output side for the Logitech G29 -- lets us COMMAND the wheel's physical lock-to-lock rotation.
// The Gamepad API (../gamepad.js) is read-only and cannot do this; only raw HID output reports can. This
// is Chromium-only (navigator.hid) and everything degrades to a silent no-op elsewhere, so the rest of
// the controller stack never has to branch on support -- reading inputs still goes through the Gamepad
// API, WebHID is output-only.
//
// The wheel takes 7-byte output reports on report id 0. The one command we send here is the
// G25/G27/G29 "set range" extended command, verified byte-for-byte against the Linux new-lg4ff driver
// (lg4ff_set_range_g25):
//
//     F8 81 <range_lo> <range_hi> 00 00 00      range in degrees, little-endian, 40..900
//
// Permission is per-origin and requires a user gesture ONCE (see connect()); after that tryReconnect()
// re-opens the same wheel silently on later loads.

const LOGITECH_VID = 0x046d;
const HID_RANGE_MIN = 40, HID_RANGE_MAX = 900; // the wheel's own hardware limits (lg4ff clamps here too)

export function hidSupported() {
  return typeof navigator !== "undefined" && !!navigator.hid;
}

export class G29Hid {
  constructor() {
    this.device = null;
    this.out = null;        // detected OUTPUT report {reportId, length} -- macOS demands exact length
    this.lastError = null;  // last write failure message (surfaced on the /controller page, no DevTools)
    this.onReopen = null;   // owner hook: called (with true) after a granted wheel is (re)adopted
    if (hidSupported()) {
      // If the wheel unplugs, drop our handle so isConnected() reflects reality.
      navigator.hid.addEventListener("disconnect", (e) => {
        if (e.device === this.device) { this.device = null; this.onReopen?.(false); }
      });
      // Re-adopt a granted Logitech wheel WITHOUT a prompt. Covers hot-replug AND the native-mode switch
      // below, which makes the wheel physically detach and re-enumerate as a new HID device.
      navigator.hid.addEventListener("connect", (e) => {
        if (!this.device && e.device.vendorId === LOGITECH_VID) {
          this._open(e.device).then((ok) => { if (ok) this.onReopen?.(true); });
        }
      });
    }
  }

  isConnected() { return !!this.device && this.device.opened; }
  get deviceName() { return this.device?.productName || null; }

  // Re-open a wheel the user already granted, WITHOUT a permission prompt (no user gesture needed). Call
  // on load. Permission is scoped to this origin and this origin only ever requests a wheel, so any
  // granted Logitech device here IS the wheel -- match on vendor alone rather than a guessed PID table.
  async tryReconnect() {
    if (!hidSupported() || this.device) return false;
    const granted = await navigator.hid.getDevices();
    const dev = granted.find((d) => d.vendorId === LOGITECH_VID);
    return dev ? this._open(dev) : false;
  }

  // Prompt the user to pick their wheel. MUST be called from a user gesture (a click). Returns true on
  // success, false if the picker was dismissed. Persists permission so tryReconnect() works next load.
  async connect() {
    if (!hidSupported()) throw new Error("WebHID unavailable — use Chrome or Edge over https/localhost.");
    const [dev] = await navigator.hid.requestDevice({ filters: [{ vendorId: LOGITECH_VID }] });
    return dev ? this._open(dev) : false;
  }

  async _open(dev) {
    if (!dev.opened) await dev.open();
    this.device = dev;
    this.out = detectOutputReport(dev); // the report id + exact byte length we must pad every write to
    this.lastError = null;
    // Full report inventory -- the authoritative G29 command report is UNNUMBERED (id 0), 7 bytes
    // (nondebug/g29-wheel-demo). If macOS only exposes a numbered id like 17, the real command report is
    // claimed by the OS and WebHID can't reach it -> that's the case for the node-hid helper instead.
    const dump = (kind, list) => (list || []).map((r) =>
      `id${r.reportId}/${Math.ceil((r.items || []).reduce((n, it) => n + (it.reportSize || 0) * (it.reportCount || 0), 0) / 8)}B`).join(",") || "—";
    const out = dev.collections.map((c) => dump("out", c.outputReports)).join(" | ");
    const feat = dev.collections.map((c) => dump("feat", c.featureReports)).join(" | ");
    this.reportsDump = `outputs=[${out}] features=[${feat}]`;
    console.info(`[g29-hid] opened ${dev.productName} pid=0x${dev.productId.toString(16)} ` +
      `-> sending on id${this.out.reportId}/${this.out.length}B | ${this.reportsDump}`);
    return true;
  }

  // Send a Logitech command (the meaningful bytes) as an OUTPUT report. macOS rejects any write whose
  // length != the report's declared length, so we ALWAYS build a full-length buffer and copy the command
  // into it -- the trailing zero pad is exactly what lg4ff's fixed 7-byte-into-a-larger-report does.
  async _write(cmd) {
    const { reportId, length } = this.out || { reportId: 0, length: cmd.length };
    const buf = new Uint8Array(Math.max(length, cmd.length));
    buf.set(cmd);
    await this.device.sendReport(reportId, buf);
    return buf;
  }

  // Command the wheel's physical lock-to-lock rotation, in degrees (clamped to the hardware's 40..900).
  // Silent no-op if no wheel is open over HID. Returns the degrees actually sent, or null on failure.
  async setRange(deg) {
    if (!this.isConnected()) return null;
    const range = Math.max(HID_RANGE_MIN, Math.min(HID_RANGE_MAX, Math.round(deg)));
    try {
      const buf = await this._write([0xf8, 0x81, range & 0xff, (range >> 8) & 0xff]);
      this.lastError = null;
      console.info(`[g29-hid] setRange ${range}° sent (id${this.out.reportId}/${buf.length}B):`,
        [...buf].map((b) => b.toString(16).padStart(2, "0")).join(" "));
      return range;
    } catch (e) {
      this.lastError = e.message || String(e);
      console.warn(`[g29-hid] setRange ${range}° FAILED —`, e);
      return null;
    }
  }

  // Switch a G29 stuck in compatibility mode into native mode, where the range command is honoured.
  // Bytes verified against new-lg4ff (lg4ff_mode_switch_ext09_g29); the second makes the wheel DETACH and
  // re-enumerate, after which the "connect" listener re-adopts it (see constructor).
  async setNativeMode() {
    if (!this.isConnected()) return false;
    try {
      await this._write([0xf8, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00]);
      await this._write([0xf8, 0x09, 0x05, 0x01, 0x01, 0x00, 0x00]);
      this.lastError = null;
      return true;
    } catch (e) {
      this.lastError = e.message || String(e);
      throw e;
    }
  }

  async close() {
    if (this.device?.opened) { try { await this.device.close(); } catch {} }
    this.device = null;
  }
}

// Find the OUTPUT report the wheel accepts commands on, with its exact byte length. Prefer report id 0
// (the unnumbered report lg4ff writes to); fall back to the largest declared output report. macOS needs
// this length to be exact -- getting it wrong is the "Failed to write the report" DOMException.
function detectOutputReport(dev) {
  const reports = dev.collections.flatMap((c) => (c.outputReports || []).map((r) => ({
    reportId: r.reportId,
    length: Math.ceil((r.items || []).reduce((n, it) => n + (it.reportSize || 0) * (it.reportCount || 0), 0) / 8),
  })));
  return reports.find((r) => r.reportId === 0) ||
    reports.sort((a, b) => b.length - a.length)[0] ||
    { reportId: 0, length: 7 }; // last resort: the raw lg4ff size
}
