// Smooth follow camera with velocity look-ahead and speed-based zoom-out.

import { PX_PER_M } from "./config.js";
import { lerp, clamp } from "./utils.js";

const ZOOM_MIN = 0.15; // how far you can pull back (multiplier on the speed-based zoom)
const ZOOM_MAX = 6; // how far you can push in

// Look-ahead: at full lead the car sits this fraction of the visible half-view
// off-centre, toward the trailing edge, so you see more of where you're going.
const LEAD_FRAC = 0.3;
const LEAD_SPEED = 22; // m/s (~80 km/h) at which the look-ahead saturates

export class Camera {
  constructor() {
    this.x = 0; // world-space center (m)
    this.y = 0;
    this.scale = PX_PER_M; // pixels per meter (effective zoom)
    this.zoom = 1; // user zoom multiplier (mouse wheel), on top of the speed auto-zoom
    this.viewW = 1;
    this.viewH = 1;
    this._leadX = 0; // smoothed look-ahead offset (m), eased so turns swing gently
    this._leadY = 0;
    this._initialized = false;
  }

  // Multiply the manual zoom (factor > 1 zooms in), clamped to a sane range.
  zoomBy(factor) {
    this.zoom = clamp(this.zoom * factor, ZOOM_MIN, ZOOM_MAX);
  }

  resize(w, h) {
    this.viewW = w;
    this.viewH = h;
  }

  update(dt, vehicle) {
    const speed = vehicle.speed; // m/s

    // Zoom out a little as speed climbs for a better sense of pace, then apply
    // the user's manual (mouse-wheel) zoom on top.
    const speedT = clamp(speed / 50, 0, 1);
    const targetScale = PX_PER_M * lerp(1.0, 0.72, speedT) * this.zoom;

    // Look-ahead: push the car toward the trailing edge along its velocity
    // vector, so you see where you're going (and behind you when reversing).
    // Sizing it as a fraction of the *visible* viewport keeps the on-screen
    // offset consistent at any zoom; doing it per-axis leads more horizontally
    // on a wide screen and more vertically on a tall one.
    const leadT = clamp(speed / LEAD_SPEED, 0, 1);
    const vlen = Math.max(speed, 0.001);
    const halfW = this.viewW / 2 / targetScale;
    const halfH = this.viewH / 2 / targetScale;
    const desiredLeadX = (vehicle.vx / vlen) * halfW * LEAD_FRAC * leadT;
    const desiredLeadY = (vehicle.vy / vlen) * halfH * LEAD_FRAC * leadT;

    if (!this._initialized) {
      this._leadX = desiredLeadX;
      this._leadY = desiredLeadY;
      this.x = vehicle.x + this._leadX;
      this.y = vehicle.y + this._leadY;
      this.scale = targetScale;
      this._initialized = true;
      return;
    }

    // Ease the look-ahead offset on its own (gentler) timer so the lead swings
    // smoothly across the car when you turn, drift, or reverse.
    const leadK = 1 - Math.pow(0.06, dt);
    this._leadX = lerp(this._leadX, desiredLeadX, leadK);
    this._leadY = lerp(this._leadY, desiredLeadY, leadK);

    const targetX = vehicle.x + this._leadX;
    const targetY = vehicle.y + this._leadY;

    // Frame-rate-independent smoothing for the follow and zoom.
    const posK = 1 - Math.pow(0.0015, dt);
    const scaleK = 1 - Math.pow(0.02, dt);
    this.x = lerp(this.x, targetX, posK);
    this.y = lerp(this.y, targetY, posK);
    this.scale = lerp(this.scale, targetScale, scaleK);
  }

  // Visible world rectangle (for culling), with a small margin.
  viewBounds(margin = 40) {
    const halfW = this.viewW / 2 / this.scale;
    const halfH = this.viewH / 2 / this.scale;
    return {
      left: this.x - halfW - margin,
      right: this.x + halfW + margin,
      top: this.y - halfH - margin,
      bottom: this.y + halfH + margin,
    };
  }

  // Apply this camera's transform to a 2D context (call between save/restore).
  applyTransform(ctx) {
    ctx.translate(this.viewW / 2, this.viewH / 2);
    ctx.scale(this.scale, this.scale);
    ctx.translate(-this.x, -this.y);
  }
}
