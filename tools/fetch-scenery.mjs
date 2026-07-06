// Bake OpenStreetMap *scenery* (buildings, greenery, water, streets) around a
// baked circuit into local-metre polygons/polylines, purely for looks.
//
// AUTHOR step (needs network): pulls the surrounding OSM features for a circuit's
// bounding box, projects them onto the SAME local tangent plane as the track
// (same bbox -> same centre -> pixel-perfect alignment with <name>.json), and
// writes src/tracks/<name>-scenery.json.
//
// This file is COSMETIC ONLY. The physics and the golden oracle never read it;
// it feeds the renderer's setScenery() as flat, tagged decals. Each feature
// carries a `kind` string; the renderer owns the colour + z for that kind, so
// palette tweaks need no re-fetch.
//
// OSM data is ODbL -- the baked file carries the required attribution; keep it.
//
//   node tools/fetch-scenery.mjs            # bakes every circuit in the registry
//   node tools/fetch-scenery.mjs monza      # bakes one

import { writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const DIR = dirname(fileURLToPath(import.meta.url));
const OUT_DIR = join(DIR, "..", "src", "tracks");
const OVERPASS = "https://overpass-api.de/api/interpreter";
const R_LAT = 111320; // metres per degree of latitude (< 0.2% error over a few km)

// Must match the bbox in fetch-track.mjs EXACTLY: identical bbox -> identical
// projection centre -> scenery and track share one coordinate frame.
const CIRCUITS = {
  monza: { label: "Autodromo Nazionale Monza", bbox: [45.605, 9.270, 45.630, 9.300] },
};

// Classify an OSM element into one drawable `kind` (or null to drop it). Order
// matters: the first match wins, so specifics (water, buildings) come first.
function classify(tags) {
  if (!tags) return null;
  const { building, natural, landuse, leisure, waterway, highway, amenity, man_made } = tags;

  // --- areas (filled polygons) --------------------------------------------
  if (building || man_made === "bridge") return { kind: "building", area: true };
  if (natural === "water" || waterway === "riverbank" || waterway === "dock" ||
      landuse === "reservoir" || landuse === "basin") return { kind: "water", area: true };
  if (natural === "wood" || landuse === "forest") return { kind: "wood", area: true };
  if (natural === "sand" || natural === "beach") return { kind: "sand", area: true };
  if (leisure === "park" || leisure === "garden" || leisure === "golf_course" ||
      leisure === "pitch" || leisure === "recreation_ground" ||
      landuse === "grass" || landuse === "meadow" || landuse === "village_green" ||
      landuse === "recreation_ground" || landuse === "cemetery" ||
      natural === "grassland" || natural === "scrub") return { kind: "grass", area: true };
  if (landuse === "residential" || landuse === "commercial" ||
      landuse === "industrial" || landuse === "retail") return { kind: "urban", area: true };

  // --- lines (road ribbons) -----------------------------------------------
  if (highway) {
    if (highway === "raceway") return null; // the track itself is the track file's job
    if (["motorway", "trunk", "primary", "motorway_link", "trunk_link"].includes(highway))
      return { kind: "road_major", area: false, w: 11 };
    if (["secondary", "tertiary", "secondary_link", "tertiary_link"].includes(highway))
      return { kind: "road_mid", area: false, w: 8 };
    if (["residential", "unclassified", "living_street", "service"].includes(highway))
      return { kind: "road_minor", area: false, w: 5 };
    if (["footway", "path", "cycleway", "track", "pedestrian", "steps"].includes(highway))
      return { kind: "path", area: false, w: 1.6 };
    return { kind: "road_minor", area: false, w: 5 };
  }
  return null;
}

async function overpass(bbox) {
  const [s, w, n, e] = bbox;
  const b = `(${s},${w},${n},${e})`;
  // Ways cover the vast majority of features; relations catch multipolygon parks/water.
  const q = `[out:json][timeout:90];
    (
      way["building"]${b};
      way["natural"]${b};
      way["landuse"]${b};
      way["leisure"]${b};
      way["waterway"]${b};
      way["highway"]${b};
      relation["natural"="water"]${b};
      relation["leisure"="park"]${b};
      relation["landuse"]${b};
    );
    out geom;`;
  const res = await fetch(OVERPASS, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Accept: "application/json",
      "User-Agent": "city-driver-scenery-baker/1.0 (https://github.com/; vehicle-physics sandbox)",
    },
    body: "data=" + encodeURIComponent(q),
  });
  if (!res.ok) throw new Error(`Overpass ${res.status} ${res.statusText}`);
  return (await res.json()).elements;
}

const r1 = (v) => Math.round(v * 10) / 10; // 0.1 m precision keeps the file small

async function bake(name) {
  const c = CIRCUITS[name];
  if (!c) throw new Error(`unknown circuit '${name}' (have: ${Object.keys(CIRCUITS).join(", ")})`);

  const els = await overpass(c.bbox);
  const [s, w, n, e] = c.bbox;
  const lat0 = (s + n) / 2, lon0 = (w + e) / 2;
  const mPerLon = R_LAT * Math.cos((lat0 * Math.PI) / 180);
  const project = (lat, lon) => [r1((lon - lon0) * mPerLon), r1(-(lat - lat0) * R_LAT)];

  const areas = []; // { kind, points:[[x,y]...] }  (filled polygon rings)
  const roads = []; // { kind, w, points:[[x,y]...] } (ribbon polylines)
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const track = (pts) => { for (const [x, y] of pts) { if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y; } };

  const pushRings = (rings, cls) => {
    for (const pts of rings) {
      if (pts.length < (cls.area ? 3 : 2)) continue;
      track(pts);
      if (cls.area) areas.push({ kind: cls.kind, points: pts });
      else roads.push({ kind: cls.kind, w: cls.w, points: pts });
    }
  };

  for (const el of els) {
    const cls = classify(el.tags);
    if (!cls) continue;
    if (el.type === "way" && Array.isArray(el.geometry)) {
      pushRings([el.geometry.map((g) => project(g.lat, g.lon))], cls);
    } else if (el.type === "relation" && Array.isArray(el.members)) {
      // Each outer member is drawn as its own ring (holes ignored -- fine for a look).
      const rings = el.members
        .filter((m) => m.role !== "inner" && Array.isArray(m.geometry))
        .map((m) => m.geometry.map((g) => project(g.lat, g.lon)));
      pushRings(rings, cls);
    }
  }

  const data = {
    name,
    label: c.label,
    attribution: "© OpenStreetMap contributors",
    source: "OpenStreetMap via Overpass API",
    origin: { lat: lat0, lon: lon0 },
    bounds: { minX, minY, maxX, maxY },
    areas,
    roads,
  };

  mkdirSync(OUT_DIR, { recursive: true });
  const file = join(OUT_DIR, `${name}-scenery.json`);
  writeFileSync(file, JSON.stringify(data));
  const counts = {};
  for (const a of areas) counts[a.kind] = (counts[a.kind] || 0) + 1;
  for (const r of roads) counts[r.kind] = (counts[r.kind] || 0) + 1;
  console.log(`baked ${name} scenery: ${areas.length} areas, ${roads.length} roads -> ${file}`);
  console.log("  ", JSON.stringify(counts));
}

const names = process.argv.slice(2);
const targets = names.length ? names : Object.keys(CIRCUITS);
for (const name of targets) await bake(name);
