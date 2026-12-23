import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import tailwindcss from "@tailwindcss/vite";
// @ts-expect-error type error without @types/node package
import process from "node:process";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
  plugins: [solid(), tailwindcss()],

  build: {
    rollupOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "preload-helper",
              test: /preload-helper/,
              minSize: 0,
              priority: 20,
            },
            {
              name: "monaco-vendor",
              test: /node_modules[\\/]monaco-editor/,
              priority: 10,
            },
            {
              name: "icons-vendor",
              test: /node_modules[\\/]lucide-solid/,
              priority: 10,
            },
          ],
        },
      },
    },
    chunkSizeWarningLimit: 2000,
  },

  // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
}));
