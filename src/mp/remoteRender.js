// Multiplayer 2D-overlay drawing. Remote cars + skids are drawn in 3D by the WebGL renderer (src/gl/);
// the only thing left on the 2D canvas is the off-screen direction arrows -- a coloured arrow pinned to
// the screen edge pointing toward each remote player who isn't currently on screen.
//
//   drawEdgeArrows(ctx, camera, project)  -- screen pixels; `project(wx,wy,wz)->{x,y,visible}` is the GL
//                                            camera projector so arrows track the real perspective view.

export function drawEdgeArrows(ctx, world, camera, project) {
  const W = camera.viewW, H = camera.viewH;
  const cx = W / 2, cy = H / 2;
  const margin = 30; // keep arrows this far inside the edge
  const halfW = W / 2 - margin;
  const halfH = H / 2 - margin;

  for (const p of world.players.values()) {
    const s = project(p.x, p.y, 0);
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
