// "Your transfers": every deposit and withdrawal of this account, newest first.
import type { OperationView } from "../shared/api.ts";
import { operationTitle, statusBadge } from "./copy.ts";
import { sol } from "./money.ts";
import { shortAddress } from "./ui.tsx";

export function OperationList({ operations, onOpen }: { operations: OperationView[]; onOpen: (id: string) => void }) {
  if (operations.length === 0) return <p className="empty">No transfer yet.</p>;
  return (
    <ul className="transfer-list">
      {operations.map((operation) => {
        const badge = statusBadge(operation);
        return (
          <li key={operation.id}>
            <button type="button" data-operation-id={operation.id} onClick={() => onOpen(operation.id)}>
              <span>
                <strong>{operationTitle(operation)}</strong>
                <span className="help">
                  {sol(operation.amountLamports)}
                  {operation.destination && <span className="mono"> to {shortAddress(operation.destination)}</span>}
                </span>
              </span>
              <span className="badge" data-tone={badge.tone}>{badge.label}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
