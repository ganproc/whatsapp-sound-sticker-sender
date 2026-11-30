import { defineConfig } from "vite";
export default defineConfig({
  base: "./",
  build: { outDir: "../panel", emptyOutDir: true, target: "es2022", assetsInlineLimit: 0 },
  optimizeDeps: { exclude: ["@ffmpeg/ffmpeg", "@ffmpeg/util"] },
  worker: { format: "es" },
});
