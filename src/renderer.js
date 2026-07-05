// Minimal renderer for the physics test bed: an infinite reference grid, a box
// car, skid marks, and a velocity vector to make slip/drift visible.

import { GRID, OBLIQUE_SKEW } from "./config.js";

// Oblique-projection skew: a point at world height z draws displaced by SKEW*z
// (metres per metre of height) -- the pseudo-3D "camera slant" that lets a
// near-top-down view read height. Up-left, opposite the shadow's sun (which
// falls down-right). This is the STRAIGHT-DOWN default; the live view passes in
// its own orbited/tilted skew (see Camera.heightSkew) so the box leans a fixed
// way on screen at any orbit angle. Kept as the default here so the render
// oracle (which calls carDrawGeometry with no view) matches the top-down look.
const SKEW_X = OBLIQUE_SKEW.x;
const SKEW_Y = OBLIQUE_SKEW.y;
const DEFAULT_SKEW = [SKEW_X, SKEW_Y];

const COLORS = {
  ground: "#363b42",
  gridMinor: "rgba(255,255,255,0.05)",
  gridMajor: "rgba(255,255,255,0.11)",
  axisX: "rgba(232,120,120,0.35)",
  axisY: "rgba(120,200,140,0.35)",
  skid: "rgba(18,16,14,0.55)",
  carBody: "#d23b3b",
  carNose: "#f0e3a0",
  carShadow: "rgba(0,0,0,0.30)",
  wheel: "#15171b",
  velVector: "rgba(90,220,140,0.95)",
  forceLat: "#46d6ff", // lateral (cornering) force -- cyan
  forceLong: "#ffce4a", // longitudinal (drive/brake) force -- amber
};

// Pure draw geometry for one vehicle -- every drawn height goes through ONE
// projection (the body's), so the box and the wheels share a single ground
// datum and a single roll/pitch rotation.
//
// P(bx, by, bz): body point (bx forward, by left, bz up-from-ground-at-rest)
// -> drawn world xy. Pitch (+nose up), then roll (+left side up), then yaw to
// world; the oblique skew displaces by the point's world height. Rotation
// pivot = the FLOOR plane, not the CG: in the physics, roll/pitch only
// redistribute corner HEIGHTS -- the body's plan position never shifts.
// Pivoting at CG height made the floor swing sideways off the wheels as the
// car leaned (worst on tall vehicles); pivoting at the floor tilts the box
// from the ground up, floor glued over the wheelbase, roof leaning out --
// which is exactly what the model's corner heights describe.
//
// Wheels ride the SAME projection: each hub hangs below its body attach
// station by the physical suspension stroke (chassis.strokeZ, bounded by the
// bump/droop stops). No per-wheel road reference, no second height datum --
// so at ANY attitude or terrain the drawn wheel stays within real suspension
// travel of its corner of the box. (The old form skewed each wheel against
// the road sample under it while the body used the mean road height; over a
// ramp lip the two references differ by metres and the wheels visibly tore
// away from the body.)
//
// `skew` is the world-space displacement added per metre of height (the view's
// height projection); it defaults to the straight-down slant so the oracle and
// any no-view caller reproduce the legacy geometry exactly.
//
// Exported for tools/render-oracle.mjs, which gates that invariant.
export function carDrawGeometry(v, skew = DEFAULT_SKEW) {
  const cfg = v.cfg;
  const ch = v.chassis;
  const roll = v.rollAngle, pitch = v.pitchAngle;
  const lift = ch.heightAboveGround || 0;
  const cosH = Math.cos(v.heading), sinH = Math.sin(v.heading);
  // Box proportions from the CG height (data-driven: a bus is tall, a car low).
  const zRoof = 2.4 * cfg.cgHeight;   // roof line
  const zClear = 0.35 * cfg.cgHeight; // floor pan / ground clearance
  const hRot = zClear; // rotation pivot at the floor plane (see note above)
  const cph = Math.cos(roll), sph = Math.sin(roll);
  const cth = Math.cos(pitch), sth = Math.sin(pitch);
  const P = (bx, by, bz) => {
    const pz = bz - hRot;
    const x1 = bx * cth - pz * sth;
    const z1 = bx * sth + pz * cth;
    const y2 = by * cph - z1 * sph;
    const z2 = by * sph + z1 * cph;
    const wz = hRot + lift + z2;
    return [v.x + cosH * x1 - sinH * y2 + skew[0] * wz, v.y + sinH * x1 + cosH * y2 + skew[1] * wz];
  };
  const wheels = v.layout.wheels.map((lw) => {
    const w = v.wheels[lw.index];
    const r = w ? w.radius : 0.32;
    const stroke = ch.strokeZ ? ch.strokeZ(lw.index) || 0 : 0; // + = extension
    const bz = r - stroke; // hub-centre height (body frame): centre sits a radius up, dropped by stroke
    // Tyre carcass geometry for the 3D wheel (baseline, render-only). `.pos`/`.r`
    // are left exactly as before so the render-oracle's hub check is unchanged.
    const ty = v.tyres ? v.tyres[lw.index] : null;
    const width = ty ? ty.width : 0.225;
    const rimR = ty ? ty.rimRadius : Math.max(0.05, r - 0.225 * 0.45);
    return {
      pos: P(lw.pos[0], lw.pos[1], bz), r, w,
      bx: lw.pos[0], by: lw.pos[1], bz, width, rimR, steer: w ? w.steer : 0,
    };
  });
  return { P, wheels, lift, zClear, zRoof };
}

