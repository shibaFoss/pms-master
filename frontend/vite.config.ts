import react from "@vitejs/plugin-react"
import tailwindcss from "@tailwindcss/vite"
import { defineConfig } from "vite"

// Dev (`vite`): served at / on :5173, proxying /api to the Frappe bench.
// Build (`vite build`): emits into the Frappe app's public/ folder, which
// Frappe serves at /assets/pms_master/frontend/. The served SPA mounts at /pms-master
// (see the router basename in main.tsx and website_route_rules in hooks.py).
export default defineConfig(({ command }) => ({
  base: command === "build" ? "/assets/pms_master/frontend/" : "/",
  plugins: [react(), tailwindcss()],
  build: {
    outDir: "../pms_master/public/frontend",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        // React and the router change far less often than app code: a
        // separate chunk stays cached in browsers across PMS Master releases.
        manualChunks(id) {
          if (/node_modules\/(react|react-dom|react-router|react-router-dom|scheduler|cookie|set-cookie-parser)\//.test(id))
            return "vendor"
        },
      },
    },
  },
  server: {
    // Defaults preserved; override with env when the standard ports are taken
    // (e.g. PMS_MASTER_DEV_PORT=5174 PMS_MASTER_API_TARGET=http://localhost:8080).
    port: Number(process.env.PMS_MASTER_DEV_PORT) || 5173,
    proxy: {
      "/api": {
        target: process.env.PMS_MASTER_API_TARGET || "http://localhost:8000",
        headers: { Host: "pms-master.localhost" },
      },
      // Uploaded profile pictures (and other public Frappe files) in hot reload.
      "/files": {
        target: process.env.PMS_MASTER_API_TARGET || "http://localhost:8000",
        headers: { Host: "pms-master.localhost" },
      },
    },
  },
}))
