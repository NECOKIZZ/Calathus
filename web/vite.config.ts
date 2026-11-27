import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { viteSingleFile } from "vite-plugin-singlefile";

// `npm run build:single` makes one self-contained index.html (logos inlined) for sharing a preview.
export default defineConfig(({ mode }) => ({
  plugins: [react(), ...(mode === "single" ? [viteSingleFile()] : [])],
  build: mode === "single" ? { assetsInlineLimit: 100_000_000, outDir: "dist-single" } : {},
}));
