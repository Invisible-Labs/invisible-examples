import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const WEB_PORT = 5180;
const DEFAULT_API_PORT = 8787;
const DEFAULT_FAKE_WORLD_PORT = 8899;

// The page calls /api on its own origin; Vite hands those calls to the API server. In production,
// route /api to the server the same way (reverse proxy), so the page and its API share one origin.
// /fake-privy is forwarded only under `npm run start:fake` (FAKE_MODE, set by start.ts): it is the
// fake sign-in and wallet of test/fakePrivy.ts.
const proxy = {
  "/api": `http://127.0.0.1:${process.env.PORT || DEFAULT_API_PORT}`,
  ...(process.env.FAKE_MODE === "1" && { "/fake-privy": `http://127.0.0.1:${process.env.FAKE_WORLD_PORT || DEFAULT_FAKE_WORLD_PORT}` }),
};

export default defineConfig({
  plugins: [react()],
  server: { port: WEB_PORT, strictPort: true, proxy },
  // `vite preview` serves the built page of dist/ the same way.
  preview: { port: WEB_PORT, strictPort: true, proxy },
});
