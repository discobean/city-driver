// Smooth follow camera with velocity look-ahead and speed-based zoom-out.
//
// It is pure VIEW INTENT (three.js-free): world-space centre (x, y), zoom (scale), and orientation
// (viewRot yaw + viewTilt elevation) plus the mode (overhead / chase). The WebGL renderer reads this
// pose and builds a real perspective camera from it (see src/gl/renderer.js _syncCamera); the 2D overlay
// projects through that same camera (gl.project). Nothing here knows about pixels or three.js.

import { PX_PER_M } from "./config.js";
import { lerp, clamp } from "./utils.js";

// Shortest signed angle from a to b (rad), wrapped to [-PI, PI] -- so easing a yaw toward a target
// takes the short way round and never unwinds through a full turn.
function shortestDelta(a, b) { return Math.atan2(Math.sin(b - a), Math.cos(b - a)); }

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

// Follow ("chase") camera: a low view that swings BEHIND the car and looks the way it's pointing, so
// you drive into the screen. It just auto-drives the same orbit yaw + tilt the manual view uses, eased
// so the swing is smooth (and never whips around during a spin). Heading-based, not raw-velocity-based:
// that keeps the car planted "up the screen" through a drift or reverse (velocity-following would spin
// the view to wherever you're sliding). The car's forward maps to screen-up when yaw = -PI/2 - heading.
const CHASE_TILT = 0.28; // ~16 deg above the ground -- low, so you see well into the distance to the
//                          perspective horizon (the GL renderer's depth fog softens the far ground)
const CHASE_TILT_MIN = 0.12; // right-drag can push the chase view this low (near the horizon) ...
const CHASE_TILT_MAX = 1.0; //  ... up to this high (steeper, more overhead)
const FOLLOW_TAU = 0.22; // s -- how gently the chase view chases the heading
const MANUAL_TAU = 0.06; // s -- top-view eases to the user's orbit/tilt near-instantly
const FOLLOW_ZOOM = 3.6; // pull the car closer than the top view
const FOLLOW_AHEAD = 9; // m -- centre the view this far AHEAD of the car (along the chase dir) so the car
//                          sits low in frame with the road ahead visible -- constant, so it holds at rest
const VEL_MIN = 1.5; // m/s -- below this the velocity direction is just noise, so the velocity cam holds heading

