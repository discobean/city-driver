// Bake a real OpenStreetMap racetrack into local-metre polylines the game renders.
//
// One-time AUTHOR step (needs network): pulls every `highway=raceway` way for a
// circuit's bounding box from the Overpass API, projects lat/lon onto a local
// tangent plane centred on the circuit, and writes src/tracks/<name>.json.
//
// The output is in WORLD METRES with x=east and y=SOUTH (north renders "up" on the
// y-down canvas) -- i.e. the SAME SI coordinate system the physics uses, so the
// track drops in at true 1:1 scale with no zoom fudge. The game loads only the
// static JSON, so there is no runtime network dependency (and the golden oracle,
// which never touches tracks, is unaffected).
//
// OSM data is ODbL -- the baked file carries the required attribution; keep it.
//
//   node tools/fetch-track.mjs            # bakes every circuit in the registry
//   node tools/fetch-track.mjs monza      # bakes one

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(DIR, "..", "src", "tracks");
const OVERPASS = "https://overpass-api.de/api/interpreter";
const R_LAT = 111320; // metres per degree of latitude (< 0.2% error -- fine for a flat circuit)

// Circuit registry. bbox = [south, west, north, east]; width = default asphalt metres
// (used when a way carries no width=* tag).
const CIRCUITS = {
  monza: { label: "Autodromo Nazionale Monza", bbox: [45.605, 9.270, 45.630, 9.300], width: 12 },
};

async function fetchRaceways(bbox) {
  const [s, w, n, e] = bbox;
  const q = `[out:json][timeout:30];way["highway"="raceway"](${s},${w},${n},${e});out geom;`;
  const res = await fetch(OVERPASS, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": "city-driver-track-baker/1.0 (https://github.com/; vehicle-physics sandbox)",
    },
    body: "data=" + encodeURIComponent(q),
  });
  if (!res.ok) throw new Error(`Overpass ${res.status} ${res.statusText}`);
  const json = await res.json();
  return json.elements.filter((el) => el.type === "way" && Array.isArray(el.geometry));
}

const r1 = (v) => Math.round(v * 10) / 10; // 0.1 m precision keeps the file small

async function bake(name) {
  const c = CIRCUITS[name];
  if (!c) throw new Error(`unknown circuit '${name}' (have: ${Object.keys(CIRCUITS).join(", ")})`);

  const ways = await fetchRaceways(c.bbox);
  if (!ways.length) throw new Error(`no highway=raceway ways found for '${name}' in bbox ${c.bbox}`);

  const [s, w, n, e] = c.bbox;
  const lat0 = (s + n) / 2;
  const lon0 = (w + e) / 2;
  const mPerLon = R_LAT * Math.cos((lat0 * Math.PI) / 180);
  const project = (lat, lon) => [r1((lon - lon0) * mPerLon), r1(-(lat - lat0) * R_LAT)]; // x=east, y=south

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  let nPts = 0;
  const out = ways.map((way) => {
    const points = way.geometry.map((g) => project(g.lat, g.lon));
    for (const [x, y] of points) {
      if (x < minX) minX = x; if (x > maxX) maxX = x;
      if (y < minY) minY = y; if (y > maxY) maxY = y;
    }
    nPts += points.length;
    const o = { points };
    if (way.tags?.name) o.name = way.tags.name;
    const wtag = parseFloat(way.tags?.width);
    if (Number.isFinite(wtag)) o.w = wtag; // per-way width override (metres)
    return o;
  });

  // Spawn the car on the longest way, pointing along its first segment.
  const longest = out.reduce((a, b) => (b.points.length > a.points.length ? b : a));
  const [p0, p1] = [longest.points[0], longest.points[1] ?? longest.points[0]];
  const start = { x: p0[0], y: p0[1], heading: r1(Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) * 1000) / 1000 };

  const data = {
    name,
    label: c.label,
    attribution: "© OpenStreetMap contributors",
    source: "OpenStreetMap via Overpass API",
    origin: { lat: lat0, lon: lon0 },
    width: c.width,
    bounds: { minX, minY, maxX, maxY },
    start,
    ways: out,
  };

  mkdirSync(OUT_DIR, { recursive: true });
  const file = join(OUT_DIR, `${name}.json`);
  writeFileSync(file, JSON.stringify(data));
  const spanX = (maxX - minX).toFixed(0), spanY = (maxY - minY).toFixed(0);
  console.log(`baked ${name}: ${out.length} ways, ${nPts} points, ${spanX}×${spanY} m -> ${file}`);
}

const names = process.argv.slice(2);
const targets = names.length ? names : Object.keys(CIRCUITS);
for (const name of targets) await bake(name);
