import { defineConfig } from "vite";

export default defineConfig({
  // 部署到子路径时通过 BASE_URL 覆盖，例如 BASE_URL=/origo-web/ npm run build。
  base: process.env.BASE_URL || "/",
  build: {
    target: "es2022",
    manifest: true,
    rollupOptions: {
      input: {
        home: "index.html",
        docs: "docs.html",
        simulator: "simulator/index.html",
        appearanceEditor: "appearance-editor.html",
        legacyRedirect: "playground/index.html",
      },
    },
  },
});