export class Renderer {
  // Rendering is split into explicit layers so main.js can interleave the
  // multiplayer layers at the right depth. Global paint order (bottom -> top):
  //   ground/grid/track  <  all skids  <  remote cars  <  the owner's car
  // (In single player only the first, third-as-nothing and last are used.)

  // Bottom layer: solid ground, the reference grid, and the circuit asphalt.
  drawGround(ctx, camera, track = null) {
    const view = camera.viewBounds();
    ctx.fillStyle = COLORS.ground;
    ctx.fillRect(view.left, view.top, view.right - view.left, view.bottom - view.top);
    this._drawGrid(ctx, view);
    if (track) this._drawTrack(ctx, track); // real circuit asphalt under the skid marks
  }

  // Terrain height features (the speed bumps) -- drawn on the ground, under the
  // skids and cars. Each strip is a raised band whose crest brightens with height
  // (taller = lighter + a stronger yellow crest line), so the driver can aim and
  // read the relative heights. A no-op for terrains with nothing to show.
  drawTerrain(ctx, terrain) {
    const bumps = terrain?.visualBumps;
    if (!bumps || !bumps.length) return;
    for (const b of bumps) {
      const L = b.halfLen, W = b.halfWidth;
      ctx.save();
      ctx.translate(b.cx, b.cy);
      ctx.rotate(Math.atan2(b.dy, b.dx)); // local +x = along travel, crest at x=0
      // Raised band: fades in from the ground at the flanks, brightest at the crest;
      // crest brightness tracks height (3 cm -> subtle, 12 cm -> bold). A ramp's
      // DROP side (face='down') is shaded dark (a face in shadow) and its climb is
      // lightened, so the launch face, the lip, and the drop read distinctly
      // instead of saturating to one flat band; plain bumps have no `face`.
      const crest = Math.min(0.82, 0.22 + b.H * 4.8);
      const down = b.face === "down";
      const light = down ? "70,76,86" : b.face === "up" ? "220,224,232" : "206,210,218";
      const g = ctx.createLinearGradient(-L, 0, L, 0);
      g.addColorStop(0.0, "rgba(120,128,138,0)");
      g.addColorStop(0.5, `rgba(${light},${down ? Math.min(0.7, 0.3 + b.H * 3) : crest})`);
      g.addColorStop(1.0, "rgba(120,128,138,0)");
      ctx.fillStyle = g;
      ctx.fillRect(-L, -W, 2 * L, 2 * W);
      // Yellow line: a bold "launch here" bar at the lip, a thin crest line on a
      // plain bump, nothing on the ramp's climb/drop bands (they're not aim lines).
      if (b.face === "lip") {
        ctx.fillStyle = "rgba(255,214,90,0.95)";
        ctx.fillRect(-0.14, -W, 0.28, 2 * W);
      } else if (!b.face) {
        ctx.fillStyle = `rgba(245,225,120,${Math.min(0.9, 0.35 + b.H * 4)})`;
        ctx.fillRect(-0.07, -W, 0.14, 2 * W);
      }
      ctx.restore();
    }
  }

