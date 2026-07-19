// DRIVE Low Poly Cars roster, loaded from per-GLB JSON configs (src/assets/lpc_*.json). Each JSON sits
// beside its .glb and fully describes that car: physics `cfg` overrides, drivetrain `modes`, and a `model`
// block (the GLB file + any pre-load modifications -- wheel strip regex, brake-light region). See
// src/gl/modelMods.js for the interface that applies those modifications to the loaded mesh.
//
// Static JSON imports + static `new URL(...)` so this resolves under BOTH Vite (browser build, which
// fingerprints the assets) and plain Node (tools/replay.mjs lint) -- no import.meta.glob / node:fs, which
// only one of the two supports. Adding a car = drop its .glb + .json in assets/ and add two lines here.
import c_akira from "./assets/lpc_akira.json" with { type: "json" };
import c_alessa from "./assets/lpc_alessa.json" with { type: "json" };
import c_arizona from "./assets/lpc_arizona.json" with { type: "json" };
import c_betsy from "./assets/lpc_betsy.json" with { type: "json" };
import c_carlotta from "./assets/lpc_carlotta.json" with { type: "json" };
import c_chiara from "./assets/lpc_chiara.json" with { type: "json" };
import c_emma from "./assets/lpc_emma.json" with { type: "json" };
import c_fiorella from "./assets/lpc_fiorella.json" with { type: "json" };
import c_freya from "./assets/lpc_freya.json" with { type: "json" };
import c_gisela from "./assets/lpc_gisela.json" with { type: "json" };
import c_giulietta from "./assets/lpc_giulietta.json" with { type: "json" };
import c_greta from "./assets/lpc_greta.json" with { type: "json" };
import c_heather from "./assets/lpc_heather.json" with { type: "json" };
import c_hermione from "./assets/lpc_hermione.json" with { type: "json" };
import c_hilda from "./assets/lpc_hilda.json" with { type: "json" };
import c_hoshiko from "./assets/lpc_hoshiko.json" with { type: "json" };
import c_janice from "./assets/lpc_janice.json" with { type: "json" };
import c_kasumi from "./assets/lpc_kasumi.json" with { type: "json" };
import c_katsuki from "./assets/lpc_katsuki.json" with { type: "json" };
import c_lilly from "./assets/lpc_lilly.json" with { type: "json" };
import c_massimo from "./assets/lpc_massimo.json" with { type: "json" };
import c_miyako from "./assets/lpc_miyako.json" with { type: "json" };
import c_raiden from "./assets/lpc_raiden.json" with { type: "json" };
import c_scarlett from "./assets/lpc_scarlett.json" with { type: "json" };
import c_stella from "./assets/lpc_stella.json" with { type: "json" };

// GLB URL resolver: static new URL() literals so Vite emits + fingerprints each asset; Node yields a
// harmless file:// string (the lint never loads the mesh). Keyed by the model.file each JSON names.
const GLB_URL = {
  "lpc_akira.glb": new URL("./assets/lpc_akira.glb", import.meta.url).href,
  "lpc_alessa.glb": new URL("./assets/lpc_alessa.glb", import.meta.url).href,
  "lpc_arizona.glb": new URL("./assets/lpc_arizona.glb", import.meta.url).href,
  "lpc_betsy.glb": new URL("./assets/lpc_betsy.glb", import.meta.url).href,
  "lpc_carlotta.glb": new URL("./assets/lpc_carlotta.glb", import.meta.url).href,
  "lpc_chiara.glb": new URL("./assets/lpc_chiara.glb", import.meta.url).href,
  "lpc_emma.glb": new URL("./assets/lpc_emma.glb", import.meta.url).href,
  "lpc_fiorella.glb": new URL("./assets/lpc_fiorella.glb", import.meta.url).href,
  "lpc_freya.glb": new URL("./assets/lpc_freya.glb", import.meta.url).href,
  "lpc_gisela.glb": new URL("./assets/lpc_gisela.glb", import.meta.url).href,
  "lpc_giulietta.glb": new URL("./assets/lpc_giulietta.glb", import.meta.url).href,
  "lpc_greta.glb": new URL("./assets/lpc_greta.glb", import.meta.url).href,
  "lpc_heather.glb": new URL("./assets/lpc_heather.glb", import.meta.url).href,
  "lpc_hermione.glb": new URL("./assets/lpc_hermione.glb", import.meta.url).href,
  "lpc_hilda.glb": new URL("./assets/lpc_hilda.glb", import.meta.url).href,
  "lpc_hoshiko.glb": new URL("./assets/lpc_hoshiko.glb", import.meta.url).href,
  "lpc_janice.glb": new URL("./assets/lpc_janice.glb", import.meta.url).href,
  "lpc_kasumi.glb": new URL("./assets/lpc_kasumi.glb", import.meta.url).href,
  "lpc_katsuki.glb": new URL("./assets/lpc_katsuki.glb", import.meta.url).href,
  "lpc_lilly.glb": new URL("./assets/lpc_lilly.glb", import.meta.url).href,
  "lpc_massimo.glb": new URL("./assets/lpc_massimo.glb", import.meta.url).href,
  "lpc_miyako.glb": new URL("./assets/lpc_miyako.glb", import.meta.url).href,
  "lpc_raiden.glb": new URL("./assets/lpc_raiden.glb", import.meta.url).href,
  "lpc_scarlett.glb": new URL("./assets/lpc_scarlett.glb", import.meta.url).href,
  "lpc_stella.glb": new URL("./assets/lpc_stella.glb", import.meta.url).href,
};

// Roster order (aventador first -- it's the default car).
const CONFIGS = [
  c_carlotta, c_chiara, c_massimo, c_fiorella, c_hermione, c_freya, // exotics
  c_akira, c_raiden, c_katsuki, c_miyako, c_hilda, c_alessa, c_gisela, c_giulietta, c_scarlett, // GT / coupes
  c_arizona, c_betsy, c_heather, c_janice, c_lilly, // muscle
  c_kasumi, c_hoshiko, c_emma, c_greta, c_stella, // rally / AWD / hatch
];

// Flatten each JSON into a preset-ready record: cfg gets the resolved model fields folded in (so the
// preset's set() call writes bodyModelUrl/Strip + the brake-light region alongside the physics). The
// caller (src/presets.js) wraps these into { name, label, apply } using its shared set() helper.
export const LPC_CARS = CONFIGS.map((j) => {
  // Cosmetic mesh-fit (nudge/scale the GLB to line its body up with the physics wheels), authored per car
  // in the JSON's `model.fit` -> the bodyModel* cfg the renderer reads. Absent/partial -> identity, so a
  // car with no `fit` block sits at the default (0/0/1/1). These are also live tuning sliders, so Reset
  // (which re-applies the preset) restores THESE authored values, not the global default.
  const fit = j.model.fit || {};
  return {
    name: j.name,
    label: j.label,
    modes: j.modes,
    cfg: {
      ...j.cfg,
      bodyModelUrl: GLB_URL[j.model.file],
      bodyModelStrip: j.model.strip || null,
      bodyBrakeLights: j.model.brakeLights || null,
      bodyModelDX: fit.dx ?? 0,
      bodyModelDZ: fit.dz ?? 0,
      bodyModelScale: fit.scale ?? 1,
      bodyModelWidth: fit.width ?? 1,
      bodyModelLength: fit.length ?? 1,
    },
  };
});
