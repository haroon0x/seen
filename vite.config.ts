import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const shared = fileURLToPath(new URL("./shared", import.meta.url));

export default defineConfig({
  root: "web",
  plugins: [react()],
  resolve: {
    alias: { "@shared": shared },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:7333",
        changeOrigin: false,
      },
    },
  },
  build: {
    outDir: "../web-dist",
    emptyOutDir: true,
    sourcemap: false,
  },
});
