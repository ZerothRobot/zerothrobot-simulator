import { defineConfig } from "vite";
import { assetCacheNamePlugin } from "./scripts/lib/vite-asset-cache-name.mjs";

export default defineConfig({
  plugins: [assetCacheNamePlugin()],
  base: "/",
  publicDir: false,
  build: {
    target: "es2022",
    outDir: "dist-space",
    emptyOutDir: true,
    rollupOptions: {
      input: {
        simulator: "index.html",
      },
    },
  },
});
