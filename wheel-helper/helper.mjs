// Local WHEEL HELPER -- a tiny bridge that lets the browser game command a Logitech G29 on macOS.
//
// WHY THIS EXISTS: browser WebHID cannot reach the G29's command report on macOS. The OS claims the
// wheel's HID collection as a game controller, so navigator.hid.sendReport() either fails ("Failed to
// write the report") or lands on the wrong report and the wheel ignores it. node-hid opens the device
// through IOKit directly and CAN write the command report, so we run it here in Node and expose a
// localhost WebSocket that the game talks to.
//
// It sends the SAME bytes as the in-browser WebHID path and the Linux new-lg4ff driver:
//     set range : f8 81 <lo> <hi> 00 00 00      (rotation degrees, little-endian, 40..900)
//     native    : f8 0a ..  00 ; f8 09 05 01 01 00 00   (switch a compat-mode wheel to native mode --
//                 the wheel then detaches and re-enumerates)
//
//   Run:   cd wheel-helper && npm install && npm start
//   Then open the game -- /controller shows "Wheel helper connected" and the range slider drives it.

import HID from "node-hid";
import { WebSocketServer } from "ws";

const PORT = 8129;                 // localhost only; the game connects to ws://127.0.0.1:8129
const LOGITECH_VID = 0x046d;
const RANGE_MIN = 40, RANGE_MAX = 900;
const WHEEL_RE = /wheel|g29|g27|g25|g920|g923|driving force/i;

let device = null; // open node-hid handle, or null
let info = null;   // its HID.devices() descriptor

// Open the first Logitech wheel we can. The G29 may expose several HID paths (interfaces/usages); we try
// each and keep the first that opens -- the command report lives on whichever one node-hid lets us write.
function openWheel() {
  if (device) return info;
  const matches = HID.devices().filter(
    (d) => d.vendorId === LOGITECH_VID && WHEEL_RE.test(`${d.product || ""}`)
  );
  for (const m of matches) {
    try {
      // nonExclusive: open WITHOUT seizing the device (hidapi's macOS default is exclusive/seize, which
      // steals the wheel from the browser's Gamepad API so the game stops reading steering/pedals). This
      // maps to hid_darwin_set_open_exclusive(0) -- we only WRITE commands; reading stays with the game.
      const d = new HID.HID(m.path, { nonExclusive: true });
      d.on("error", () => closeWheel(d));
      device = d; info = m;
      console.log(`[helper] opened ${m.product} (pid=0x${m.productId.toString(16)}) path=${m.path}`);
      return info;
    } catch (e) {
      console.warn(`[helper] could not open ${m.product} @ ${m.path}: ${e.message}`);
    }
  }
  return null;
}

function closeWheel(d = device) {
  try { d?.close(); } catch {}
  if (device === d) { device = null; info = null; }
}

// node-hid: the first byte of write() is the HID report id; 0x00 == the unnumbered report the G29 uses
// (identical on the wire to WebHID's sendReport(0, cmd)). Retry once through a reopen if the wheel
// dropped and came back between commands.
function writeCmd(cmd) {
  if (!openWheel()) throw new Error("no Logitech wheel found");
  try {
    device.write([0x00, ...cmd]);
  } catch (e) {
    closeWheel();
    if (!openWheel()) throw e;
    device.write([0x00, ...cmd]);
  }
}

function setRange(deg) {
  const r = Math.max(RANGE_MIN, Math.min(RANGE_MAX, Math.round(deg)));
  writeCmd([0xf8, 0x81, r & 0xff, (r >> 8) & 0xff, 0x00, 0x00, 0x00]);
  console.log(`[helper] setRange ${r}°`);
  return r;
}

function setNativeMode() {
  writeCmd([0xf8, 0x0a, 0x00, 0x00, 0x00, 0x00, 0x00]);
  writeCmd([0xf8, 0x09, 0x05, 0x01, 0x01, 0x00, 0x00]); // wheel re-enumerates into native mode
  console.log("[helper] native-mode switch sent");
}

function status() {
  openWheel();
  return { type: "status", connected: !!device, device: info?.product || null,
    productId: info?.productId ?? null };
}

function send(ws, obj) { try { ws.send(JSON.stringify(obj)); } catch {} }

const wss = new WebSocketServer({ host: "127.0.0.1", port: PORT });
wss.on("listening", () => console.log(`[helper] listening on ws://127.0.0.1:${PORT}`));
wss.on("connection", (ws) => {
  console.log("[helper] game connected");
  send(ws, status());
  ws.on("message", (buf) => {
    let msg;
    try { msg = JSON.parse(buf.toString()); } catch { return; }
    try {
      if (msg.type === "range") send(ws, { type: "ack", cmd: "range", deg: setRange(msg.deg) });
      else if (msg.type === "native") { setNativeMode(); send(ws, { type: "ack", cmd: "native" }); }
      else if (msg.type === "status") send(ws, status());
    } catch (e) {
      console.warn(`[helper] ${msg.type} failed: ${e.message}`);
      send(ws, { type: "error", cmd: msg.type, message: String(e.message || e) });
    }
  });
});

openWheel();
if (!device) console.log("[helper] no wheel yet — plug in the G29; it opens on the first command.");
