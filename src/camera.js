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
const GARAGE_ZOOM_MAX = 20; // the garage's push-in cap; its framing is already the car's (GARAGE_FILL), so
//                             the wheel just scales that and a plain multiplier is the honest limit.
// On track the push-in limit is NOT a multiplier -- see TRACK_FILL. It can't be: top mode applies the zoom
// at 1x and the chase cams at FOLLOW_ZOOM, so any one number is either short of the car in top or well
// inside it in chase (20 used to put the chase eye through the bodywork, framing the rear wheels).

// Closest approach, framed by the CAR rather than a magic multiplier: at full push-in the car's own length
// spans this fraction of the viewport WIDTH -- i.e. you zoom in until its ends are the frame, and no
// further. Same limit in every non-garage mode, and it scales per car (a Veyron stops further out than a
// kei car). Just under 1 so the near end stays off the near plane: at full width the eye sits ~at the
// bumper, and there'd be nothing left to draw.
const TRACK_FILL = 0.9;

// Look-ahead: at full lead the car sits this fraction of the visible half-view
// off-centre, toward the trailing edge, so you see more of where you're going.
const LEAD_FRAC = 0.3;
const LEAD_SPEED = 22; // m/s (~80 km/h) at which the look-ahead saturates

// Tilt (elevation of the camera above the ground). TOPDOWN = straight down, the
// only value Tier 1 uses; the projection math below already foreshortens the
// ground and lifts height as tilt drops, so Tier 2 just needs to drive viewTilt
// between TILT_MIN (a ground-level "hero" angle) and TOPDOWN via a vertical drag.
const TILT_TOPDOWN = Math.PI / 2;
const TILT_MIN = 0.05; // ~3 deg above the ground -- a ground-level "on the tarmac" view. Matches the
//                        garage floor: the eye is at dist*sin(tilt), so this just puts it near z=0
//                        rather than through it; the fog is the horizon, so there's nothing to clip.

// Follow ("chase") camera: a low view that swings BEHIND the car and looks the way it's pointing, so
// you drive into the screen. It just auto-drives the same orbit yaw + tilt the manual view uses, eased
// so the swing is smooth (and never whips around during a spin). Heading-based, not raw-velocity-based:
// that keeps the car planted "up the screen" through a drift or reverse (velocity-following would spin
// the view to wherever you're sliding). The car's forward maps to screen-up when yaw = -PI/2 - heading.
const CHASE_TILT = Math.PI / 6; // 30 deg above the ground -- the chase/velocity default (user-chosen); the
//                          GL renderer's depth fog softens the far ground toward the perspective horizon
const FOLLOW_TAU = 0.22; // s -- how gently the chase view chases the heading
const MANUAL_TAU = 0.06; // s -- top-view eases to the user's orbit/tilt near-instantly
const FOLLOW_ZOOM = 10; // pull the car closer than the top view -- the chase/velocity default zoom (10x, user-chosen)
// Chase framing: the car sits LOW in the frame with the road ahead filling the upper part -- but the
// orbit PIVOT stays exactly on the car (camera.x/y = the car). We get the low framing from a screen-space
// vertical shift (frameOffsetY -> the renderer's setViewOffset), NOT by moving the look-at ahead of the
// car (which is what made a right-drag orbit swing around a point out in front of the car). 0 = centred;
// this pushes the car ~1/3 below centre. Sign/lift are cosmetic and verified in the preview.
const CHASE_FRAME_OFFSET = 0.34;
const VEL_MIN = 1.5; // m/s -- below this the velocity direction is just noise, so the velocity cam holds heading

// Garage: a static "showroom" view. The camera holds a fixed azimuth (side-on by default) and a low
// tilt; instead of orbiting, the CAR is spun in place (main.js writes vehicle.heading on a drag), so
// the camera never moves around the car. A vertical drag raises/lowers the eye between side-on and a
// high 3/4 angle. Centred exactly on the car, no look-ahead, a fixed framing zoom (car is at rest).
const GARAGE_AZ = 0; // fixed camera azimuth; the car's heading (user-spun) decides which face we see
const GARAGE_TILT = 0.22; // ~13 deg above the ground -- low side profile, just enough to see the roof
const GARAGE_TILT_MIN = 0.05; // stay above the ground plane (below this there's nothing to look at)
const GARAGE_FILL = 0.6; // the car spans this fraction of the viewport WIDTH -- frame by car size, not a
//                          fixed zoom, so it fills the same regardless of window aspect (wheel-zoom scales it)

