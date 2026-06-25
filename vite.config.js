import { defineConfig } from "vite";

// Honor a PORT provided by the environment (used by the preview tooling),
// otherwise fall back to Vite's usual default.
export default defineConfig({
  base: "./", // relative asset paths so the built bundle works when wrapped (Electron/Tauri/Steam)
  server: {
    host: "127.0.0.1",
    port: process.env.PORT ? Number(process.env.PORT) : 5173,
    strictPort: Boolean(process.env.PORT),
  },
});
