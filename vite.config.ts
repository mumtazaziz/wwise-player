import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite-plus";

export default defineConfig({
  base: "/wwise-player/",
  resolve: { tsconfigPaths: true },
  plugins: [react({ compiler: true }), tailwindcss()],
  // The source is public anyway, and errors reported from the live site should point at it
  build: { sourcemap: true },
  fmt: {
    sortImports: true,
    sortTailwindcss: { stylesheet: "./src/index.css" },
    jsdoc: { lineWrappingStyle: "balance", capitalizeDescriptions: false },
  },
  lint: {
    jsPlugins: [{ name: "vite-plus", specifier: "vite-plus/oxlint-plugin" }],
    rules: { "vite-plus/prefer-vite-plus-imports": "error" },
    options: { typeAware: true, typeCheck: true },
  },
});
