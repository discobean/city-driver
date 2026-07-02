// Minimal renderer for the physics test bed: an infinite reference grid, a box
// car, skid marks, and a velocity vector to make slip/drift visible.

import { GRID } from "./config.js";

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
      // crest brightness tracks height (3 cm -> subtle, 12 cm -> bold).
      const crest = Math.min(0.82, 0.22 + b.H * 4.8);
      const g = ctx.createLinearGradient(-L, 0, L, 0);
      g.addColorStop(0.0, "rgba(120,128,138,0)");
      g.addColorStop(0.5, `rgba(206,210,218,${crest})`);
      g.addColorStop(1.0, "rgba(120,128,138,0)");
      ctx.fillStyle = g;
      ctx.fillRect(-L, -W, 2 * L, 2 * W);
      // Yellow crest stripe (also height-scaled), the "aim here" line.
      ctx.fillStyle = `rgba(245,225,120,${Math.min(0.9, 0.35 + b.H * 4)})`;
      ctx.fillRect(-0.07, -W, 0.14, 2 * W);
      ctx.restore();
    }
  }

  // Skid marks (a list of {x1,y1,x2,y2,a}); above the ground, below every car.
  drawSkids(ctx, camera, skids) {
    this._drawSkids(ctx, skids, camera.viewBounds());
  }

  // The owner's car + its debug overlays -- drawn LAST so it sits on top of the
  // skids and of every remote car.
  drawCar(ctx, vehicle, showForces = false, showVelocity = true, bodyColor = null) {
    if (showVelocity) this._drawVelocity(ctx, vehicle);
    this._drawVehicle(ctx, vehicle, showForces, bodyColor);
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
  _drawVehicle(ctx, v, showForces = false, bodyColor = null) {
    const cfg = v.cfg;
    const len = cfg.cgToFront + cfg.cgToRear;
    const wid = cfg.halfWidth * 2;

    ctx.save();
    ctx.translate(v.x, v.y);

    // Shadow
    ctx.save();
    ctx.translate(0.3, 0.3);
    ctx.rotate(v.heading);
    ctx.fillStyle = COLORS.carShadow;
    this._rect(ctx, -cfg.cgToRear, -cfg.halfWidth, len, wid, 0.6);
    ctx.fill();
    ctx.restore();

    ctx.rotate(v.heading);

    // Wheels: each at its own steer angle (Ackermann) + its own tyre size
    // (front/rear can differ), tinted when slipping.
    const wW = 0.5;
    // Each wheel from the vehicle's compiled layout (works for any axle count).
    const wheelDraw = v.layout.wheels.map((lw) => [lw.pos[0], lw.pos[1], v.wheels[lw.index]]);
    for (const [px, py, w] of wheelDraw) {
      ctx.fillStyle = this._wheelColor(w ? w.spin : 0);
      this._wheel(ctx, px, py, (w ? w.radius : 0.32) * 2.0, wW, w ? w.steer : 0);
    }

    // Body box -- the local car's network colour when in multiplayer, else red.
    ctx.fillStyle = bodyColor || COLORS.carBody;
    this._rect(ctx, -cfg.cgToRear, -cfg.halfWidth, len, wid, 0.7);
    ctx.fill();

    // Nose marker so heading is obvious
    ctx.fillStyle = COLORS.carNose;
    this._rect(ctx, cfg.cgToFront - 0.9, -cfg.halfWidth + 0.25, 0.7, wid - 0.5, 0.2);
    ctx.fill();

    // Per-wheel force vectors (still in the car-rotated frame).
    if (showForces) {
      const SCALE = 0.0013; // metres of arrow per newton
      for (const [px, py, w] of wheelDraw) {
        if (!w) continue;
        const cd = Math.cos(w.steer);
        const sd = Math.sin(w.steer);
        // longitudinal (drive/brake) force along the wheel heading
        this._forceArrow(ctx, px, py, w.fLong * cd * SCALE, w.fLong * sd * SCALE, COLORS.forceLong);
        // lateral (cornering) force perpendicular to the wheel
        this._forceArrow(ctx, px, py, -w.fLat * sd * SCALE, w.fLat * cd * SCALE, COLORS.forceLat);
      }
    }

    ctx.restore();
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

  _wheel(ctx, x, y, len, w, angle) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(angle);
    this._rect(ctx, -len / 2, -w / 2, len, w, 0.18);
    ctx.fill();
    ctx.restore();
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
