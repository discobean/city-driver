import { defineConfig } from "vite";

// Honor a PORT provided by the environment (used by the preview tooling),
// otherwise fall back to Vite's usual default.
export default defineConfig({
  base: "./", // relative asset paths so the built bundle works when wrapped (Electron/Tauri/Steam)
  server: {
    host: true,
    allowedHosts: true,
  },
});
