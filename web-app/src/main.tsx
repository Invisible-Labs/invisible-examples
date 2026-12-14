import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Geist, served with the page (no font CDN, no third-party request).
import "@fontsource-variable/geist/wght.css";
import "@fontsource-variable/geist-mono/wght.css";
import { App } from "./App.tsx";
import "./style.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
