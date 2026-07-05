// Debug-overlay drawer for the transparent 2D canvas that sits over the WebGL scene.
//
// The WebGL renderer (src/gl/) draws the whole 3D world; this module draws ONLY the debug vectors (the
// velocity vector + per-wheel tyre-force arrows, plus vertical load bars in world-z) on the 2D canvas
// above it. Because the GL camera is a real PerspectiveCamera, the mapping is projective -- so every
// point (x, y, z) is projected through the GL camera (`project`, from gl.project) and stroked in screen
// pixels, not via a 2D affine.

const COLORS = {
  velVector: "rgba(90,220,140,0.95)",
  forceLat: "#46d6ff", // lateral (cornering) force -- cyan
  forceLong: "#ffce4a", // longitudinal (drive/brake) force -- amber
  forceVert: "#c9a2ff", // vertical tyre load (normal force) -- violet, points UP in world z
};

export class Renderer {
  // Overlays as flat WORLD-space (z=0) shapes { pts: [[wx,wy],...], color, fill }, so the caller can
  // project each point. Keeps the geometry separate from the drawing.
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
      // Vertical tyre LOAD (normal force) as an up-bar from each contact patch -- weight transfer made
      // visible: fronts pump up under braking, outer wheels through a corner, a wheel goes light before it
      // lifts. Real world-z, so it foreshortens correctly under perspective. Scaled so a static corner
      // (~mg/4) stands roughly car-height.
      const SV = 0.0004; // m per newton of vertical load
      const latx = -sn, laty = cs; // car lateral unit (world), for the arrowhead splay
      for (const lw of v.layout.wheels) {
        const w = v.wheels[lw.index];
        if (!w) continue;
        const [px, py] = lw.pos, cd = Math.cos(w.steer), sd = Math.sin(w.steer);
        arrow(px, py, w.fLong * cd * SCALE, w.fLong * sd * SCALE, COLORS.forceLong);
        arrow(px, py, -w.fLat * sd * SCALE, w.fLat * cd * SCALE, COLORS.forceLat);
        // Vertical load: base at the contact patch (z=0), up to z = load*SV, with a small up-chevron head.
        const [gx, gy] = toW(px, py), zH = w.load * SV;
        if (zH < 0.05) continue;
        shapes.push({ pts: [[gx, gy, 0], [gx, gy, zH]], color: COLORS.forceVert });
        shapes.push({ pts: [
          [gx + latx * 0.22, gy + laty * 0.22, zH - 0.3], [gx, gy, zH],
          [gx - latx * 0.22, gy - laty * 0.22, zH - 0.3]], color: COLORS.forceVert });
      }
    }
    return shapes;
  }

  // Project every point through `project(wx,wy,wz)->{x,y,visible}` and stroke in screen pixels. Any shape
  // with a point behind the near plane is dropped (its projection would flip to the wrong side).
  drawOverlaysProjected(ctx, vehicle, showForces, showVelocity, project) {
    ctx.lineCap = "round"; ctx.lineJoin = "round";
    for (const s of this._overlayShapes(vehicle, showForces, showVelocity)) {
      const scr = [];
      let ok = true;
      for (const [wx, wy, wz = 0] of s.pts) { // pts are z=0 ground vectors, except the vertical load bars
        const p = project(wx, wy, wz);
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
}
