// Smooth follow camera with velocity look-ahead and speed-based zoom-out.

import { PX_PER_M } from "./config.js";
import { lerp, clamp } from "./utils.js";

const ZOOM_MIN = 0.15; // how far you can pull back (multiplier on the speed-based zoom)
const ZOOM_MAX = 6; // how far you can push in

export class Camera {
  constructor() {
    this.x = 0; // world-space center (m)
    this.y = 0;
    this.scale = PX_PER_M; // pixels per meter (effective zoom)
    this.zoom = 1; // user zoom multiplier (mouse wheel), on top of the speed auto-zoom
    this.viewW = 1;
    this.viewH = 1;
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

    // Look ahead in the direction of travel so you see where you're going.
    const lookAhead = clamp(speed * 0.45, 0, 26);
    const vlen = Math.max(speed, 0.001);
    const targetX = vehicle.x + (vehicle.vx / vlen) * lookAhead;
    const targetY = vehicle.y + (vehicle.vy / vlen) * lookAhead;

    // Zoom out a little as speed climbs for a better sense of pace, then apply
    // the user's manual (mouse-wheel) zoom on top.
    const speedT = clamp(speed / 50, 0, 1);
    const targetScale = PX_PER_M * lerp(1.0, 0.72, speedT) * this.zoom;

    if (!this._initialized) {
      this.x = targetX;
      this.y = targetY;
      this.scale = targetScale;
      this._initialized = true;
      return;
    }

    // Frame-rate-independent smoothing.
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
