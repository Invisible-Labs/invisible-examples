// "Your transfers": every transfer this browser still stores, newest first.
import { amountText, receivedLamports, statusBadge } from "./copy.ts";
import type { Row } from "./TransferView.tsx";
import { shortAddress } from "./ui.tsx";

export function TransferList({ rows, onOpen }: { rows: Row[]; onOpen: (transferId: string) => void }) {
  if (rows.length === 0) return <p className="empty">No transfer yet.</p>;
  return (
    <ul className="transfer-list">
      {rows.map((row) => {
        const badge = statusBadge(row.progress, row.result);
        return (
          <li key={row.transfer.transferId}>
            <button type="button" data-transfer-id={row.transfer.transferId} onClick={() => onOpen(row.transfer.transferId)}>
              <span>
                <strong>{amountText(row.transfer, receivedLamports(row.progress, row.result))}</strong>
                <span className="help mono">to {shortAddress(row.transfer.destination)}</span>
              </span>
              <span className="badge" data-tone={badge.tone}>{badge.label}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
