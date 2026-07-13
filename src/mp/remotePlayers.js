// Remote-player world state: who else is on the grid, where they are, and the
// skid marks they've laid. Pure data + dead reckoning -- no networking, no drawing.
//
// Snapshots arrive ~20x/second but we render at 60+. Rather than easing toward the
// last *stale* position (which lags and looks jerky), each remote car remembers the
// server's last pose AND velocity, then every frame it eases toward that pose
// EXTRAPOLATED forward along the velocity to "now". So a car that's driving keeps
// moving smoothly between packets; when a fresh packet lands it's a small
// correction, not a visible step. Extrapolation is capped so a car freezes (rather
// than flying off) if packets stop.

const SKID_CAP = 60000; // footprint stamps remembered per remote car
const STALE_MS = 5000; // drop a player we haven't seen in a snapshot for this long
const CORR_TAU = 0.08; // s -- how fast the render pose eases toward the target
const MAX_EXTRAP = 0.5; // s -- cap on how far ahead of the last packet we predict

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

    // Last authoritative sample from the server + when it arrived.
    this.sx = 0; this.sy = 0; this.sh = 0; this.sst = 0;
    this.svx = 0; this.svy = 0; this.sw = 0;
    this.sampleT = 0;

    // Render pose (extrapolated + smoothed) -- what we actually draw.
    this.x = 0; this.y = 0; this.h = 0; this.st = 0;

    this.mv = 0;
    this._fresh = true; // snap straight to the first pose, don't slide in from origin
    this.lastSeen = 0;
    this.skids = [];
  }

  setTarget(p, now) {
    this.color = p.color || this.color;
    if (p.name) this.name = p.name;
    if (Array.isArray(p.dims) && p.dims.length === 3) this.dims = p.dims;
    this.sx = p.x; this.sy = p.y; this.sh = p.h; this.sst = p.st || 0;
    this.svx = p.vx || 0; this.svy = p.vy || 0; this.sw = p.w || 0;
    this.sampleT = now;
    this.mv = p.mv || 0;
    this.lastSeen = now;
    if (this._fresh) {
      this.x = p.x; this.y = p.y; this.h = p.h; this.st = this.sst;
      this._fresh = false;
    }
  }

  addSkids(segs) {
    for (const s of segs) {
      if (s.length === 9) {
        this.skids.push({ x: s[0], y: s[1], fx: s[2], fy: s[3], lx: s[4], ly: s[5],
          length: s[6], width: s[7], a: s[8] });
      } else {
        // Backward compatibility with the previous swept-strip wire form.
        this.skids.push({ x1: s[0], y1: s[1], x2: s[2], y2: s[3], a: s[4], w: s[5],
          lx1: s[6], ly1: s[7], lx2: s[8], ly2: s[9] });
      }
    }
    if (this.skids.length > SKID_CAP) this.skids.splice(0, this.skids.length - SKID_CAP);
  }

  // One render frame: ease the render pose toward the server pose extrapolated to
  // `now` along the last reported velocity + yaw rate.
  step(dt, now) {
    const age = Math.min((now - this.sampleT) / 1000, MAX_EXTRAP);
    const px = this.sx + this.svx * age;
    const py = this.sy + this.svy * age;
    const ph = this.sh + this.sw * age;
    const k = 1 - Math.exp(-dt / CORR_TAU);
    this.x += (px - this.x) * k;
    this.y += (py - this.y) * k;
    this.h += shortestAngle(this.h, ph) * k;
    this.st += (this.sst - this.st) * k;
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

  // Advance dead reckoning and drop players gone quiet (a dropped "leave" safety net).
  update(dt, now) {
    for (const [id, p] of this.players) {
      if (now - p.lastSeen > STALE_MS) {
        this.players.delete(id);
        continue;
      }
      p.step(dt, now);
    }
  }
}
