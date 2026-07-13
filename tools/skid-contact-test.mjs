// Visual skid footprint must be a read-only projection of the live contact strips.

import { Vehicle } from "../src/vehicle.js";
import { skidContacts, skidStampCorners } from "../src/skids.js";

let failed = false;
const ok = (cond, msg) => { console.log(`${cond ? "PASS" : "FAIL"}  ${msg}`); if (!cond) failed = true; };
const near = (a, b, tol = 1e-12) => Math.abs(a - b) <= tol;

function install(v, i, load, camber) {
  const t = v.tyres[i], g = t.radiusGeometry(load, t.verticalRate());
  const patch = t.brushResponse(load, g).patch;
  const state = t.normalStrips({ load, patch, camber });
  v.wheels[i].load = load; v.wheels[i].skidStrips = state.strips;
  return { t, patch, state, contacts: skidContacts(v, i) };
}

// Upright single: seven contiguous lanes span exactly the bounded contact width.
{
  const v = new Vehicle(0, 0, 0), r = install(v, 0, 4000, 0);
  const ys = r.contacts.map((c) => c.y).sort((a, b) => a - b);
  const span = ys[ys.length - 1] - ys[0] + r.contacts[0].width;
  ok(r.contacts.length === 7 && near(span, r.patch.width),
    `upright skid uses 7 strips spanning bounded patch ${(span * 1000).toFixed(0)} mm, not section width ${(r.t.width * 1000).toFixed(0)} mm`);
  ok(near(r.contacts.reduce((s, c) => s + c.loadScale, 0), 7), "uniform strip darkness averages exactly 1");
  ok(r.contacts.every((c) => near(Math.hypot(c.lx, c.ly), 1)), "each strip carries a unit wheel-lateral axis for drift-correct ribbon orientation");
  ok(r.contacts.every((c) => near(c.length, r.patch.length)), "each lane carries the live bounded patch length");
}

// The old swept ribbon collapsed when its lateral axis aligned with travel.
// A contact-cell stamp retains its physical area in every travel direction.
{
  const stamp = { x: 0, y: 0, fx: 1, fy: 0, lx: 0, ly: 1, length: 0.11, width: 0.03 };
  const p = skidStampCorners(stamp);
  const triArea = (a, b, c) => Math.abs((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) / 2;
  const area = triArea(p[0], p[2], p[1]) + triArea(p[1], p[2], p[3]);
  ok(near(area, stamp.length * stamp.width), "oriented stamp retains contact-cell area during sideways travel");
}

// High camber: lifted shoulder lanes disappear and the visible print narrows/shifts.
{
  const v = new Vehicle(0, 0, 0), flat = install(v, 0, 1500, 0);
  const flatMeanY = flat.contacts.reduce((s, c) => s + c.y, 0) / flat.contacts.length;
  const leaned = install(v, 0, 1500, 35 * Math.PI / 180);
  const meanY = leaned.contacts.reduce((s, c) => s + c.y, 0) / leaned.contacts.length;
  ok(leaned.contacts.length < flat.contacts.length && Math.abs(meanY - flatMeanY) > 1e-4,
    `camber lift removes ${flat.contacts.length - leaned.contacts.length} lanes and shifts the remaining print ${((meanY - flatMeanY) * 1000).toFixed(1)} mm`);
  ok(leaned.contacts.every((c) => c.loadScale > 0), "zero-load/lifted strips never emit rubber");
}

// Dual: matched physical tyres produce two distinct copies of the per-tyre print.
{
  const v = new Vehicle(0, 0, 0); v.tyres[2].tyreCount = 2;
  const r = install(v, 2, 20000, 0);
  const left = r.contacts.filter((c) => c.key.startsWith("0:")), right = r.contacts.filter((c) => c.key.startsWith("1:"));
  const cy = (a) => a.reduce((s, c) => s + c.y, 0) / a.length;
  ok(left.length === 7 && right.length === 7 && near(Math.abs(cy(right) - cy(left)), r.t.width),
    "dual corner emits two seven-strip footprints separated by one section width");
}

// No live sliding footprint means no visual mark source.
{
  const v = new Vehicle(0, 0, 0); v.wheels[0].load = 4000; v.wheels[0].skidStrips = null;
  ok(skidContacts(v, 0).length === 0, "stick/no-strip telemetry emits no skid contacts");
}

console.log(failed ? "\nFAIL" : "\nOK  contact-strip skid geometry sane");
process.exit(failed ? 1 : 0);
