// Drawing for the multiplayer layer. Three passes, all called from main.js, each
// at its own depth so the global layer order is respected:
//   drawSkids(ctx, world)            -- inside the camera transform: remote rubber
//                                       (painted with the local skids, below cars)
//   drawCars(ctx, world)             -- inside the camera transform: other cars
//                                       (below the owner's car, which paints last)
//   drawEdgeArrows(ctx, world, cam)  -- after the transform is restored (screen
//                                       pixels): a coloured arrow at the screen
//                                       edge for each off-screen player
//
// Remote cars are drawn, never simulated. Their look mirrors renderer.js' box car
// but tinted with the player's colour so everyone is identifiable at a glance.

const SKID_RGB = "18,16,14"; // same rubber as the local skids in renderer.js

export function drawSkids(ctx, world) {
  ctx.lineCap = "round";
  ctx.lineWidth = 0.34;
  for (const p of world.players.values()) {
    if (!p.skids.length) continue;
    for (const s of p.skids) {
      ctx.strokeStyle = `rgba(${SKID_RGB},${0.55 * s.a})`;
      ctx.beginPath();
      ctx.moveTo(s.x1, s.y1);
      ctx.lineTo(s.x2, s.y2);
      ctx.stroke();
    }
  }
}

export function drawCars(ctx, world) {
  for (const p of world.players.values()) drawCar(ctx, p);
}

function drawCar(ctx, p) {
  const [front, rear, hw] = p.dims;
  const len = front + rear;
  const wid = hw * 2;

  ctx.save();
  ctx.translate(p.x, p.y);

  // Shadow (offset, under everything).
  ctx.save();
  ctx.translate(0.3, 0.3);
  ctx.rotate(p.h);
  ctx.fillStyle = "rgba(0,0,0,0.30)";
  roundRect(ctx, -rear, -hw, len, wid, 0.6);
  ctx.fill();
  ctx.restore();

  ctx.rotate(p.h);

  // Wheels (approximate axle positions from the body footprint).
  ctx.fillStyle = "#15171b";
  const axF = front - 0.7;
  const axR = -(rear - 0.7);
  const ty = hw * 0.95;
  wheel(ctx, axF, -ty, p.st); // front wheels steer
  wheel(ctx, axF, ty, p.st);
  wheel(ctx, axR, -ty, 0);
  wheel(ctx, axR, ty, 0);

  // Body in the player's colour, with a subtle dark outline so light colours read.
  ctx.fillStyle = p.color;
  roundRect(ctx, -rear, -hw, len, wid, 0.7);
  ctx.fill();
  ctx.lineWidth = 0.12;
  ctx.strokeStyle = "rgba(0,0,0,0.45)";
  ctx.stroke();

  // Nose marker so heading is obvious (translucent white bar at the front).
  ctx.fillStyle = "rgba(255,255,255,0.82)";
  roundRect(ctx, front - 0.9, -hw + 0.25, 0.7, wid - 0.5, 0.2);
  ctx.fill();

  ctx.restore();
}

function wheel(ctx, x, y, angle) {
  const len = 0.64, w = 0.5;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(angle);
  roundRect(ctx, -len / 2, -w / 2, len, w, 0.18);
  ctx.fill();
  ctx.restore();
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

// ---- off-screen direction arrows (screen space) --------------------------
// For every remote player not currently visible, draw an arrow pinned to the
// screen edge, pointing toward them, in their colour.
export function drawEdgeArrows(ctx, world, camera, project = null) {
  const W = camera.viewW, H = camera.viewH;
  const cx = W / 2, cy = H / 2;
  const margin = 30; // keep arrows this far inside the edge
  const halfW = W / 2 - margin;
  const halfH = H / 2 - margin;
  // World -> screen through the active projector (perspective-aware) so arrows track the real view;
  // fall back to the camera's affine map when none is supplied.
  const toScreen = project || ((x, y) => ({ ...camera.worldToScreen(x, y), visible: true }));

  for (const p of world.players.values()) {
    const s = toScreen(p.x, p.y, 0);
    if (s.visible === false) continue; // behind the camera -- skip its arrow (perspective near-plane)
    const sx = s.x, sy = s.y;

    const onScreen = sx >= margin && sx <= W - margin && sy >= margin && sy <= H - margin;
    if (onScreen) continue; // the car itself is visible; no arrow needed

    let dx = sx - cx, dy = sy - cy;
    if (dx === 0 && dy === 0) continue;
    // Project the direction onto the inset rectangle border.
    const t = Math.min(
      halfW / Math.max(Math.abs(dx), 1e-3),
      halfH / Math.max(Math.abs(dy), 1e-3)
    );
    const ax = cx + dx * t;
    const ay = cy + dy * t;
    const ang = Math.atan2(dy, dx);

    drawArrow(ctx, ax, ay, ang, p.color);
  }
}

function drawArrow(ctx, x, y, ang, color) {
  const size = 16;
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(ang);
  // A chunky triangle pointing along +x (i.e. toward the player).
  ctx.beginPath();
  ctx.moveTo(size, 0);
  ctx.lineTo(-size * 0.7, size * 0.62);
  ctx.lineTo(-size * 0.7, -size * 0.62);
  ctx.closePath();
  ctx.fillStyle = color;
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "rgba(0,0,0,0.55)";
  ctx.stroke();
  ctx.restore();
}