// Cockpit ("driver's eye") view: the eye sits at the car cfg's cockpit point (driver's head) and is
// WELDED to the body -- yaw, slides, spins, roll/pitch and jumps all read as the world moving past a
// rock-steady car. The state below is the user's saved adjustments; the car's own cockpit point
// (cockpitFwd/Up/Side/Seats) lives in the vehicle cfg and the GL renderer combines the two per frame.
const COCKPIT_FOV = 70; // default vertical FOV (deg) -- wider than the chase cam's 55: a head inside
//                         the car needs a wide lens to see any road, like a real windscreen does.

// Camera modes: overhead, chase-behind-heading (car's facing), chase-behind-velocity (travel direction),
// cockpit (inside the car at the driver's head).
// "garage" is a separate showroom mode, entered/left explicitly (not part of the B-key cycle).
const MODES = ["top", "follow", "velocity", "cockpit"];

export class Camera {
  constructor() {
    this.x = 0; // world-space center (m)
    this.y = 0;
    this.scale = PX_PER_M; // pixels per meter (effective zoom)
    this.zoom = 1; // user zoom multiplier (mouse wheel), on top of the speed auto-zoom
    this._zoomMax = GARAGE_ZOOM_MAX; // push-in cap; update() re-solves it each frame for the live mode
    //                                  (on track it's framed by the car -- TRACK_FILL). Seeded with the
    //                                  garage's plain cap so a wheel event before the first update is sane.
    this.viewW = 1;
    this.viewH = 1;
    this._leadX = 0; // smoothed look-ahead offset (m), eased so turns swing gently
    this._leadY = 0;
    this._initialized = false;

    // View orientation. viewRot/viewTilt are the LIVE (eased) values the projection uses; in top mode
    // they ease toward the user's manual orbit/tilt (_manualRot/_manualTilt), in follow mode toward the
    // chase target derived from the car's heading. Default top-down + no orbit = the legacy view.
    this.mode = "velocity"; // "top" | "follow" | "velocity" -- default to the velocity chase cam
    this.viewRot = 0; // orbit yaw (rad); 0 = north-up, matching the legacy view
    this.viewTilt = TILT_TOPDOWN; // Tier 1 locks this straight-down
    this._manualRot = 0; // user's orbit yaw (right-drag), the top-mode target
    this._manualTilt = TILT_TOPDOWN; // user's tilt, the top-mode target
    this._chaseTilt = CHASE_TILT; // fixed chase angle (a right-drag grabs the view into top mode instead)
    this._chaseDir = 0; // the direction the chase cam looks (heading or velocity), reused by the offset
    this.frameOffsetY = 0; // normalized vertical screen shift of the pivot (0 = centred). Chase cams push
                           // the car low in frame WITHOUT moving the orbit pivot off the car; the renderer
                           // turns this into a setViewOffset. Kept three.js-free: pure normalized intent.
    this._grabOffsetY = 0; // frame offset captured when a chase view is grabbed into top, held so the car
                           // keeps its exact on-screen spot instead of jumping to centre on the grab.
    this._grabbed = false; // true while top mode was entered by grabbing a chase cam (right-drag): it
                           // then holds the grabbed scale + framing instead of the usual overhead ones.

    // Cockpit view: which seat you're in ("L"/"C"/"R") plus the user's saved strafe (dx forward,
    // dy right, dz up -- metres in the CAR's frame), aim (yaw right / pitch up, rad) and lens (fov,
    // deg). Pure intent: the cockpit panel (main.js) owns + persists it per car; the GL renderer adds
    // it to the car cfg's cockpit point each frame. Mutated in place so the renderer always sees live.
    this.cockpit = { seat: "R", dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, fov: COCKPIT_FOV };
    this.overview = false; // track-map overview ("O"): the frame loop fits x/y/scale to the whole
    //                        circuit, and this flag tells the renderer to honour that fit even in
    //                        cockpit mode (whose eye otherwise ignores x/y/scale entirely).
  }

  // The car's overall length (m), the yardstick both the garage framing and the push-in limit measure by.
  _carLen(vehicle) {
    return (vehicle.cfg && vehicle.cfg.cgToFront + vehicle.cfg.cgToRear) || 4.4;
  }

  // Multiply the manual zoom (factor > 1 zooms in), clamped to a sane range. The push-in end is _zoomMax,
  // which update() sets for the live mode/window/car (see TRACK_FILL).
  zoomBy(factor) {
    this.zoom = clamp(this.zoom * factor, ZOOM_MIN, this._zoomMax);
  }

