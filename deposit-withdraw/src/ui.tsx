// Small shared pieces: icons, a copy button, a block of the card, a switch, a QR code.
import { useState, type ReactNode } from "react";
import { renderSVG } from "uqr";

const COPIED_LABEL_MS = 2_000;
const SHORT_ADDRESS_EDGE = 4;
const QR_SIZE_PX = 220;

/** "7xKX...sAsU": enough to recognise an address, never enough to copy it by hand. */
export const shortAddress = (address: string) =>
  address.length <= SHORT_ADDRESS_EDGE * 2 + 3 ? address : `${address.slice(0, SHORT_ADDRESS_EDGE)}...${address.slice(-SHORT_ADDRESS_EDGE)}`;

const ICON_PATHS = {
  copy: "M9 9h10v10H9zM5 15V5h10",
  check: "M5 12.5l4.5 4.5L19 7.5",
  back: "M19 12H5m6-6l-6 6 6 6",
  bolt: "M13 3L5 13.5h6L10 21l9-11.5h-6z",
  shield: "M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z",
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

/** One inner panel of the card: a small label, the content, an optional help line. */
export function Block({ label, aside, help, children }: { label?: ReactNode; aside?: ReactNode; help?: ReactNode; children?: ReactNode }) {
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

/** The Private toggle: a native checkbox drawn as a switch, so keyboard and screen readers just work. */
export function PrivateSwitch({ id, label, help, checked, onChange }: { id: string; label: string; help: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="block">
      <div className="field-row">
        <label htmlFor={id} className="switch-label"><Icon name="shield" />{label}</label>
        <input id={id} type="checkbox" role="switch" className="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
      </div>
      <p className="help">{help}</p>
    </div>
  );
}

export function QrCode({ uri, label }: { uri: string; label: string }) {
  const image = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(uri, { border: 2 }))}`;
  return <img className="qr" src={image} alt={label} data-uri={uri} width={QR_SIZE_PX} height={QR_SIZE_PX} />;
}
