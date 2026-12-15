import { describe, expect, it } from "vitest";
import type { ReceivableRow, SalePaymentScheduleRow, UnitRow } from "@/types/database";
import { sellableUnitsInScope, suggestSalePayment } from "@/features/sales/sale-form-model";

describe("sale form defaults", () => {
  it("limits the existing apartment and parking options to the active project and building", () => {
    const unit = {
      id: "flat",
      kind: "apartment",
      status: "available",
      building_id: "north",
    } as UnitRow;
    const rows = [
      unit,
      { ...unit, id: "park", kind: "parking", status: "sold" },
      { ...unit, id: "other", building_id: "south" },
      { ...unit, id: "outside", building_id: "other" },
      { ...unit, id: "blocked", status: "locked" },
    ] as UnitRow[];
    const allowed = new Set(["north", "south"]);
    expect(sellableUnitsInScope(rows, allowed, "north").map((row) => row.id)).toEqual([
      "flat",
      "park",
    ]);
    expect(sellableUnitsInScope(rows, allowed, "").map((row) => row.id)).toEqual([
      "flat",
      "park",
      "other",
    ]);
  });

  it("suggests an unpaid balance only for matching managed receipts of the same contract", () => {
    const schedule = {
      sale_contract_id: "sale",
      due_date: "2026-11-30",
      amount_xof: 450000,
    } as SalePaymentScheduleRow;
    const bill = {
      source_type: "sale_contract",
      source_id: "sale",
      due_date: "2026-11-30",
      amount_xof: 450000,
      paid_amount_xof: 125000,
    } as ReceivableRow;
    const excluded = [
      { ...bill, status: "cancelled" },
      { ...bill, source_id: "other" },
      { ...bill, management_status: "historical_pending" },
      { ...bill, due_date: "2026-10-30" },
      { ...bill, amount_xof: 600000 },
    ] as ReceivableRow[];
    expect(suggestSalePayment(schedule, excluded)).toBe(450000);
    expect(suggestSalePayment(schedule, [...excluded, bill])).toBe(325000);
  });
});
