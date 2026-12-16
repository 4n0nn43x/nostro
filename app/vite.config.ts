import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  base: process.env.BASE_PATH ?? "/",
  plugins: [react()],
  define: { global: "globalThis" },
  resolve: {
    dedupe: ["@stellar/stellar-sdk"],
    alias: { buffer: fileURLToPath(new URL("./node_modules/buffer/index.js", import.meta.url)) },
  },
  server: { fs: { allow: [".."] } },
});
