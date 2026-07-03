import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

const dir = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  root: dir,
  plugins: [viteSingleFile()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: `${dir}mcp-app.html`,
    },
  },
});
