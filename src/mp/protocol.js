// Multiplayer client config + wire protocol notes. Mirrors server/protocol.go.
//
// This whole directory (src/mp/) is the ONLY place that knows about the network.
// The single-player game (main.js, vehicle.js, renderer.js, ...) is untouched;
// main.js just instantiates Multiplayer and feeds it the local car each frame.

// Where the Go signalling server lives. We reuse the page's hostname so that a
// phone on the same Wi-Fi (Vite is served with host:true) reaches the server on
// the dev machine, while localhost dev still works. Port is fixed to the server's.
export const SERVER_PORT = 8080;
export function signalUrl() {
  const host = location.hostname || "localhost";
  return `http://${host}:${SERVER_PORT}/signal`;
}

// How often we push our car state to the server (Hz). The server samples the
// latest and re-broadcasts at its own rate, so this just needs to be smooth.
export const SEND_HZ = 30;

// How long to wait between reconnection attempts when the server is down (ms).
export const RETRY_MS = 2000;

// Connection status values emitted on the "status" event.
export const Status = {
  CONNECTING: "connecting",
  CONNECTED: "connected",
  DISCONNECTED: "disconnected",
};