  // Skid marks (a list of {x1,y1,x2,y2,a}); above the ground, below every car.
  drawSkids(ctx, camera, skids) {
    this._drawSkids(ctx, skids, camera.viewBounds());
  }

  // The owner's car + its debug overlays -- drawn LAST so it sits on top of the
  // skids and of every remote car. `skew` is the live view's world-space
  // height projection (Camera.heightSkew); omit it for the straight-down look.
  drawCar(ctx, vehicle, showForces = false, showVelocity = true, bodyColor = null, view = null) {
    const skew = view?.skew || DEFAULT_SKEW;
    if (showVelocity) this._drawVelocity(ctx, vehicle);
    this._drawVehicle(ctx, vehicle, showForces, bodyColor, skew);
  }

  // ---- real circuit (baked from OpenStreetMap, in world metres) -----------
  // Each way is a polyline of [x, y] metre points; stroke it at the track's
  // asphalt width so the circuit appears at true 1:1 scale alongside the car.
  _drawTrack(ctx, track) {
    const dflt = track.width || 12;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";

    // Two passes per way: a soft light halo (kerb/run-off hint) then the asphalt.
    for (const pass of [
      { extra: 1.6, color: "rgba(255,255,255,0.05)" },
      { extra: 0, color: "#23252a" },
    ]) {
      for (const way of track.ways) {
        const pts = way.points;
        if (pts.length < 2) continue;
        ctx.strokeStyle = pass.color;
        ctx.lineWidth = (way.w || dflt) + pass.extra;
        ctx.beginPath();
        ctx.moveTo(pts[0][0], pts[0][1]);
        for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
        ctx.stroke();
      }
    }

    // Dashed centre reference line -- the "where to drive" hint.
    ctx.save();
    ctx.setLineDash([3, 4]);
    ctx.lineWidth = 0.3;
    ctx.strokeStyle = "rgba(245,225,120,0.30)";
    for (const way of track.ways) {
      const pts = way.points;
      if (pts.length < 2) continue;
      ctx.beginPath();
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
      ctx.stroke();
    }
    ctx.restore();
  }

  // ---- reference grid -----------------------------------------------------
  _drawGrid(ctx, view) {
    const { minor, major } = GRID;

    const startX = Math.floor(view.left / minor) * minor;
    const startY = Math.floor(view.top / minor) * minor;

    // Minor lines
    ctx.lineWidth = 0.05;
    ctx.strokeStyle = COLORS.gridMinor;
    ctx.beginPath();
    for (let x = startX; x <= view.right; x += minor) {
      if (Math.round(x) % major === 0) continue; // drawn as major below
      ctx.moveTo(x, view.top);
      ctx.lineTo(x, view.bottom);
    }
    for (let y = startY; y <= view.bottom; y += minor) {
      if (Math.round(y) % major === 0) continue;
      ctx.moveTo(view.left, y);
      ctx.lineTo(view.right, y);
    }
    ctx.stroke();

    // Major lines
    ctx.lineWidth = 0.1;
    ctx.strokeStyle = COLORS.gridMajor;
    ctx.beginPath();
    for (let x = Math.ceil(view.left / major) * major; x <= view.right; x += major) {
      ctx.moveTo(x, view.top);
      ctx.lineTo(x, view.bottom);
    }
    for (let y = Math.ceil(view.top / major) * major; y <= view.bottom; y += major) {
      ctx.moveTo(view.left, y);
      ctx.lineTo(view.right, y);
    }
    ctx.stroke();

    // Origin axes (a fixed reference point on the plane)
    if (view.left <= 0 && view.right >= 0) {
      ctx.strokeStyle = COLORS.axisY;
      ctx.lineWidth = 0.12;
      ctx.beginPath();
      ctx.moveTo(0, view.top);
      ctx.lineTo(0, view.bottom);
      ctx.stroke();
    }
    if (view.top <= 0 && view.bottom >= 0) {
      ctx.strokeStyle = COLORS.axisX;
      ctx.lineWidth = 0.12;
      ctx.beginPath();
      ctx.moveTo(view.left, 0);
      ctx.lineTo(view.right, 0);
      ctx.stroke();
    }
  }

