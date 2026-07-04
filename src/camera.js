// Smooth follow camera with velocity look-ahead and speed-based zoom-out.
//
// It also owns the VIEW ORIENTATION -- an orbit yaw (right-mouse drag) and a
// tilt (reserved for Tier 2) -- expressed as a projection basis the whole scene
// shares. Ground-plane art (grid/track/skids/cars) is drawn through
// applyTransform; anything with height goes through the renderer's P(), which
// adds `heightSkew` per metre of height. Because both come from the same basis,
// the view stays self-consistent at any orbit angle.

import { PX_PER_M, OBLIQUE_SKEW } from "./config.js";
import { lerp, clamp } from "./utils.js";

const ZOOM_MIN = 0.15; // how far you can pull back (multiplier on the speed-based zoom)
const ZOOM_MAX = 6; // how far you can push in

// Look-ahead: at full lead the car sits this fraction of the visible half-view
// off-centre, toward the trailing edge, so you see more of where you're going.
const LEAD_FRAC = 0.3;
const LEAD_SPEED = 22; // m/s (~80 km/h) at which the look-ahead saturates

// Tilt (elevation of the camera above the ground). TOPDOWN = straight down, the
// only value Tier 1 uses; the projection math below already foreshortens the
// ground and lifts height as tilt drops, so Tier 2 just needs to drive viewTilt
// between TILT_MIN (a low, oblique "hero" angle) and TOPDOWN via a vertical drag.
const TILT_TOPDOWN = Math.PI / 2;
const TILT_MIN = 0.44; // ~25 deg above the ground; below this there's no sky to draw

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

    // View orientation (user-driven, via orbitBy/tiltBy).
    this.viewRot = 0; // orbit yaw (rad); 0 = north-up, matching the legacy view
    this.viewTilt = TILT_TOPDOWN; // Tier 1 locks this straight-down

    // Derived projection basis (filled by _updateProjection):
    //   ex, ey       -- world +X / +Y as screen-space directions (unit scale)
    //   heightSkew   -- world-space offset P() adds per metre of height, so a
    //                   tall point leans a FIXED way on screen at any orbit
    //   _inv         -- inverse of [ex ey], for culling bounds + world->screen
    this.ex = [1, 0];
    this.ey = [0, 1];
    this.heightSkew = [OBLIQUE_SKEW.x, OBLIQUE_SKEW.y];
    this._inv = [[1, 0], [0, 1]];
    this._updateProjection();
  }

  // Rebuild the projection basis from the current orbit yaw + tilt. Cheap; run
  // every frame and immediately after any orbit/tilt/reset so the change shows
  // the same frame. At top-down (tilt = 90 deg) this reduces EXACTLY to the old
  // fixed-skew top-down view, so the render-oracle's no-arg default is unchanged.
  _updateProjection() {
    const c = Math.cos(this.viewRot), s = Math.sin(this.viewRot);
    const st = Math.sin(this.viewTilt); // 1 straight down; the into-screen ground axis foreshortens by this
    const ct = Math.cos(this.viewTilt); // 0 straight down; height rises on screen by this as the camera lowers

    // Ground basis: yaw spins the world under a fixed camera; tilt squashes the
    // camera-forward (screen-y) component.
    this.ex = [c, s * st];
    this.ey = [-s, c * st];

    // Inverse of the 2x2 [ex ey] (columns). det = st, so it's well-conditioned
    // for any tilt above the ground (st > 0).
    const det = this.ex[0] * this.ey[1] - this.ex[1] * this.ey[0];
    const invd = 1 / det;
    this._inv = [
      [this.ey[1] * invd, -this.ey[0] * invd],
      [-this.ex[1] * invd, this.ex[0] * invd],
    ];

    // Screen-fixed height displacement: how a point at world height 1 shifts on
    // screen. Two ingredients, crossfaded by tilt:
    //   * the oblique "camera slant" (up-left) -- the ONLY height cue at
    //     straight-down, where a true ortho view shows no height. It fades out
    //     (weight 1 - ct) as the camera tilts, because then the geometry itself
    //     carries height and the fake slant would just SHEAR the box (roof shoved
    //     left of the floor even in a head-on view).
    //   * the geometric vertical rise -ct (= -cos(tilt)): 0 at top-down, growing
    //     as the camera lowers, so height rises straight up the screen -- a
    //     proper front-on elevation with no residual lean.
    // At top-down ct = 0 -> exactly OBLIQUE_SKEW (the legacy look; oracle-safe).
    // P() adds this in WORLD space, so pre-image it through [ex ey]^-1; after the
    // ground map it lands as this screen vector.
    const w = 1 - ct; // artistic-slant weight: 1 straight down, ~0 at the low clamp
    const screenSkew = [OBLIQUE_SKEW.x * w, OBLIQUE_SKEW.y * w - ct];
    this.heightSkew = [
      this._inv[0][0] * screenSkew[0] + this._inv[0][1] * screenSkew[1],
      this._inv[1][0] * screenSkew[0] + this._inv[1][1] * screenSkew[1],
    ];
  }

  // Multiply the manual zoom (factor > 1 zooms in), clamped to a sane range.
  zoomBy(factor) {
    this.zoom = clamp(this.zoom * factor, ZOOM_MIN, ZOOM_MAX);
  }

  // Orbit the view around the car by dRad (right-mouse horizontal drag).
  orbitBy(dRad) {
    this.viewRot += dRad;
    this._updateProjection();
  }

  // Tilt the camera toward/away from the ground (Tier 2: right-mouse vertical
  // drag). Clamped so there's always some sky/ground on screen. Wired here so
  // Tier 2 is a one-line input change -- the projection already honours it.
  tiltBy(dRad) {
    this.viewTilt = clamp(this.viewTilt + dRad, TILT_MIN, TILT_TOPDOWN);
    this._updateProjection();
  }

  // Snap back to the straight-down default (double right-click) -- a get-un-lost.
  resetView() {
    this.viewRot = 0;
    this.viewTilt = TILT_TOPDOWN;
    this._updateProjection();
  }

  resize(w, h) {
    this.viewW = w;
    this.viewH = h;
  }

  update(dt, vehicle) {
    this._updateProjection();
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

  // Visible world rectangle (for culling): the axis-aligned box that contains
  // the (possibly orbited/tilted) viewport, with a small margin.
  viewBounds(margin = 40) {
    const hw = this.viewW / 2 / this.scale;
    const hh = this.viewH / 2 / this.scale;
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const [sx, sy] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) {
      const wx = this.x + this._inv[0][0] * sx + this._inv[0][1] * sy;
      const wy = this.y + this._inv[1][0] * sx + this._inv[1][1] * sy;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }
    return { left: minX - margin, right: maxX + margin, top: minY - margin, bottom: maxY + margin };
  }

  // World point -> screen pixels (for overlays drawn OUTSIDE applyTransform,
  // e.g. the multiplayer edge arrows). Mirrors applyTransform exactly.
  worldToScreen(wx, wy) {
    const dx = wx - this.x, dy = wy - this.y;
    return {
      x: this.viewW / 2 + this.scale * (this.ex[0] * dx + this.ey[0] * dy),
      y: this.viewH / 2 + this.scale * (this.ex[1] * dx + this.ey[1] * dy),
    };
  }

  // Apply this camera's transform to a 2D context (call between save/restore).
  // The linear part is the scaled ground basis [ex ey]; at top-down/no-orbit it
  // is exactly scale + no rotation, i.e. the legacy transform.
  applyTransform(ctx) {
    const S = this.scale;
    ctx.translate(this.viewW / 2, this.viewH / 2);
    ctx.transform(S * this.ex[0], S * this.ex[1], S * this.ey[0], S * this.ey[1], 0, 0);
    ctx.translate(-this.x, -this.y);
  }
}
