// Small shared pieces: icons, a copy button, a block of the card, the Private switch, a QR code
// with the Invisible eye, an address field, the token and network row, and the modal.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { renderSVG } from "uqr";
import eyeLogo from "./assets/invisible-eye.svg";

const COPIED_LABEL_MS = 2_000;
const SHORT_ADDRESS_EDGE = 4;
const QR_SIZE_PX = 232;
/** High error correction: the QR code stays readable under the logo in its centre. */
const QR_ERROR_CORRECTION = "H";
const TOKEN = "SOL";
const NETWORK = "Solana";
/** Solscan, Mainnet: where a transaction signature is shown to the user. */
const EXPLORER_TX_URL = "https://solscan.io/tx/";

/** "7xKX...sAsU": enough to recognise an address, never enough to copy it by hand. */
export const shortAddress = (address: string) =>
  address.length <= SHORT_ADDRESS_EDGE * 2 + 3 ? address : `${address.slice(0, SHORT_ADDRESS_EDGE)}...${address.slice(-SHORT_ADDRESS_EDGE)}`;

const ICON_PATHS = {
  copy: "M9 9h10v10H9zM5 15V5h10",
  check: "M5 12.5l4.5 4.5L19 7.5",
  back: "M19 12H5m6-6l-6 6 6 6",
  bolt: "M13 3L5 13.5h6L10 21l9-11.5h-6z",
  shield: "M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z",
  close: "M6 6l12 12M18 6L6 18",
  warning: "M12 4l9 16H3zM12 10v4m0 3v.01",
  external: "M14 5h5v5M19 5l-8 8M17 14v5H5V7h5",
} as const;

export function Icon({ name }: { name: keyof typeof ICON_PATHS }) {
  return (
    <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">
      <path d={ICON_PATHS[name]} />
    </svg>
  );
}

/** Copies `text`. If the browser refuses, the label says so and the user selects the text. */
export function CopyButton({ text, label = "Copy", iconOnly = false, big = false }: { text: string; label?: string; iconOnly?: boolean; /** The main button of the screen. */ big?: boolean }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");
  const copy = () =>
    navigator.clipboard.writeText(text).then(
      () => setState("copied"),
      () => setState("failed"),
    ).finally(() => setTimeout(() => setState("idle"), COPIED_LABEL_MS));
  return (
    <button type="button" className={big ? "action copy-action" : iconOnly ? "icon-button copy-icon" : "pill"} onClick={copy} aria-label={iconOnly ? label : undefined} title={iconOnly ? label : undefined}>
      {!big && <Icon name={state === "copied" ? "check" : "copy"} />}
      <span aria-live="polite" className={iconOnly ? "visually-hidden" : undefined}>{state === "copied" ? "Copied" : state === "failed" ? "Select it" : label}</span>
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

/** The Invisible eye, the mark of the Private option. */
export function EyeMark() {
  return <img className="eye-mark" src={eyeLogo} alt="" aria-hidden="true" />;
}

/**
 * The Private option: one row with the eye, a short label, one sentence and a switch. A native
 * checkbox drawn as a switch, so keyboard and screen readers just work.
 */
export function PrivateSwitch({ id, help, checked, onChange }: { id: string; help: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <div className="private-row" data-on={checked}>
      <EyeMark />
      <label htmlFor={id} className="private-text">
        <span className="private-label">Private</span>
        <span className="help">{help}</span>
      </label>
      <input id={id} type="checkbox" role="switch" className="switch" checked={checked} onChange={(event) => onChange(event.target.checked)} />
    </div>
  );
}

/** The token and its network, in one small badge. This app moves SOL on Solana only, so there is nothing to choose. */
export function AssetRow() {
  return <span className="asset-pill"><span className="token-dot" aria-hidden="true" />{TOKEN}<span className="asset-network">{NETWORK}</span></span>;
}

/** A transaction in a block explorer, opened in a new tab. */
export function ExplorerLink({ signature, label }: { signature: string; label: string }) {
  return <a className="link-button" href={`${EXPLORER_TX_URL}${signature}`} target="_blank" rel="noreferrer">{label}<Icon name="external" /></a>;
}

/** An address in a field, with a copy button inside it. */
export function AddressField({ address, className }: { address: string; className?: string }) {
  return (
    <div className="address-field">
      <code className={`address ${className ?? ""}`}>{address}</code>
      <CopyButton text={address} label="Copy" iconOnly />
    </div>
  );
}

/** A short warning, in red, never a colour alone: it starts with an icon and says what to avoid. */
export function Warning({ children }: { children: ReactNode }) {
  return <p className="warning"><Icon name="warning" />{children}</p>;
}

export function QrCode({ uri, label }: { uri: string; label: string }) {
  const image = `data:image/svg+xml;utf8,${encodeURIComponent(renderSVG(uri, { border: 2, ecc: QR_ERROR_CORRECTION }))}`;
  return (
    <div className="qr-frame">
      <img className="qr" src={image} alt={label} data-uri={uri} width={QR_SIZE_PX} height={QR_SIZE_PX} />
      <span className="qr-logo" aria-hidden="true"><img src={eyeLogo} alt="" /></span>
    </div>
  );
}

/**
 * The deposit and withdraw modal, on a native <dialog> opened with show(), not showModal(): a
 * modal dialog makes the rest of the page inert, and the wallet's own confirmation screen (Privy,
 * or the fake one) opens outside it and must stay usable. A dim layer behind it closes it on
 * click, and Escape closes it. Its content stays mounted while closed.
 */
export function Modal({ open, labelledBy, onClose, children }: { open: boolean; labelledBy: string; onClose: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    if (open && !element.open) element.show();
    if (!open && element.open) element.close();
  }, [open]);
  // A non-modal dialog gets no close request from the browser, and the focus can leave it (its
  // content changes): Escape is listened to on the whole page while it is open.
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => event.key === "Escape" && onClose();
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  return (
    <>
      {open && <div className="modal-backdrop" aria-hidden="true" onClick={onClose} />}
      <dialog ref={dialog} className="modal" aria-labelledby={labelledBy} onClose={onClose}>
        {children}
      </dialog>
    </>
  );
}

export function CloseButton({ onClose }: { onClose: () => void }) {
  return <button type="button" className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close" /></button>;
}
