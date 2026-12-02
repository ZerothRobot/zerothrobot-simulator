import { defineConfig } from "vite";

export default defineConfig({
  base: "/",
  publicDir: false,
  build: {
    target: "es2022",
    outDir: "dist-space",
    emptyOutDir: true,
    rollupOptions: {
      // 调色台也一并发布：仿真器的「外观 → 调色」在 Space 上直接可用。
      input: {
        simulator: "simulator/index.html",
        appearanceEditor: "appearance-editor.html",
      },
    },
  },
});
