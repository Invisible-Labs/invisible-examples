import { Component, lazy, StrictMode, Suspense, useEffect, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
// Geist, served with the page (no font CDN, no third-party request).
import "@fontsource-variable/geist/wght.css";
import "@fontsource-variable/geist-mono/wght.css";
import type { PublicConfig } from "../shared/api.ts";
import { api } from "./api.ts";
import { App } from "./App.tsx";
import type { WalletSession } from "./session/types.ts";
import "./style.css";

// Privy is loaded only when the server runs with a Privy app: fake mode never fetches it, and
// real mode never fetches the fake.
const PrivySession = lazy(() => import("./session/PrivySession.tsx"));
const FakeSession = lazy(() => import("./session/FakeSession.tsx"));
const RETRY_MS = 3_000;
const SIGN_IN_BROKEN_TEXT = "Sign-in could not start. If you run this app, check its Privy settings (App ID, allowed domains).";

/** Privy throws while rendering when it cannot start (a wrong App ID, a page not on HTTPS): say so instead of a blank page. */
class SignInBoundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override render() {
    return this.state.broken ? <Shell text={SIGN_IN_BROKEN_TEXT} /> : this.props.children;
  }
}

function Shell({ text }: { text: string }) {
  return (
    <>
      <header className="top"><span className="wordmark">Invisible <small>SDK example</small></span></header>
      <main className="card"><p className="empty">{text}</p></main>
    </>
  );
}

/** Asks the server which mode it runs in, then mounts the matching sign-in provider around the app. */
function Root() {
  const [config, setConfig] = useState<PublicConfig | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  useEffect(() => {
    if (config) return;
    let timer: ReturnType<typeof setTimeout>;
    const load = () => api.config().then(setConfig, () => {
      setUnreachable(true);
      timer = setTimeout(load, RETRY_MS);
    });
    void load();
    return () => clearTimeout(timer);
  }, [config]);

  if (!config) return <Shell text={unreachable ? "We could not reach the server. Trying again..." : "Loading..."} />;
  const app = (session: WalletSession) => <App session={session} environment={config.environment} />;
  return (
    <SignInBoundary>
      <Suspense fallback={<Shell text="Loading..." />}>
        {config.privyAppId === null
          ? <FakeSession>{app}</FakeSession>
          : <PrivySession appId={config.privyAppId} walletRpcUrl={config.walletRpcUrl}>{app}</PrivySession>}
      </Suspense>
    </SignInBoundary>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Root />
  </StrictMode>,
);
