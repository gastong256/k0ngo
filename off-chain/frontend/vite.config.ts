import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  envDir: false,
  envPrefix: "K0NGO_CLIENT_",
  esbuild: { jsx: "automatic" },
  build: { target: "es2022", sourcemap: false },
});
