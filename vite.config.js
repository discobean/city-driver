import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const __dirname = dirname(fileURLToPath(import.meta.url));

// Serve the controller debug page at the clean URL /controller (it lives in controller.html). Vite
// would otherwise only answer /controller.html; this rewrites the bare path in the dev server.
const controllerRoute = {
  name: "controller-route",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      const path = (req.url || "").split("?")[0].replace(/\/$/, "");
      if (path === "/controller") req.url = "/controller.html";
      next();
    });
  },
};

// Honor a PORT provided by the environment (used by the preview tooling),
// otherwise fall back to Vite's usual default.
export default defineConfig({
  base: "./", // relative asset paths so the built bundle works when wrapped (Electron/Tauri/Steam)
  server: {
    host: true,
    allowedHosts: true,
  },
  plugins: [controllerRoute],
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, "index.html"),
        controller: resolve(__dirname, "controller.html"),
      },
    },
  },
});
