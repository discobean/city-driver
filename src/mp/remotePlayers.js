// Remote-player world state: who else is on the grid, where they are, and the
// skid marks they've laid. Pure data + interpolation -- no networking, no drawing.
//
// Snapshots arrive ~20x/second but we render at 60+, so each remote car keeps a
// "target" pose (last network value) and a smoothed "render" pose that eases
// toward it every frame. That hides the gap between packets without real physics.

const SKID_CAP = 1600; // max skid segments remembered per remote car (ring buffer)
const STALE_MS = 5000; // drop a player we haven't seen in a snapshot for this long
const SMOOTH_TAU = 0.07; // pose easing time constant (s); smaller = snappier

function shortestAngle(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

class RemotePlayer {
  constructor(id, color) {
    this.id = id;
    this.color = color;
    this.name = "";
    this.dims = [2.2, 2.2, 0.9]; // [front, rear, halfWidth] until the server tells us
    // Target pose (from the network) and render pose (smoothed).
    this.tx = 0; this.ty = 0; this.th = 0; this.tst = 0;
    this.x = 0; this.y = 0; this.h = 0; this.st = 0;
    this.mv = 0;
    this._fresh = true; // snap straight to the first pose, don't ease in from origin
    this.lastSeen = 0;
    this.skids = [];
  }

  setTarget(p, now) {
    this.color = p.color || this.color;
    if (p.name) this.name = p.name;
    if (Array.isArray(p.dims) && p.dims.length === 3) this.dims = p.dims;
    this.tx = p.x; this.ty = p.y; this.th = p.h; this.tst = p.st || 0;
    this.mv = p.mv || 0;
    this.lastSeen = now;
    if (this._fresh) {
      this.x = p.x; this.y = p.y; this.h = p.h; this.st = p.st || 0;
      this._fresh = false;
    }
  }

  addSkids(segs) {
    for (const s of segs) {
      // wire form: [x1, y1, x2, y2, a]
      this.skids.push({ x1: s[0], y1: s[1], x2: s[2], y2: s[3], a: s[4] });
    }
    if (this.skids.length > SKID_CAP) this.skids.splice(0, this.skids.length - SKID_CAP);
  }

  ease(dt) {
    const k = 1 - Math.exp(-dt / SMOOTH_TAU);
    this.x += (this.tx - this.x) * k;
    this.y += (this.ty - this.y) * k;
    this.h += shortestAngle(this.h, this.th) * k;
    this.st += (this.tst - this.st) * k;
  }
}

export class RemoteWorld {
  constructor() {
    this.players = new Map(); // id -> RemotePlayer
    this.selfId = null;
  }

  setSelfId(id) {
    this.selfId = id;
  }

  _get(id, color) {
    let p = this.players.get(id);
    if (!p) {
      p = new RemotePlayer(id, color || "#ffffff");
      this.players.set(id, p);
    }
    return p;
  }

  // Apply a server snapshot (a list of OTHER players' poses).
  applySnapshot(list, now) {
    for (const p of list) {
      if (p.id === this.selfId) continue;
      this._get(p.id, p.color).setTarget(p, now);
    }
  }

  applySkids(id, color, segs) {
    if (id === this.selfId) return;
    this._get(id, color).addSkids(segs);
  }

  remove(id) {
    this.players.delete(id);
  }

  clear() {
    this.players.clear();
  }

  // Advance interpolation and drop players gone quiet (a dropped "leave" safety net).
  update(dt, now) {
    for (const [id, p] of this.players) {
      if (now - p.lastSeen > STALE_MS) {
        this.players.delete(id);
        continue;
      }
      p.ease(dt);
    }
  }
}
