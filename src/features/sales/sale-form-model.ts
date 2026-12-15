import type { Locale } from "@/lib/i18n";
import type { SalePaymentScheduleRow, UnitRow, ReceivableRow } from "@/types/database";
import type { createSaleContract, recordSalePaymentAtomic } from "./actions";

export type SaleCreateInput = Omit<Parameters<typeof createSaleContract>[0], "requestId">;
export type SalePaymentInput = Omit<
  Parameters<typeof recordSalePaymentAtomic>[0],
  "contractId" | "requestId"
>;
export type SaleFormProps = {
  locale: Locale;
  error: string;
  saving: boolean;
  onCancel: () => void;
};

export function sellableUnitsInScope(
  units: UnitRow[],
  scopeBuildingIds: ReadonlySet<string>,
  activeBuildingId: string,
) {
  return units.filter(
    (u) =>
      scopeBuildingIds.has(u.building_id) &&
      (!activeBuildingId || u.building_id === activeBuildingId) &&
      (u.kind === "apartment" || u.kind === "parking") &&
      (u.status === "available" || u.status === "sold"),
  );
}

// This is an editable suggestion only. The server validates the selected schedule and payment.
export function suggestSalePayment(schedule: SalePaymentScheduleRow, receivables: ReceivableRow[]) {
  const match = receivables.find(
    (row) =>
      row.source_type === "sale_contract" &&
      row.source_id === schedule.sale_contract_id &&
      row.status !== "cancelled" &&
      (row.management_status ?? "managed") === "managed" &&
      row.due_date === schedule.due_date &&
      Math.abs(Number(row.amount_xof) - Number(schedule.amount_xof)) < 1,
  );
  return match
    ? Number(match.amount_xof) - Number(match.paid_amount_xof)
    : Number(schedule.amount_xof);
}
