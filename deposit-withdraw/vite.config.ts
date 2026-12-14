import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const WEB_PORT = 5180;
const DEFAULT_API_PORT = 8787;

// The page calls /api on its own origin; Vite hands those calls to the API server. In production,
// route /api to the server the same way (reverse proxy), so the session cookie stays same-site.
export default defineConfig({
  plugins: [react()],
  server: {
    port: WEB_PORT,
    strictPort: true,
    proxy: { "/api": `http://127.0.0.1:${process.env.PORT || DEFAULT_API_PORT}` },
  },
});
