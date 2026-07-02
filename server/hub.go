package main

import (
	"encoding/json"
	"log"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

// snapHz is how often the server pushes the world snapshot to every client. The
// clients send their own state faster than this; the hub just samples the latest.
const snapHz = 20

// Client is one connected browser. It owns its DataChannel and its latest pose;
// the hub reads that pose when building snapshots.
type Client struct {
	id    int
	slot  int
	color string

	mu       sync.Mutex
	name     string
	dims     []float64
	x, y     float64
	h        float64
	st       float64
	vx, vy   float64 // world velocity (m/s), relayed for remote dead reckoning
	w        float64 // yaw rate (rad/s)
	mv       int

	dc *webrtc.DataChannel
	pc *webrtc.PeerConnection
}

func (c *Client) send(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	// SendText can fail if the channel is closing; ignore -- the OnClose path
	// will unregister this client.
	_ = c.dc.SendText(string(b))
}

// snap copies the client's current pose under lock (the DataChannel callback and
// the snapshot ticker run on different goroutines).
func (c *Client) snap() PlayerSnap {
	c.mu.Lock()
	defer c.mu.Unlock()
	return PlayerSnap{
		ID: c.id, Color: c.color, Name: c.name,
		X: c.x, Y: c.y, H: c.h, St: c.st,
		Vx: c.vx, Vy: c.vy, W: c.w,
		Mv: c.mv, Dims: c.dims,
	}
}

// Hub is the star centre: it owns the client set and fans messages out.
type Hub struct {
	mu       sync.Mutex
	clients  map[int]*Client
	freeSlot []int // available palette slots, smallest first
	nextID   int

	register   chan *Client
	unregister chan *Client
	skids      chan SkidMsg // a player's new skid segments, to relay to the rest
}

func NewHub() *Hub {
	free := make([]int, len(palette))
	for i := range palette {
		free[i] = i
	}
	return &Hub{
		clients:    make(map[int]*Client),
		freeSlot:   free,
		nextID:     1,
		register:   make(chan *Client, 16),
		unregister: make(chan *Client, 16),
		skids:      make(chan SkidMsg, 256),
	}
}

// claimSlot hands out the lowest free palette slot (and thus colour). Returns
// slot -1 if the room is full (more than len(palette) players).
func (h *Hub) claimSlot() (slot int, color string) {
	if len(h.freeSlot) == 0 {
		return -1, "#ffffff"
	}
	// Pop the smallest free slot so colours fill in a stable order.
	min := 0
	for i, s := range h.freeSlot {
		if s < h.freeSlot[min] {
			min = i
		}
	}
	slot = h.freeSlot[min]
	h.freeSlot = append(h.freeSlot[:min], h.freeSlot[min+1:]...)
	return slot, palette[slot]
}

func (h *Hub) releaseSlot(slot int) {
	if slot >= 0 {
		h.freeSlot = append(h.freeSlot, slot)
	}
}

// Run is the hub's single owning goroutine: every mutation of the client set and
// every fan-out happens here, so the map needs no per-message locking.
func (h *Hub) Run() {
	ticker := time.NewTicker(time.Second / snapHz)
	defer ticker.Stop()

	for {
		select {
		case c := <-h.register:
			h.clients[c.id] = c
			log.Printf("player %d joined (slot %d, %s) -- %d online", c.id, c.slot, c.color, len(h.clients))

		case c := <-h.unregister:
			if _, ok := h.clients[c.id]; ok {
				delete(h.clients, c.id)
				h.releaseSlot(c.slot)
				_ = c.pc.Close()
				leave := Leave{T: "leave", ID: c.id}
				for _, other := range h.clients {
					other.send(leave)
				}
				log.Printf("player %d left -- %d online", c.id, len(h.clients))
			}

		case sk := <-h.skids:
			// Relay one player's new skid segments to everyone else.
			out := SkidMsg{T: "skid", ID: sk.ID, Color: sk.Color, S: sk.S}
			for id, other := range h.clients {
				if id == sk.ID {
					continue
				}
				other.send(out)
			}

		case <-ticker.C:
			h.broadcastSnapshots()
		}
	}
}

// broadcastSnapshots sends each client a snapshot of every OTHER client. With a
// handful of players this is trivially cheap; we rebuild per-recipient so nobody
// sees themselves.
func (h *Hub) broadcastSnapshots() {
	n := len(h.clients)
	if n == 0 {
		return
	}
	all := make([]PlayerSnap, 0, n)
	for _, c := range h.clients {
		all = append(all, c.snap())
	}
	for _, c := range h.clients {
		others := make([]PlayerSnap, 0, n-1)
		for _, s := range all {
			if s.ID != c.id {
				others = append(others, s)
			}
		}
		c.send(Snapshot{T: "snap", P: others})
	}
}

// addClient is called from the signalling goroutine once a PeerConnection exists.
// It allocates id/slot/colour and returns the Client (not yet registered -- that
// happens when the DataChannel opens).
func (h *Hub) addClient(pc *webrtc.PeerConnection) *Client {
	h.mu.Lock()
	defer h.mu.Unlock()
	slot, color := h.claimSlot()
	id := h.nextID
	h.nextID++
	return &Client{id: id, slot: slot, color: color, pc: pc}
}
