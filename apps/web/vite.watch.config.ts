import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { rewriteOrigin } from "./vite.config.ts";

/** The relay the dev server forwards the view stream to (M12.04, default port 4790). */
const relay = process.env.TASKVILLE_RELAY_URL ?? "http://127.0.0.1:4790";

// M12.06: the watch page, built apart from the engine's page and into a folder of its own, so
// that the engine never serves it. In development open `/watch.html`. The relay checks Host and
// Origin, so the proxy rewrites both. Only the one address the page reads is forwarded.
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist-watch",
    emptyOutDir: true,
    sourcemap: false,
    rolldownOptions: { input: "watch.html" },
  },
  server: {
    host: "127.0.0.1",
    port: 5174,
    strictPort: true,
    proxy: {
      "/v1/view": { target: relay, changeOrigin: true, configure: rewriteOrigin(relay) },
    },
  },
});
