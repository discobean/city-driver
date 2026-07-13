// Convert the live width-strip contact solution into visual rubber-deposition
// lanes. Pure presentation: no result from here is read by tyre forces.
export function skidContacts(vehicle, wheelIndex) {
  const wheel = vehicle.wheels[wheelIndex], tyre = vehicle.tyres[wheelIndex];
  const strips = wheel.skidStrips;
  if (!strips || !strips.length || !(wheel.load > 0)) return [];

  const centre = vehicle.wheelWorldPos(wheelIndex);
  const heading = vehicle.heading + wheel.steer;
  const fx = Math.cos(heading), fy = Math.sin(heading); // wheel-forward in world space
  const lx = -Math.sin(heading), ly = Math.cos(heading); // wheel-left in world space
  const stripWidth = strips.length > 1 ? Math.abs(strips[1].y - strips[0].y) : 0.8 * tyre.width;
  const perTyreLoad = strips.reduce((sum, strip) => sum + strip.load, 0);
  if (!(perTyreLoad > 0)) return [];
  const contacts = [];
  for (let physical = 0; physical < tyre.tyreCount; physical++) {
    // With no authored dual spacing, adjacent section widths are the coefficient-
    // free visual geometry. It affects only where the two rubber prints are drawn.
    const tyreOffset = (physical - (tyre.tyreCount - 1) / 2) * tyre.width;
    for (let k = 0; k < strips.length; k++) {
      const strip = strips[k];
      if (!(strip.load > 0) || !(strip.area > 0)) continue;
      const offset = tyreOffset + strip.y;
      contacts.push({
        key: `${physical}:${k}`,
        x: centre.x + lx * offset,
        y: centre.y + ly * offset,
        fx, fy,
        lx, ly,
        width: stripWidth,
        // A mark is the real contact cell, not a zero-length transverse line.
        length: strip.nominalArea / stripWidth,
        // Local frictional power density follows normal load under the shared
        // sliding velocity. Uniform loading = 1; a light shoulder fades.
        loadScale: (strip.load * strips.length) / perTyreLoad,
      });
    }
  }
  return contacts;
}

// Four corners of an oriented contact-cell stamp, ordered for the renderer's
// two-triangle index buffer. The geometry is independent of travel direction,
// so a sideways skid cannot collapse to a line.
export function skidStampCorners(stamp) {
  const hl = stamp.length / 2, hw = stamp.width / 2;
  const ax = stamp.fx * hl, ay = stamp.fy * hl;
  const bx = stamp.lx * hw, by = stamp.ly * hw;
  return [
    [stamp.x - ax + bx, stamp.y - ay + by],
    [stamp.x - ax - bx, stamp.y - ay - by],
    [stamp.x + ax + bx, stamp.y + ay + by],
    [stamp.x + ax - bx, stamp.y + ay - by],
  ];
}
