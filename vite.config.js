import { defineConfig } from "vite";

export default defineConfig({
  // 部署到子路径时通过 BASE_URL 覆盖，例如 BASE_URL=/origo-web/ npm run build。
  base: process.env.BASE_URL || "/",
  server: {
    watch: {
      // public/ 下有大二进制（策略 onnx 20~32 MB、meshes.bin）。复制这些文件时
      // Windows 会给文件加锁，watcher 报 EBUSY 直接把 dev server 打挂——它们本来
      // 就是静态资源，不需要热更新。
      ignored: ["**/public/policies/**", "**/public/meshes/**", "**/public/robot/**", "**/dist*/**"],
    },
  },
  build: {
    target: "es2022",
    manifest: true,
    rollupOptions: {
      input: {
        home: "index.html",
        docs: "docs.html",
        simulator: "simulator/index.html",
        legacyRedirect: "playground/index.html",
      },
    },
  },
});