  // Grabbing the view (right-drag) always orbits in TOP mode. If you grab while in a chase cam, the
  // FIRST drag SWITCHES to top by FREEZING the current view exactly -- same yaw, same tilt, same zoom,
  // same framing -- then lets you orbit from there and keep driving. Nothing jumps: the seeded angle
  // is the live one, the zoom bump cancels the chase cam's FOLLOW_ZOOM so the on-screen scale is
  // unchanged, and update() holds the current look-ahead offset (see _grabbed) so the car stays put.
  // The VIEW button cycles back to follow/velocity, which undoes the zoom bump (see _leaveGrab).
  _grabToTop() {
    if (this.mode === "top") return;
    this.mode = "top";
    this._manualRot = this.viewRot;   // exact current yaw -- no spin-back
    this._manualTilt = this.viewTilt; // exact current tilt -- no lift
    this._grabOffsetY = this.frameOffsetY; // hold the chase framing so the car doesn't jump to centre
    this.zoom *= FOLLOW_ZOOM;          // chase sat FOLLOW_ZOOM closer; cancel it so the scale is unchanged
    this._zoomMax *= FOLLOW_ZOOM;      // the push-in limit is a SCALE, so it rides the same bump -- else a
    //                                    wheel notch landing before the next update() would clamp the
    //                                    just-bumped zoom against the chase cap and yank the view out 10x
    this._grabbed = true;
  }

  // Leaving a grabbed top view (VIEW button -> a chase cam): undo the zoom bump so the chase scale is
  // the same as before you grabbed. No-op for a top view entered normally (the button), which never bumped.
  _leaveGrab() {
    if (!this._grabbed) return;
    this.zoom /= FOLLOW_ZOOM;
    this._zoomMax /= FOLLOW_ZOOM; // stays with the zoom it caps (see _grabToTop)
    this._grabbed = false;
  }

  // Orbit the view around the car by dRad (right-mouse horizontal drag).
  orbitBy(dRad) {
    this._grabToTop();
    this._manualRot += dRad;
  }

  // Tilt the camera (right-mouse vertical drag): drives the overhead tilt. Clamp floor is the lower of
  // TILT_MIN and the current angle, so a view grabbed from a low chase angle isn't yanked upright.
  tiltBy(dRad) {
    this._grabToTop();
    const floor = Math.min(TILT_MIN, this._manualTilt);
    this._manualTilt = clamp(this._manualTilt + dRad, floor, TILT_TOPDOWN);
  }

  // Snap back to defaults (double right-click) -- a get-un-lost. Resets both the manual overhead view
  // and the chase angle.
  resetView() {
    this._manualRot = 0;
    this._manualTilt = TILT_TOPDOWN;
    this._chaseTilt = CHASE_TILT;
  }

  // Enter the garage showroom view: fixed side-on azimuth + low tilt, centred on the (static) car.
  // Snap straight to the pose (no ease from the track view) by clearing _initialized.
  enterGarage() {
    this._leaveGrab();
    this.mode = "garage";
    this._manualTilt = GARAGE_TILT;
    this.zoom = 1; // drop any track zoom so the framing is consistent every time
    this._initialized = false;
  }

  // Garage vertical drag: raise/lower the eye between the low side profile and straight-down. Unlike
  // tiltBy() this does NOT grab into top mode -- it just moves the garage tilt the projection reads.
  garageTilt(dRad) {
    this._manualTilt = clamp(this._manualTilt + dRad, GARAGE_TILT_MIN, TILT_TOPDOWN);
  }

  // Camera mode: "top" (overhead / manual orbit), "follow" (chase behind heading), "velocity" (chase
  // behind the travel direction). toggleMode cycles through them.
  setMode(m) { const next = MODES.includes(m) ? m : "top"; if (next !== "top") this._leaveGrab(); this.mode = next; }
  toggleMode() { const next = MODES[(MODES.indexOf(this.mode) + 1) % MODES.length]; if (next !== "top") this._leaveGrab(); this.mode = next; return this.mode; }

  resize(w, h) {
    this.viewW = w;
    this.viewH = h;
  }

