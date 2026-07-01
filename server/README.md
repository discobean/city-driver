# city-driver multiplayer server

A small Go process that is the **star hub** for every browser. Each browser opens
one WebRTC DataChannel to this server, streams its car state in, and receives
everyone else's car state + skid marks back out. The server runs **no physics** —
every client simulates its own car; the server only relays.

## Run

```sh
cd server
go run .            # listens on :8080
PORT=9000 go run .  # override port
```

Or from the repo root: `make server`.

Requires Go ≥ 1.20 (uses `github.com/pion/webrtc/v4`). This repo was built with
go1.25 — if your default `go` is older, point GOROOT/PATH at a newer toolchain.

## How it fits together

- **Signalling** is a single HTTP `POST /signal` (CORS-open): the browser sends its
  SDP offer, the server answers (non-trickle — it waits for ICE to finish gathering
  so the one answer carries every candidate). That's the *only* HTTP traffic; all
  game data flows on the DataChannel after that. `GET /health` is a liveness ping.
- **Colour + spawn slot** are assigned per join from a 20-entry palette (`protocol.go`)
  and freed again on leave.
- **Snapshots** of every *other* player's pose are broadcast at 20 Hz (`hub.go`);
  clients send their own state faster and the hub samples the latest.
- **Skid marks** are relayed as they arrive (each player's fresh segments → everyone
  else).

## Files

| file          | role                                                        |
|---------------|-------------------------------------------------------------|
| `main.go`     | HTTP server + CORS                                          |
| `signal.go`   | WebRTC offer/answer handshake + DataChannel message decode  |
| `hub.go`      | the relay: client set, snapshots, skid fan-out, colours     |
| `protocol.go` | wire types (mirrors `src/mp/protocol.js`) + colour palette  |

The browser half lives in [`../src/mp/`](../src/mp/) and is the only part of the
game that knows the network exists.
