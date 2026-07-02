package main

// Wire protocol shared with src/mp/protocol.js. Everything is JSON sent as text
// over the DataChannel. Field names are short because they go out ~20x/second.
//
// Client -> server:
//   {"t":"hello","name":"...","dims":[front,rear,halfWidth]}
//   {"t":"state","x":..,"y":..,"h":..,"st":..,"mv":0|1}
//   {"t":"skid","s":[[x1,y1,x2,y2,a],...]}
//
// Server -> client:
//   {"t":"welcome","id":N,"color":"#hex","slot":N}
//   {"t":"snap","p":[{id,color,x,y,h,st,name,dims}, ... others only ]}
//   {"t":"skid","id":N,"color":"#hex","s":[[...]]}
//   {"t":"leave","id":N}

// Inbound is the union of everything a client can send; only the fields for the
// given "t" are populated.
type Inbound struct {
	T    string      `json:"t"`
	Name string      `json:"name,omitempty"`
	Dims []float64   `json:"dims,omitempty"`
	X    float64     `json:"x,omitempty"`
	Y    float64     `json:"y,omitempty"`
	H    float64     `json:"h,omitempty"`
	St   float64     `json:"st,omitempty"`
	Vx   float64     `json:"vx,omitempty"` // world velocity (m/s) -- for remote dead reckoning
	Vy   float64     `json:"vy,omitempty"`
	W    float64     `json:"w,omitempty"` // yaw rate (rad/s)
	Mv   int         `json:"mv,omitempty"`
	S    [][]float64 `json:"s,omitempty"`
}

// Welcome is sent once, right after the channel opens, so the client learns who
// it is, what colour it was given, and which spawn slot to use.
type Welcome struct {
	T     string `json:"t"`
	ID    int    `json:"id"`
	Color string `json:"color"`
	Slot  int    `json:"slot"`
}

// PlayerSnap is one OTHER player's latest pose inside a snapshot.
type PlayerSnap struct {
	ID    int       `json:"id"`
	Color string    `json:"color"`
	Name  string    `json:"name,omitempty"`
	X     float64   `json:"x"`
	Y     float64   `json:"y"`
	H     float64   `json:"h"`
	St    float64   `json:"st"`
	Vx    float64   `json:"vx"`
	Vy    float64   `json:"vy"`
	W     float64   `json:"w"`
	Mv    int       `json:"mv"`
	Dims  []float64 `json:"dims,omitempty"`
}

// Snapshot is the periodic broadcast: every other player's pose. The recipient is
// never in its own snapshot.
type Snapshot struct {
	T string       `json:"t"`
	P []PlayerSnap `json:"p"`
}

// SkidMsg relays one player's freshly-laid skid segments to everyone else.
type SkidMsg struct {
	T     string      `json:"t"`
	ID    int         `json:"id"`
	Color string      `json:"color"`
	S     [][]float64 `json:"s"`
}

// Leave tells clients to drop a player (and its arrow + remembered skids).
type Leave struct {
	T  string `json:"t"`
	ID int    `json:"id"`
}

// Palette of distinct, bright car colours. Index = spawn slot, so the Nth player
// to join is always the Nth colour (and frees it again on leave).
var palette = []string{
	"#e6194b", "#3cb44b", "#ffe119", "#4363d8", "#f58231",
	"#911eb4", "#42d4f4", "#f032e6", "#bfef45", "#fabed4",
	"#469990", "#dcbeff", "#9a6324", "#aaffc3", "#800000",
	"#ffd8b1", "#000075", "#a9a9a9", "#e6beff", "#808000",
}
