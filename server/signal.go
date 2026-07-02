package main

import (
	"encoding/json"
	"io"
	"net/http"

	"github.com/pion/webrtc/v4"
)

// handleSignal performs the one-shot (non-trickle) WebRTC handshake: the browser
// sends its SDP offer, we build a PeerConnection, answer it, wait for ICE to
// finish gathering (so the single answer carries all candidates), and return it.
func handleSignal(hub *Hub, w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "POST only", http.StatusMethodNotAllowed)
		return
	}
	body, err := io.ReadAll(io.LimitReader(r.Body, 1<<20))
	if err != nil {
		http.Error(w, "read error", http.StatusBadRequest)
		return
	}
	var offer webrtc.SessionDescription
	if err := json.Unmarshal(body, &offer); err != nil {
		http.Error(w, "bad offer", http.StatusBadRequest)
		return
	}

	// A localhost-friendly config; a public STUN server keeps it working if the
	// browser and server aren't on the same host.
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{
		ICEServers: []webrtc.ICEServer{{URLs: []string{"stun:stun.l.google.com:19302"}}},
	})
	if err != nil {
		http.Error(w, "pc error", http.StatusInternalServerError)
		return
	}

	client := hub.addClient(pc)

	// The browser is the offerer and creates the "game" channel; we react to it.
	pc.OnDataChannel(func(dc *webrtc.DataChannel) {
		if dc.Label() != "game" {
			return
		}
		client.dc = dc

		dc.OnOpen(func() {
			client.send(Welcome{T: "welcome", ID: client.id, Color: client.color, Slot: client.slot})
			hub.register <- client
		})

		dc.OnMessage(func(msg webrtc.DataChannelMessage) {
			handleClientMessage(hub, client, msg.Data)
		})
	})

	// If the peer connection dies, drop the client.
	pc.OnConnectionStateChange(func(s webrtc.PeerConnectionState) {
		if s == webrtc.PeerConnectionStateFailed ||
			s == webrtc.PeerConnectionStateClosed ||
			s == webrtc.PeerConnectionStateDisconnected {
			hub.unregister <- client
		}
	})

	if err := pc.SetRemoteDescription(offer); err != nil {
		http.Error(w, "set remote failed", http.StatusInternalServerError)
		return
	}
	answer, err := pc.CreateAnswer(nil)
	if err != nil {
		http.Error(w, "answer failed", http.StatusInternalServerError)
		return
	}
	gatherComplete := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(answer); err != nil {
		http.Error(w, "set local failed", http.StatusInternalServerError)
		return
	}
	<-gatherComplete // block until ICE candidates are in the local description

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(pc.LocalDescription())
}

// handleClientMessage decodes one DataChannel message and updates hub state.
func handleClientMessage(hub *Hub, c *Client, data []byte) {
	var in Inbound
	if err := json.Unmarshal(data, &in); err != nil {
		return
	}
	switch in.T {
	case "hello":
		c.mu.Lock()
		c.name = in.Name
		if len(in.Dims) == 3 {
			c.dims = in.Dims
		}
		c.mu.Unlock()
	case "state":
		c.mu.Lock()
		c.x, c.y, c.h, c.st, c.mv = in.X, in.Y, in.H, in.St, in.Mv
		c.vx, c.vy, c.w = in.Vx, in.Vy, in.W
		c.mu.Unlock()
	case "skid":
		if len(in.S) > 0 {
			// Non-blocking: if the relay channel is backed up, drop these marks
			// rather than stalling the DataChannel reader.
			select {
			case hub.skids <- SkidMsg{ID: c.id, Color: c.color, S: in.S}:
			default:
			}
		}
	}
}
