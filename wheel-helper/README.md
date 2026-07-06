# Wheel helper

A tiny local bridge that lets the browser game command a **Logitech G29** (rotation range now, force
feedback later) on **macOS**, where browser WebHID can't reach the wheel's command report.

## Why it exists

macOS claims the G29's HID collection as a game controller, so in-browser `navigator.hid.sendReport()`
either fails outright or lands on the wrong report and the wheel ignores it. `node-hid` opens the device
through IOKit directly and *can* write the command report. This helper does that and exposes a
`localhost` WebSocket the game connects to. It sends the exact same command bytes as the Linux
`new-lg4ff` driver and the in-browser WebHID path.

On **Windows / ChromeOS** you don't need this — the game's built-in WebHID path works there. This helper
is the macOS answer (and the future home for FFB, which has the same reachability problem).

## Run it

```sh
cd wheel-helper
npm install     # pulls node-hid (prebuilt binary) + ws
npm start       # listens on ws://127.0.0.1:8129
```

Then in the game open **/controller**, click **🔧 Use local wheel helper**, and drag the rotation-range
slider — the wheel physically obeys. Try 360° to see the lock-to-lock shorten.

## Protocol (JSON over WebSocket)

Game → helper:
- `{ "type": "range", "deg": 540 }` — set rotation range (clamped 40–900)
- `{ "type": "native" }` — switch a compat-mode wheel to native mode (it re-enumerates)
- `{ "type": "status" }` — ask for current state

Helper → game:
- `{ "type": "status", "connected": true, "device": "G29 Driving Force Racing Wheel", "productId": 49743 }`
- `{ "type": "ack", "cmd": "range", "deg": 540 }`
- `{ "type": "error", "cmd": "range", "message": "..." }`

## Notes

- Quit **Logitech G HUB** before running — it holds the device and enforces its own rotation.
- On macOS `node-hid`'s underlying `IOHIDDeviceSetReport` can block under heavy report traffic
  ([hidapi#385](https://github.com/libusb/hidapi/issues/385)). Fine for occasional range-setting; when
  we add streaming FFB we'll send from a worker thread.
