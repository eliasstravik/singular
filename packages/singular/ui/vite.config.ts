// The web app's build: `npm run build:ui` writes it to base/ui/dist, which ships in the package.
import { fileURLToPath } from "node:url"
import tailwindcss from "@tailwindcss/vite"
import react from "@vitejs/plugin-react"
import { defineConfig } from "vite"
import { notices } from "./notices.mjs"

export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  base: "/_ui/",
  plugins: [react(), tailwindcss(), notices()],
  resolve: { alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) } },
  build: {
    outDir: fileURLToPath(new URL("../base/ui/dist", import.meta.url)),
    emptyOutDir: true,
    assetsInlineLimit: 0,
    modulePreload: false,
    chunkSizeWarningLimit: 2000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
