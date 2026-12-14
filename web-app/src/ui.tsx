// Small shared pieces: icons, a copy button, a wallet icon, address shortening.
import type { Wallet } from "@wallet-standard/base";
import { useState, type ReactNode } from "react";

const COPIED_LABEL_MS = 2_000;
const SHORT_ADDRESS_EDGE = 4;

/** "7xKX...sAsU": enough to recognise an address, never enough to copy it by hand. */
export const shortAddress = (address: string) =>
  address.length <= SHORT_ADDRESS_EDGE * 2 + 3 ? address : `${address.slice(0, SHORT_ADDRESS_EDGE)}...${address.slice(-SHORT_ADDRESS_EDGE)}`;

const ICON_PATHS = {
  copy: "M9 9h10v10H9zM5 15V5h10",
  check: "M5 12.5l4.5 4.5L19 7.5",
  down: "M12 5v14m-6-6l6 6 6-6",
  back: "M19 12H5m6-6l-6 6 6 6",
  bolt: "M13 3L5 13.5h6L10 21l9-11.5h-6z",
  close: "M6 6l12 12M18 6L6 18",
} as const;

export function Icon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/** Copies `text`. If the browser refuses, the label says so and the user selects the text. */
export function CopyButton({ text, label = "Copy" }: { text: string; label?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setState("copied"),
      () => setState("failed"),
    ).finally(() => setTimeout(() => setState("idle"), COPIED_LABEL_MS));
  return (
    <button type="button" className="pill" onClick={copy}>
      <Icon name={state === "copied" ? "check" : "copy"} />
      <span aria-live="polite">{state === "copied" ? "Copied" : state === "failed" ? "Select it" : label}</span>
    </button>
  );
}

/** Wallet Standard icons are data URIs. Anything else is replaced by the first letter. */
export function WalletIcon({ wallet }: { wallet: Pick<Wallet, "name" | "icon"> }) {
  return wallet.icon.startsWith("data:image/") ? (
    <img className="wallet-icon" src={wallet.icon} alt="" />
  ) : (
    <span className="wallet-icon" aria-hidden="true">{wallet.name.slice(0, 1)}</span>
  );
}

/** One inner panel of the card: a small label, the content, an optional help line. */
export function Block({ label, aside, help, children }: { label?: ReactNode; aside?: ReactNode; help?: ReactNode; children: ReactNode }) {
  return (
    <div className="block">
      {(label || aside) && (
        <div className="block-head">
          <span>{label}</span>
          {aside}
        </div>
      )}
      {children}
      {help && <p className="help">{help}</p>}
    </div>
  );
}
