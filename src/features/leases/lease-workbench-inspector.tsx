"use client";
import type { ReactNode } from "react";
import type { ContractReceivableSummary } from "@/features/contracts/contract-list-model";
import type { WorkspaceUnit } from "@/features/contracts/workspace-model";
import type { Locale } from "@/lib/i18n";
import { LeaseRentalInspector } from "./lease-rental-inspector";
import type {
  CustomerRow,
  LeaseContractRow,
  LedgerEntryRow,
  PaymentRow,
  ReceivableRow,
} from "@/types/database";

export interface LeaseWorkbenchInspectorProps {
  projectCode?: string;
  /** SACSI is already framed and closable by its parent drawer. */
  embedded?: boolean;
  contract: LeaseContractRow | null;
  unit?: WorkspaceUnit | null;
  customer?: CustomerRow | null;
  buildingLabel?: string;
  summary?: ContractReceivableSummary | null;
  payments: PaymentRow[];
  receiptLedger?: LedgerEntryRow[];
  receivables: ReceivableRow[];
  locale: Locale;
  today: string;
  /** Detail reads must complete before payment / receivable figures are displayed. */
  loading?: boolean;
  /** A failed read must never leave a prior contract's data or actions available. */
  error?: boolean;
  initialSection?: "overview" | "finance";
  /** Permission-filtered, focused operations supplied by the business controller. */
  actions?: ReactNode;
  financeTools?: ReactNode;
  operationError?: string;
  busy?: boolean;
  onPrint: () => void;
  onClose?: () => void;
  /** Supplied only to roles permitted to collect, for this exact active contract. */
  collectionHref?: string | null;
  /** Same-room records supplied by the scope-checked controller, SACSI only. */
  historyContent?: ReactNode;
}

export function LeaseWorkbenchInspector(props: LeaseWorkbenchInspectorProps) {
  return (
    <LeaseRentalInspector
      key={`${props.contract?.id ?? "empty"}/${props.initialSection ?? "overview"}`}
      {...props}
    />
  );
}
