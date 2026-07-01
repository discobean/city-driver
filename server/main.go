// City Driver multiplayer server.
//
// A single Go process that is the star hub for every browser. Each browser opens
// ONE WebRTC DataChannel to this server (signalled over a tiny HTTP POST), then
// streams its car state in and receives everyone else's car state + skid marks
// back out. The server runs no physics -- every client simulates its own car and
// the server just relays. See hub.go for the relay, signal.go for the handshake.
//
// Run:  go run .            (listens on :8080)
//       PORT=9000 go run .  (override port)
package main

import (
	"log"
	"net/http"
	"os"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8080"
	}

	hub := NewHub()
	go hub.Run()

	mux := http.NewServeMux()

	// WebRTC signalling: the browser POSTs its SDP offer, we answer. This is the
	// ONLY thing that goes over HTTP; all game traffic flows on the DataChannel.
	mux.HandleFunc("/signal", withCORS(func(w http.ResponseWriter, r *http.Request) {
		handleSignal(hub, w, r)
	}))

	// A trivial health endpoint so the client can cheaply tell "is the server up?"
	// (the client actually just relies on /signal failing, but this is handy too).
	mux.HandleFunc("/health", withCORS(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"ok":true}`))
	}))

	addr := ":" + port
	log.Printf("city-driver multiplayer server listening on %s", addr)
	if err := http.ListenAndServe(addr, mux); err != nil {
		log.Fatal(err)
	}
}

// withCORS lets the Vite dev origin (localhost:5173) talk to us, and answers the
// preflight OPTIONS the browser sends before a cross-origin POST.
func withCORS(h http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "POST, GET, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type")
		if r.Method == http.MethodOptions {
			w.WriteHeader(http.StatusNoContent)
			return
		}
		h(w, r)
	}
}