  update(dt, vehicle) {
    // --- View orientation: ease live yaw/tilt toward this mode's target ---
    // top    -> the user's manual orbit/tilt (near-instant)
    // follow -> low chase tilt + a yaw that puts the car's heading up the screen (gently, so a spin
    //           doesn't whip the view). Both feed the SAME projection the 2D overlay shares.
    let targetRot, targetTilt, targetOffsetY, tau;
    if (this.mode === "garage") {
      // Showroom: fixed azimuth, tilt from the vertical drag; the car spins, the camera doesn't orbit.
      targetRot = GARAGE_AZ;
      targetTilt = this._manualTilt;
      targetOffsetY = 0; // centred on the (static) car
      tau = MANUAL_TAU;
    } else if (this.mode === "top") {
      targetRot = this._manualRot;
      targetTilt = this._manualTilt;
      // A normal top view centres the car; a top view GRABBED from a chase cam holds that chase framing.
      targetOffsetY = this._grabbed ? this._grabOffsetY : 0;
      tau = MANUAL_TAU;
    } else {
      // follow = look where the car POINTS; velocity = look where it's MOVING (heading below a crawl,
      // where the velocity direction is just noise). The rot easing smooths the swing either way.
      // cockpit rides this branch too: its projection ignores rot/tilt (the GL renderer builds the eye
      // straight from the car pose), but easing them toward the heading keeps the state sane so cycling
      // OUT of the cockpit lands on a view already facing the way you were driving, with no whip.
      this._chaseDir = (this.mode === "velocity" && vehicle.speed > VEL_MIN)
        ? Math.atan2(vehicle.vy, vehicle.vx)
        : vehicle.heading;
      targetRot = -Math.PI / 2 - this._chaseDir; // that direction -> up the screen
      targetTilt = this._chaseTilt; // fixed chase angle
      // Car low in frame, road ahead -- pivot still ON the car. The cockpit is centred (no shift).
      targetOffsetY = this.mode === "cockpit" ? 0 : CHASE_FRAME_OFFSET;
      tau = FOLLOW_TAU;
    }
    if (!this._initialized) {
      this.viewRot = targetRot;
      this.viewTilt = targetTilt;
      this.frameOffsetY = targetOffsetY;
    } else {
      const ok = 1 - Math.exp(-dt / tau);
      this.viewRot += shortestDelta(this.viewRot, targetRot) * ok;
      this.viewTilt = lerp(this.viewTilt, targetTilt, ok);
      this.frameOffsetY = lerp(this.frameOffsetY, targetOffsetY, ok);
    }
    const speed = vehicle.speed; // m/s

    // Zoom out a little as speed climbs for a better sense of pace, then apply
    // the user's manual (mouse-wheel) zoom on top. The chase view sits closer.
    const speedT = clamp(speed / 50, 0, 1);
    let targetScale;
    if (this.mode === "garage") {
      // Frame by the car's own length so it fills GARAGE_FILL of the width at any window aspect.
      this._zoomMax = GARAGE_ZOOM_MAX;
      targetScale = ((this.viewW * GARAGE_FILL) / this._carLen(vehicle)) * this.zoom;
    } else {
      const zoomFactor = this.mode === "top" ? 1 : FOLLOW_ZOOM;
      const perZoom = PX_PER_M * lerp(1.0, 0.72, speedT) * zoomFactor; // scale per unit of manual zoom
      // Push-in stops when the car's ends are the frame (TRACK_FILL). Back-solve that limit into the
      // MANUAL zoom and clamp THERE rather than clamping targetScale: clamping the scale would let the
      // wheel keep winding this.zoom up past the limit, and you'd then scroll back a long dead stretch
      // before the view moved. Speed widens the limit (the speed zoom-out already pulled the car in).
      this._zoomMax = (this.viewW * TRACK_FILL) / this._carLen(vehicle) / perZoom;
      // The cap outranks the pull-back floor: on a viewport too narrow to hold the car even at ZOOM_MIN
      // the two bounds cross, and the car -- not a zoom preference -- is what has to fit.
      this.zoom = clamp(this.zoom, Math.min(ZOOM_MIN, this._zoomMax), this._zoomMax);
      targetScale = perZoom * this.zoom;
    }

    // Where to centre relative to the car. TOP view: a velocity look-ahead pushes the car toward the
    // trailing edge so you see where you're going. CHASE views: the pivot sits EXACTLY on the car (no
    // ahead-lead) so a right-drag orbits around the car, not a point in front of it; the car's low-in-frame
    // "road ahead" look comes from frameOffsetY (a screen-space shift) instead.
    let desiredLeadX, desiredLeadY;
    if (this.mode === "garage") {
      desiredLeadX = 0; // centre exactly on the (static) car
      desiredLeadY = 0;
    } else if (this.mode !== "top") {
      desiredLeadX = 0; // pivot on the car; framing handled by frameOffsetY
      desiredLeadY = 0;
    } else if (this._grabbed) {
      desiredLeadX = this._leadX; // grabbed from a chase cam: hold the framing captured at grab, so the
      desiredLeadY = this._leadY; // car keeps its exact on-screen position instead of sliding to the top look-ahead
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
