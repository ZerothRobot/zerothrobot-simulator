import { defineConfig } from "vite";
import { assetCacheNamePlugin } from "./scripts/lib/vite-asset-cache-name.mjs";

export default defineConfig({
  plugins: [assetCacheNamePlugin()],
  // 部署到子路径时通过 BASE_URL 覆盖，例如 BASE_URL=/origo-web/ npm run build。
  base: process.env.BASE_URL || "/",
  server: {
    watch: {
      // public/ 下有大二进制（策略 onnx 20~32 MB、meshes.bin）。复制这些文件时
      // Windows 会给文件加锁，watcher 报 EBUSY 直接把 dev server 打挂——它们本来
      // 就是静态资源，不需要热更新。
      // .tmp/ 是各会话的临时构建目录（esbuild 临时文件、Chrome profile 拷贝），
      // watcher 扫到它同样会被 EBUSY 打挂；.screenshots 只放截图。
      ignored: [
        "**/public/policies/**",
        "**/public/meshes/**",
        "**/public/robot/**",
        "**/dist*/**",
        "**/.tmp/**",
        "**/.screenshots/**",
      ],
    },
  },
  build: {
    target: "es2022",
    manifest: true,
    rollupOptions: {
      // 仓库只保留仿真器单页：官网首页、文档站、旧 playground 已交给其他团队
      input: { simulator: "index.html" },
    },
  },
});