  // ---- skid marks ---------------------------------------------------------
  _drawSkids(ctx, skids, view) {
    if (!skids.length) return;
    ctx.lineCap = "round";
    ctx.lineWidth = 0.34;
    for (const s of skids) {
      if (s.x1 < view.left && s.x2 < view.left) continue;
      if (s.x1 > view.right && s.x2 > view.right) continue;
      if (s.y1 < view.top && s.y2 < view.top) continue;
      if (s.y1 > view.bottom && s.y2 > view.bottom) continue;
      ctx.strokeStyle = `rgba(18,16,14,${0.55 * s.a})`;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
    }
  }

  // ---- velocity vector (slip is the gap between this and the car heading) --
  _drawVelocity(ctx, v) {
    const speed = v.speed;
    if (speed < 1) return;
    const len = Math.min(speed * 0.35, 16);
    const nx = v.vx / speed;
    const ny = v.vy / speed;
    ctx.strokeStyle = COLORS.velVector;
    ctx.lineWidth = 0.18;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(v.x, v.y);
    ctx.lineTo(v.x + nx * len, v.y + ny * len);
    ctx.stroke();
    // arrow head
    const ax = v.x + nx * len;
    const ay = v.y + ny * len;
    const a = Math.atan2(ny, nx);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax - Math.cos(a - 0.4) * 0.9, ay - Math.sin(a - 0.4) * 0.9);
    ctx.moveTo(ax, ay);
    ctx.lineTo(ax - Math.cos(a + 0.4) * 0.9, ay - Math.sin(a + 0.4) * 0.9);
    ctx.stroke();
  }

  // ---- car as a box -------------------------------------------------------
  // The car as a 3D BOX seen from above, oblique-projected: a point at world
  // height z draws displaced by SKEW*z (a fixed world direction -- the "camera
  // slant"), so body roll/pitch/lift are visible even with a straight-down
  // camera. The ground shadow stays at the true footprint: the gap between
  // shadow and box IS the height cue when the car leaves the ground (jumps),
  // and the box visibly leans with the chassis's roll/pitch every corner.
  // Reads only public chassis state (rollAngle/pitchAngle/heightAboveGround/
  // strokeZ -- all 0 on chassis without vertical state, which reproduces a
  // flat box). Render-only: no physics reads anything here.
  _drawVehicle(ctx, v, showForces = false, bodyColor = null, skew = DEFAULT_SKEW) {
    const cfg = v.cfg;
    const len = cfg.cgToFront + cfg.cgToRear;
    const wid = cfg.halfWidth * 2;
    const { P, wheels, lift, zClear, zRoof } = carDrawGeometry(v, skew);

    // ---- Shadow: the true ground footprint. Sun-consistent: offset grows and
    // the blob fades as the body rises -- the "how high am I" readout.
    const h = Math.max(0, lift);
    ctx.save();
    ctx.translate(v.x + 0.3 * (1 + 1.4 * h), v.y + 0.3 * (1 + 1.4 * h));
    ctx.rotate(v.heading);
    ctx.globalAlpha = 1 / (1 + 1.6 * h);
    ctx.fillStyle = COLORS.carShadow;
    this._rect(ctx, -cfg.cgToRear, -cfg.halfWidth, len, wid, 0.6);
    ctx.fill();
    ctx.restore();

    // ---- Wheels, then the body box on top. Plain fixed paint order -- NO
    // camera-based depth sorting (that's deferred; see the tyre-rendering notes).
    // Correct occlusion of the wheels against the body is a known TODO.
    for (const wd of wheels) this._drawWheel(ctx, P, wd);

    // ---- Body box: 4 side faces painter-sorted by the view slant (the box's own
    // self-occlusion -- near faces last), then the roof, then the nose marker.
    const cosH = Math.cos(v.heading), sinH = Math.sin(v.heading);
    const xF = cfg.cgToFront, xR = -cfg.cgToRear, yL = cfg.halfWidth, yR = -cfg.halfWidth;
    const ring = [ [xF, yL], [xF, yR], [xR, yR], [xR, yL] ]; // FL, FR, RR, RL (plan)
    const bot = ring.map(([bx, by]) => P(bx, by, zClear));
    const top = ring.map(([bx, by]) => P(bx, by, zRoof));
    const base = bodyColor || COLORS.carBody;
    const sides = [
      { q: [bot[0], bot[1], top[1], top[0]], n: [1, 0] },   // front
      { q: [bot[1], bot[2], top[2], top[1]], n: [0, -1] },  // right
      { q: [bot[2], bot[3], top[3], top[2]], n: [-1, 0] },  // rear
      { q: [bot[3], bot[0], top[0], top[3]], n: [0, 1] },   // left
    ];
    for (const s of sides) {
      const nwx = cosH * s.n[0] - sinH * s.n[1];
      const nwy = sinH * s.n[0] + cosH * s.n[1];
      s.depth = nwx * skew[0] + nwy * skew[1]; // >0 faces the slant -> drawn first (hidden)
      s.shade = Math.min(0.55, Math.max(0.06, 0.3 - 0.24 * ((nwx * -0.707) + (nwy * -0.707))));
    }
    sides.sort((a, b) => b.depth - a.depth);
    for (const s of sides) {
      ctx.fillStyle = base; this._quad(ctx, s.q); ctx.fill();
      ctx.fillStyle = `rgba(0,0,0,${s.shade.toFixed(3)})`; this._quad(ctx, s.q); ctx.fill();
    }
    // Roof + nose marker.
    ctx.fillStyle = base; this._quad(ctx, top); ctx.fill();
    ctx.fillStyle = COLORS.carNose;
    this._quad(ctx, [
      P(xF - 0.9, yR + 0.25, zRoof), P(xF - 0.2, yR + 0.25, zRoof),
      P(xF - 0.2, yL - 0.25, zRoof), P(xF - 0.9, yL - 0.25, zRoof),
    ]);
    ctx.fill();

    // ---- Per-wheel force vectors (ground plane, car-rotated frame).
    if (showForces) this._drawForces(ctx, v);
  }

  // Per-wheel tyre-force arrows (ground plane). Public via drawOverlays so the
  // WebGL scene path can reuse them on the transparent 2D overlay.
  _drawForces(ctx, v) {
    ctx.save();
    ctx.translate(v.x, v.y);
    ctx.rotate(v.heading);
    const SCALE = 0.0013; // metres of arrow per newton
    for (const lw of v.layout.wheels) {
      const w = v.wheels[lw.index];
      if (!w) continue;
      const [px, py] = lw.pos;
      const cd = Math.cos(w.steer);
      const sd = Math.sin(w.steer);
      // longitudinal (drive/brake) force along the wheel heading
      this._forceArrow(ctx, px, py, w.fLong * cd * SCALE, w.fLong * sd * SCALE, COLORS.forceLong);
      // lateral (cornering) force perpendicular to the wheel
      this._forceArrow(ctx, px, py, -w.fLat * sd * SCALE, w.fLat * cd * SCALE, COLORS.forceLat);
    }
    ctx.restore();
  }

  // Debug overlays only (no car): velocity vector + per-wheel force arrows.
  // AFFINE path (2D fallback + orthographic GL): drawn in world coords under the caller's ctx.transform.
  drawOverlays(ctx, vehicle, showForces = false, showVelocity = true) {
    if (showVelocity) this._drawVelocity(ctx, vehicle);
    if (showForces) this._drawForces(ctx, vehicle);
  }

  // The same overlays as flat WORLD-space (z=0) shapes, so the perspective path can project each point.
  // { pts: [[wx,wy],...], color, fill }. Keeps the drawing (below) separate from the geometry.
  _overlayShapes(v, showForces, showVelocity) {
    const shapes = [];
    const h = v.heading, cs = Math.cos(h), sn = Math.sin(h);
    const toW = (lx, ly) => [v.x + cs * lx - sn * ly, v.y + sn * lx + cs * ly]; // car-local -> world
    if (showVelocity && v.speed >= 1) {
      const len = Math.min(v.speed * 0.35, 16), nx = v.vx / v.speed, ny = v.vy / v.speed;
      const hx = v.x + nx * len, hy = v.y + ny * len, a = Math.atan2(ny, nx);
      shapes.push({ pts: [[v.x, v.y], [hx, hy]], color: COLORS.velVector });
      shapes.push({ pts: [
        [hx - Math.cos(a - 0.4) * 0.9, hy - Math.sin(a - 0.4) * 0.9], [hx, hy],
        [hx - Math.cos(a + 0.4) * 0.9, hy - Math.sin(a + 0.4) * 0.9]], color: COLORS.velVector });
    }
    if (showForces) {
      const SCALE = 0.0013;
      const arrow = (px, py, dx, dy, color) => { // shaft + filled head, in car-local frame -> world
        const len = Math.hypot(dx, dy);
        if (len < 0.25) return;
        const ex = px + dx, ey = py + dy, a = Math.atan2(dy, dx), hs = 0.5;
        shapes.push({ pts: [toW(px, py), toW(ex, ey)], color });
        shapes.push({ pts: [toW(ex, ey),
          toW(ex - Math.cos(a - 0.45) * hs, ey - Math.sin(a - 0.45) * hs),
          toW(ex - Math.cos(a + 0.45) * hs, ey - Math.sin(a + 0.45) * hs)], color, fill: true });
      };
      for (const lw of v.layout.wheels) {
        const w = v.wheels[lw.index];
        if (!w) continue;
        const [px, py] = lw.pos, cd = Math.cos(w.steer), sd = Math.sin(w.steer);
        arrow(px, py, w.fLong * cd * SCALE, w.fLong * sd * SCALE, COLORS.forceLong);
        arrow(px, py, -w.fLat * sd * SCALE, w.fLat * cd * SCALE, COLORS.forceLat);
      }
    }
    return shapes;
  }

  // PROJECTED path (perspective GL): project every point through `project(wx,wy,wz)->{x,y,visible}` and
  // stroke in screen pixels (no ctx.transform). Any shape with a point behind the near plane is dropped.
  drawOverlaysProjected(ctx, vehicle, showForces, showVelocity, project) {
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const s of this._overlayShapes(vehicle, showForces, showVelocity)) {
      const scr = [];
      let ok = true;
      for (const [wx, wy] of s.pts) {
        const p = project(wx, wy, 0);
        if (!p.visible) { ok = false; break; }
        scr.push(p);
      }
      if (!ok) continue;
      ctx.strokeStyle = s.color; ctx.fillStyle = s.color; ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(scr[0].x, scr[0].y);
      for (let i = 1; i < scr.length; i++) ctx.lineTo(scr[i].x, scr[i].y);
      if (s.fill) { ctx.closePath(); ctx.fill(); } else ctx.stroke();
    }
  }

  _quad(ctx, pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
  }

  _forceArrow(ctx, x, y, dx, dy, color) {
    const len = Math.hypot(dx, dy);
    if (len < 0.25) return; // hide negligible forces
    const ex = x + dx;
    const ey = y + dy;
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 0.16;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(ex, ey);
    ctx.stroke();
    // arrowhead
    const a = Math.atan2(dy, dx);
    const hs = 0.5;
    ctx.beginPath();
    ctx.moveTo(ex, ey);
    ctx.lineTo(ex - Math.cos(a - 0.45) * hs, ey - Math.sin(a - 0.45) * hs);
    ctx.lineTo(ex - Math.cos(a + 0.45) * hs, ey - Math.sin(a + 0.45) * hs);
    ctx.closePath();
    ctx.fill();
  }

  // Dark when gripping, warming to orange as a wheel slips/spins.
  _wheelColor(spin) {
    if (spin < 0.12) return COLORS.wheel;
    const s = Math.min(1, (spin - 0.12) / 0.88);
    const r = Math.round(21 + s * 224);
    const g = Math.round(23 + s * 90);
    const b = Math.round(27 - s * 10);
    return `rgb(${r},${g},${b})`;
  }

  // Alloy grey, warming a touch when the tyre spins (a brake/hub glow hint).
  _rimColor(spin) {
    const s = Math.min(1, spin);
    return `rgb(${Math.round(124 + s * 60)},${Math.round(130 + s * 8)},${Math.round(140 - s * 24)})`;
  }

  // One wheel as a projected tyre CYLINDER + alloy rim. Geometry is built in the
  // body frame (rolling axis at the wheel's steer angle, axle across it) and run
  // through the SAME P as the box, so the wheel stands, leans and tilts with the
  // car. The rubber is a single colour, so far-face + tread band + near-face just
  // fill the cylinder's silhouette (overdraw is invisible, so no camera-dependent
  // face ordering is needed). The alloy rim is drawn CONCENTRIC at the wheel's
  // centre plane -- NOT offset onto whichever sidewall faces the camera. That
  // offset was the bug: it made the shiny disc track the view and read as "aimed
  // at the camera" from either side. A centred rim is symmetric, so the wheel can
  // only ever look like it points where it is actually oriented (round from the
  // side, thin edge-on down the car's length). Nothing here reads the camera.
  _drawWheel(ctx, P, wd) {
    const { bx, by, bz, r, rimR, width, steer, w } = wd;
    const spin = w ? w.spin : 0;
    const rd = [Math.cos(steer), Math.sin(steer)]; // rolling direction (body frame)
    const ax = [-Math.sin(steer), Math.cos(steer)]; // axle direction (body frame)
    const hw = width / 2;
    const N = 16;
    const faceA = [], faceB = [], rim = [];
    for (let i = 0; i < N; i++) {
      const a = (i / N) * Math.PI * 2;
      const cq = Math.cos(a), sq = Math.sin(a);
      const ox = r * cq, gx = rimR * cq, oz = r * sq, gz = rimR * sq;
      faceA.push(P(bx + hw * ax[0] + ox * rd[0], by + hw * ax[1] + ox * rd[1], bz + oz));
      faceB.push(P(bx - hw * ax[0] + ox * rd[0], by - hw * ax[1] + ox * rd[1], bz + oz));
      rim.push(P(bx + gx * rd[0], by + gx * rd[1], bz + gz)); // centre plane (no axle offset)
    }
    // Rubber shell: both sidewalls + the tread band, all one colour -> the union
    // is the projected silhouette (round face-on, a thin sliver edge-on).
    ctx.fillStyle = this._wheelColor(spin);
    this._quad(ctx, faceA); ctx.fill();
    this._quad(ctx, faceB); ctx.fill();
    for (let i = 0; i < N; i++) {
      const j = (i + 1) % N;
      ctx.beginPath();
      ctx.moveTo(faceA[i][0], faceA[i][1]);
      ctx.lineTo(faceA[j][0], faceA[j][1]);
      ctx.lineTo(faceB[j][0], faceB[j][1]);
      ctx.lineTo(faceB[i][0], faceB[i][1]);
      ctx.closePath();
      ctx.fill();
    }
    // Alloy rim + hub, concentric at the centre plane.
    ctx.fillStyle = this._rimColor(spin);
    this._quad(ctx, rim); ctx.fill();
    const c = P(bx, by, bz);
    ctx.fillStyle = "rgba(0,0,0,0.42)";
    ctx.beginPath();
    ctx.arc(c[0], c[1], Math.max(0.04, rimR * 0.34), 0, Math.PI * 2);
    ctx.fill();
  }

  _rect(ctx, x, y, w, h, r) {
    const rr = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rr, y);
    ctx.arcTo(x + w, y, x + w, y + h, rr);
    ctx.arcTo(x + w, y + h, x, y + h, rr);
    ctx.arcTo(x, y + h, x, y, rr);
    ctx.arcTo(x, y, x + w, y, rr);
    ctx.closePath();
  }
}
