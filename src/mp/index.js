// Multiplayer facade. The ONE object main.js talks to. It owns the transport
// (Net), the remote-world state (RemoteWorld), the send cadence, and skid
// batching, and exposes a tiny surface:
//
//   mp.start({ name, onStatus, onWelcome })
//   mp.update(dt, localCar, newLocalSkids)   // each frame
//   mp.drawWorld(ctx)                          // inside camera transform
//   mp.drawEdgeArrows(ctx, camera)             // after transform restored
//   mp.self        -> { id, color, slot } once welcomed, else null
//   mp.connected   -> bool
//
// Everything network-shaped lives under src/mp/; the single-player game never
// imports anything from here except this file, via main.js.

import { Net } from "./net.js";
import { RemoteWorld } from "./remotePlayers.js";
import { drawSkids, drawCars, drawEdgeArrows } from "./remoteRender.js";
import { SEND_HZ, Status } from "./protocol.js";

export class Multiplayer {
  constructor() {
    this.net = new Net();
    this.world = new RemoteWorld();
    this.self = null;
    this.connected = false;

    this._name = "Driver";
    this._onStatus = null;
    this._onWelcome = null;

    this._sendAcc = 0;
    this._helloSent = false;
    this._lastDims = null;
    this._skidOut = []; // local skid segments queued for the next send

    this._wire();
  }

  start({ name, onStatus, onWelcome } = {}) {
    if (name) this._name = name;
    this._onStatus = onStatus || null;
    this._onWelcome = onWelcome || null;
    this.net.start();
  }

  _wire() {
    this.net.addEventListener("status", (e) => {
      const s = e.detail;
      this.connected = s === Status.CONNECTED;
      if (s !== Status.CONNECTED) {
        // Lost (or never had) the link: forget everyone and re-handshake on reconnect.
        this.self = null;
        this._helloSent = false;
        this._lastDims = null;
        this.world.clear();
      }
      if (this._onStatus) this._onStatus(s);
    });

    this.net.addEventListener("welcome", (e) => {
      this.self = { id: e.detail.id, color: e.detail.color, slot: e.detail.slot };
      this.world.setSelfId(this.self.id);
      if (this._onWelcome) this._onWelcome(this.self);
    });

    this.net.addEventListener("snap", (e) => {
      this.world.applySnapshot(e.detail.players, now());
    });

    this.net.addEventListener("skid", (e) => {
      this.world.applySkids(e.detail.id, e.detail.color, e.detail.segs);
    });

    this.net.addEventListener("leave", (e) => {
      this.world.remove(e.detail.id);
    });
  }

  // Queue local skid segments (each {x1,y1,x2,y2,a}) to be relayed on the next send.
  pushSkids(segs) {
    if (!this.connected || !segs || !segs.length) return;
    for (const s of segs) this._skidOut.push([s.x1, s.y1, s.x2, s.y2, s.a]);
  }

  update(dt, localCar, newLocalSkids) {
    // Always ease remote cars so they stay smooth between snapshots.
    this.world.update(dt, now());

    if (newLocalSkids && newLocalSkids.length) this.pushSkids(newLocalSkids);
    if (!this.connected || !localCar) return;

    // Send our hello (name + body size) once, and again if the car size changes.
    const dims = [localCar.cfg.cgToFront, localCar.cfg.cgToRear, localCar.cfg.halfWidth];
    if (!this._helloSent || dimsChanged(dims, this._lastDims)) {
      this.net.send({ t: "hello", name: this._name, dims });
      this._lastDims = dims;
      this._helloSent = true;
    }

    // Throttle state to SEND_HZ; flush queued skids alongside it.
    this._sendAcc += dt;
    const interval = 1 / SEND_HZ;
    if (this._sendAcc >= interval) {
      this._sendAcc = 0;
      this.net.send({
        t: "state",
        x: round(localCar.x), y: round(localCar.y),
        h: round(localCar.heading, 4), st: round(localCar.steerAngle, 4),
        // Velocity + yaw rate let the other clients dead-reckon us smoothly
        // between packets instead of easing toward a stale position.
        vx: round(localCar.vx), vy: round(localCar.vy), w: round(localCar.yawRate, 4),
        mv: localCar.speed > 0.5 ? 1 : 0,
      });
      if (this._skidOut.length) {
        this.net.send({ t: "skid", s: this._skidOut });
        this._skidOut = [];
      }
    }
  }

  // Remote rubber -- drawn with the local skids, below all cars.
  drawSkids(ctx) {
    drawSkids(ctx, this.world);
  }

  // Remote cars -- drawn below the owner's car (which main.js paints last).
  drawCars(ctx) {
    drawCars(ctx, this.world);
  }

  drawEdgeArrows(ctx, camera, project) {
    drawEdgeArrows(ctx, this.world, camera, project);
  }
}

function dimsChanged(a, b) {
  return !b || a[0] !== b[0] || a[1] !== b[1] || a[2] !== b[2];
}
function round(v, p = 2) {
  const m = 10 ** p;
  return Math.round(v * m) / m;
}
function now() {
  return performance.now();
}
