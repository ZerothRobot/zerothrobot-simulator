import { defineConfig } from "vite";

export default defineConfig({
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
