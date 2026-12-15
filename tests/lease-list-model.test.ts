import { describe, expect, it } from "vitest";
import type { LeaseContractRow, ReceivableRow, UnitRow } from "@/types/database";
import { indexLeaseBills, buildLeaseAttention } from "@/features/leases/lease-list-model";

const receivable = (patch: Partial<ReceivableRow> = {}) =>
  ({
    source_type: "lease_contract",
    source_id: "current",
    amount_xof: 100000,
    paid_amount_xof: 25000,
    due_date: "2026-12-12",
    ...patch,
  }) as ReceivableRow;

describe("long lease floor balances and collection reminders", () => {
  it("excludes unrelated, cancelled, historical and unmanaged bills from the shared index", () => {
    const managed = receivable();
    const other = receivable({ source_id: "other" });
    const index = indexLeaseBills([
      managed,
      other,
      receivable({ source_type: "sale_contract" }),
      receivable({ status: "cancelled" }),
      receivable({ management_status: "historical_pending" }),
      receivable({ management_status: "excluded" }),
    ]);
    expect(index.get("current")).toEqual([managed]);
    expect(index.get("other")).toEqual([other]);
  });
  it("ignores terminated and out-of-scope units and never derives remote due dates from partial local rows", () => {
    const active = { id: "current", unit_id: "room", status: "active" } as LeaseContractRow;
    const input = {
      filteredByBuilding: [
        active,
        { ...active, id: "missing", unit_id: "other" },
        { ...active, id: "closed", status: "terminated" as const },
      ],
      unitMap: new Map([
        ["room", { id: "room", kind: "parking", building_id: "building" } as UnitRow],
      ]),
      customerMap: new Map(),
      buildingMap: new Map(),
      today: "2026-12-15",
      bills: indexLeaseBills([
        receivable(),
        receivable({ source_id: "missing" }),
        receivable({ source_id: "closed" }),
      ]),
    };
    const local = buildLeaseAttention({ ...input, remote: false });
    expect(local.overdue).toHaveLength(1);
    expect(local.overdue[0]).toMatchObject({
      amount: 75000,
      days: -3,
      contract: { id: "current" },
    });
    const remote = buildLeaseAttention({ ...input, remote: true });
    expect(remote.overdue).toHaveLength(0);
    expect(remote.coverage).toHaveLength(1);
    expect(remote.coverage[0].amount).toBeNull();
  });
});