// Camera modes: overhead, chase-behind-heading (car's facing), chase-behind-velocity (travel direction).
const MODES = ["top", "follow", "velocity"];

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

    // View orientation. viewRot/viewTilt are the LIVE (eased) values the projection uses; in top mode
    // they ease toward the user's manual orbit/tilt (_manualRot/_manualTilt), in follow mode toward the
    // chase target derived from the car's heading. Default top-down + no orbit = the legacy view.
    this.mode = "follow"; // "top" | "follow" | "velocity" -- default to the chase cam
    this.viewRot = 0; // orbit yaw (rad); 0 = north-up, matching the legacy view
    this.viewTilt = TILT_TOPDOWN; // Tier 1 locks this straight-down
    this._manualRot = 0; // user's orbit yaw (right-drag), the top-mode target
    this._manualTilt = TILT_TOPDOWN; // user's tilt, the top-mode target
    this._chaseTilt = CHASE_TILT; // user-adjustable chase angle (right-drag vertical in follow/velocity)
    this._chaseDir = 0; // the direction the chase cam looks (heading or velocity), reused by the offset
  }

  // Multiply the manual zoom (factor > 1 zooms in), clamped to a sane range.
  zoomBy(factor) {
    this.zoom = clamp(this.zoom * factor, ZOOM_MIN, ZOOM_MAX);
  }

  // Orbit the view around the car by dRad (right-mouse horizontal drag). Only in TOP mode -- the chase
  // cams own the yaw (it tracks the car's heading/velocity), so a horizontal drag there does nothing.
  orbitBy(dRad) {
    if (this.mode === "top") this._manualRot += dRad;
  }

  // Tilt the camera (right-mouse vertical drag). In TOP mode it drives the manual overhead tilt; in a
  // chase cam it adjusts the chase ANGLE (up/down) while the auto yaw stays put. Both clamped.
  tiltBy(dRad) {
    if (this.mode === "top") {
      this._manualTilt = clamp(this._manualTilt + dRad, TILT_MIN, TILT_TOPDOWN);
    } else {
      this._chaseTilt = clamp(this._chaseTilt + dRad, CHASE_TILT_MIN, CHASE_TILT_MAX);
    }
  }

  // Snap back to defaults (double right-click) -- a get-un-lost. Resets both the manual overhead view
  // and the chase angle.
  resetView() {
    this._manualRot = 0;
    this._manualTilt = TILT_TOPDOWN;
    this._chaseTilt = CHASE_TILT;
  }

  // Camera mode: "top" (overhead / manual orbit), "follow" (chase behind heading), "velocity" (chase
  // behind the travel direction). toggleMode cycles through them.
  setMode(m) { this.mode = MODES.includes(m) ? m : "top"; }
  toggleMode() { this.mode = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]; return this.mode; }

  resize(w, h) {
    this.viewW = w;
    this.viewH = h;
  }

  update(dt, vehicle) {
    // --- View orientation: ease live yaw/tilt toward this mode's target ---
    // top    -> the user's manual orbit/tilt (near-instant)
    // follow -> low chase tilt + a yaw that puts the car's heading up the screen (gently, so a spin
    //           doesn't whip the view). Both feed the SAME projection the 2D overlay shares.
    let targetRot, targetTilt, tau;
    if (this.mode === "top") {
      targetRot = this._manualRot;
      targetTilt = this._manualTilt;
      tau = MANUAL_TAU;
    } else {
      // follow = look where the car POINTS; velocity = look where it's MOVING (heading below a crawl,
      // where the velocity direction is just noise). The rot easing smooths the swing either way.
      this._chaseDir = (this.mode === "velocity" && vehicle.speed > VEL_MIN)
        ? Math.atan2(vehicle.vy, vehicle.vx)
        : vehicle.heading;
      targetRot = -Math.PI / 2 - this._chaseDir; // that direction -> up the screen
      targetTilt = this._chaseTilt; // user-adjustable via right-drag vertical
      tau = FOLLOW_TAU;
    }
    if (!this._initialized) {
      this.viewRot = targetRot;
      this.viewTilt = targetTilt;
    } else {
      const ok = 1 - Math.exp(-dt / tau);
      this.viewRot += shortestDelta(this.viewRot, targetRot) * ok;
      this.viewTilt = lerp(this.viewTilt, targetTilt, ok);
    }
    const speed = vehicle.speed; // m/s

    // Zoom out a little as speed climbs for a better sense of pace, then apply
    // the user's manual (mouse-wheel) zoom on top. The chase view sits closer.
    const speedT = clamp(speed / 50, 0, 1);
    const targetScale = PX_PER_M * lerp(1.0, 0.72, speedT) * this.zoom * (this.mode === "top" ? 1 : FOLLOW_ZOOM);

    // Where to centre relative to the car. TOP view: a velocity look-ahead pushes the car toward the
    // trailing edge so you see where you're going. FOLLOW view: a CONSTANT offset ahead along the car's
    // heading, so the car sits low with the road ahead -- steady even at a standstill (velocity is
    // undefined at rest, and heading-based keeps it planted through a drift/reverse).
    let desiredLeadX, desiredLeadY;
    if (this.mode !== "top") {
      desiredLeadX = Math.cos(this._chaseDir) * FOLLOW_AHEAD; // chase dir set in the orientation step above
      desiredLeadY = Math.sin(this._chaseDir) * FOLLOW_AHEAD;
    } else {
      const leadT = clamp(speed / LEAD_SPEED, 0, 1);
      const vlen = Math.max(speed, 0.001);
      const halfW = this.viewW / 2 / targetScale;
      const halfH = this.viewH / 2 / targetScale;
      desiredLeadX = (vehicle.vx / vlen) * halfW * LEAD_FRAC * leadT;
      desiredLeadY = (vehicle.vy / vlen) * halfH * LEAD_FRAC * leadT;
    }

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
}
