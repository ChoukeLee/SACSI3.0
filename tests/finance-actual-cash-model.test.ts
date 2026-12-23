import { describe, expect, it } from "vitest";
import { buildFinanceActualCash } from "@/features/finance/finance-actual-cash-model";
import type { PaymentRow } from "@/types/database";
import type { OperatingAssetDirectoryData } from "@/features/asset-operations/operating-asset-directory-model";

const payment = {
  id: "p1",
  payment_date: "2026-11-02",
  amount: 100,
  currency: "XOF",
  exchange_rate_to_xof: 1,
  source_type: "lease_contract",
  payment_method: "cash",
  reversal_of_payment_id: null,
  unit_id: "unit",
} as PaymentRow;
const ledger = [
  {
    id: "l1",
    payment_id: "p1",
    entry_date: "2026-11-02",
    direction: "income",
    category: "lease_rent",
    amount_xof: 80,
    building_label: "11#",
    unit_label: "103",
    unit_id: "unit",
  },
  {
    id: "l2",
    payment_id: "p1",
    entry_date: "2026-11-02",
    direction: "liability_in",
    category: "lease_deposit",
    amount_xof: 20,
    building_label: "11#",
    unit_label: "103",
    unit_id: "unit",
  },
];
const scope = { projectId: "sacsi", dateFrom: "2026-11-01", dateTo: "2026-11-30" };
function operations(overrides: Record<string, unknown> = {}) {
  return {
    projectId: "sacsi",
    assets: [{ id: "a1", projectId: "sacsi", unitId: "unit", displayName: "孵化园 B02" }],
    entries: [
      {
        id: "e1",
        assetId: "a1",
        status: "verified",
        kind: "income",
        category: "rent",
        cashDate: "2026-11-02",
        amountNative: 100,
        currency: "XOF",
        bookedAmountXof: 100,
        description: "明确的现金事实",
        ...overrides,
      },
    ],
    canWrite: false,
  } as unknown as OperatingAssetDirectoryData;
}
describe("actual cash proof and identity", () => {
  it.each([
    ["lease_deposit", "liability_in"],
    ["lease_deposit_refund", "liability_out"],
    ["lease_rent_refund", "expense"],
    ["sale_refund", "expense"],
  ])(
    "preserves %s and holds a conflicting receipt even with an asset copy",
    (source, direction) => {
      const input = {
        ...scope,
        ledger: [{ ...ledger[0], category: source, amount_xof: 100, direction }],
        payments: [{ ...payment, source_type: source }],
      };
      const report = buildFinanceActualCash(input);
      expect(report.rows).toHaveLength(1);
      expect(report.incomeXof).toBe(0);
      expect(report.expenseXof).toBe(direction === "expense" ? 100 : 0);
      expect(report.depositInXof).toBe(direction === "liability_in" ? 100 : 0);
      expect(report.depositOutXof).toBe(direction === "liability_out" ? 100 : 0);
      const conflict = buildFinanceActualCash({
        ...input,
        ledger: [{ ...input.ledger[0], direction: "income" }],
        operations: operations(),
        operationLinks: [{ id: "e1", payment_id: "p1", ledger_entry_id: null }],
      });
      expect(conflict).toMatchObject({ rows: [], unverifiedLedgerCount: 2 });
    },
  );
  it("keeps combined apartment receipt rent, annual charges and deposit liability separate", () => {
    const parts = [
      {
        source_type: "cimac_apartment_rent",
        amount: 1050000,
        direction: "income",
        category: "lease_rent",
      },
      {
        source_type: "cimac_apartment_deposit",
        amount: 700000,
        direction: "liability_in",
        category: "lease_deposit",
      },
      {
        source_type: "cimac_apartment_property_fee",
        amount: 360000,
        direction: "income",
        category: "property_fee",
      },
    ];
    const payments = parts.map((p) => ({
      ...payment,
      id: p.source_type,
      source_type: p.source_type,
      amount: p.amount,
    }));
    const entries = parts.map((p) => ({
      ...ledger[0],
      id: `ledger:${p.source_type}`,
      payment_id: p.source_type,
      direction: p.direction,
      category: p.category,
      amount_xof: p.amount,
    }));
    const report = buildFinanceActualCash({ ...scope, ledger: entries, payments });
    expect(report).toMatchObject({
      incomeXof: 1410000,
      rentIncomeXof: 1050000,
      depositInXof: 700000,
      unverifiedLedgerCount: 0,
    });
    expect(report.nativeTotals).toEqual([{ currency: "XOF", incoming: 2110000, outgoing: 0 }]);
    expect(report.rows).toHaveLength(3);
  });
  it("counts one paid apartment receipt's room allocations without treating deposits as rent", () => {
    const payments = ["201", "202", "203"].flatMap((room) =>
      [
        { source_type: "cimac_apartment_rent", amount: 1050000 },
        { source_type: "cimac_apartment_deposit", amount: 700000 },
      ].map((part) => ({
        ...payment,
        ...part,
        id: `${room}:${part.source_type}`,
        unit_id: room,
        source_id: `paid-reservation-${room}`,
        payment_date: "2026-11-17",
      })),
    );
    const entries = payments.map((p) => ({
      ...ledger[0],
      id: `ledger:${p.id}`,
      payment_id: p.id,
      unit_id: p.unit_id,
      unit_label: p.unit_id,
      building_label: "建材城17栋公寓",
      entry_date: p.payment_date,
      direction: p.source_type === "cimac_apartment_rent" ? "income" : "liability_in",
      category: p.source_type === "cimac_apartment_rent" ? "lease_rent" : "lease_deposit",
      amount_xof: p.amount,
    }));
    const report = buildFinanceActualCash({ ...scope, ledger: entries, payments });
    expect(report.rows).toHaveLength(6);
    expect(report).toMatchObject({
      incomeXof: 3150000,
      rentIncomeXof: 3150000,
      depositInXof: 2100000,
      unverifiedLedgerCount: 0,
      unknownBookedCount: 0,
    });
    expect(report.nativeTotals).toEqual([{ currency: "XOF", incoming: 5250000, outgoing: 0 }]);
    // Rent is received in November even though its agreed rental period starts in January.
    expect(report.rows.every((row) => row.date === "2026-11-17")).toBe(true);
  });
  it("counts a payment linked to rent and deposit entries once while keeping their amounts separate", () => {
    const report = buildFinanceActualCash({ ...scope, ledger, payments: [payment] });
    expect(report.rows).toHaveLength(1);
    expect(report.rows[0]).toMatchObject({
      amountNative: 100,
      kind: "mixed",
      bookedAmountXof: 100,
    });
    expect(report).toMatchObject({
      incomeXof: 80,
      rentIncomeXof: 80,
      depositInXof: 20,
      expenseXof: 0,
    });
    expect(report.nativeTotals).toEqual([{ currency: "XOF", incoming: 100, outgoing: 0 }]);
  });
  it.each([
    { payment_id: "p1", ledger_entry_id: null },
    { payment_id: null, ledger_entry_id: "l2" },
  ])(
    "does not count an operating copy linked to a counted payment or its second ledger component: %j",
    (link) => {
      const report = buildFinanceActualCash({
        ...scope,
        ledger,
        payments: [payment],
        operations: operations(),
        operationLinks: [{ id: "e1", ...link }],
      });
      expect(report.rows).toHaveLength(1);
      expect(report.duplicateOperatingCount).toBe(1);
      expect(report.rentIncomeXof).toBe(80);
    },
  );
  it("keeps independent operating cash even when its asset is linked to a unit", () => {
    const report = buildFinanceActualCash({
      ...scope,
      ledger: [],
      payments: [],
      operations: operations(),
    });
    expect(report.rentIncomeXof).toBe(100);
    expect(report.rows[0].operatingAssetId).toBe("a1");
  });
  it("does not turn standalone entries, offset payments or negative corrections into received cash", () => {
    const report = buildFinanceActualCash({
      ...scope,
      ledger: [ledger[0], { ...ledger[0], id: "standalone", payment_id: null }],
      payments: [{ ...payment, amount: -80 }],
    });
    expect(report.rows).toHaveLength(0);
    expect(report.unverifiedLedgerCount).toBe(2);
    const offset = buildFinanceActualCash({
      ...scope,
      ledger,
      payments: [{ ...payment, payment_method: "offset" }],
    });
    expect(offset.rows).toHaveLength(0);
    expect(offset.excludedNonCashCount).toBe(2);
  });
  it("preserves actual foreign cash without inventing an XOF booking for native settlement", () => {
    const report = buildFinanceActualCash({
      ...scope,
      ledger: [{ ...ledger[0], amount_xof: 0, amount_native: 100, currency: "CNY" }],
      payments: [{ ...payment, currency: "CNY", native_settlement: true }],
    });
    expect(report.rows[0]).toMatchObject({
      amountNative: 100,
      currency: "CNY",
      bookedAmountXof: null,
    });
    expect(report.unknownBookedCount).toBe(1);
    expect(report.rentIncomeXof).toBe(0);
    expect(report.costCoverageComplete).toBe(false);
  });
  it("rejects a mixed XOF/native payment including any linked operating copy", () => {
    const report = buildFinanceActualCash({
      ...scope,
      ledger: [
        { ...ledger[0], amount_xof: 100, currency: "XOF" },
        { ...ledger[1], amount_xof: 0, amount_native: 10, currency: "USD" },
      ],
      payments: [payment],
      operations: operations(),
      operationLinks: [{ id: "e1", payment_id: "p1", ledger_entry_id: "l1" }],
    });
    expect(report.rows).toEqual([]);
    expect(report.nativeTotals).toEqual([]);
    expect(report.unverifiedLedgerCount).toBe(3);
  });
  it.each(["XOF", "USD", "CNY"] as const)(
    "requires an exact split to the cent in %s",
    (currency) => {
      const native = currency !== "XOF";
      const input = {
        ...scope,
        ledger: ledger.map((row, i) => ({
          ...row,
          currency,
          amount_xof: native ? 0 : (i + 1) / 10,
          amount_native: native ? (i + 1) / 10 : null,
        })),
      };
      const original = {
        ...payment,
        currency,
        native_settlement: native,
        exchange_rate_to_xof: native ? null : 1,
      };
      const read = (amount: number) =>
        buildFinanceActualCash({ ...input, payments: [{ ...original, amount }] });
      expect(read(0.3).rows).toHaveLength(1);
      for (const amount of [0.29, 0.31]) {
        expect(read(amount)).toMatchObject({ rows: [], unverifiedLedgerCount: 2 });
      }
    },
  );
  it("preserves the XOF posting of a converted CNY receipt at PostgreSQL precision", () => {
    const report = buildFinanceActualCash({
      ...scope,
      ledger: [
        { ...ledger[0], currency: "XOF", amount_native: null, amount_cny: 1, amount_xof: 1.01 },
      ],
      payments: [{ ...payment, currency: "CNY", amount: 1, exchange_rate_to_xof: 1.005 }],
    });
    expect(report.incomeXof).toBe(1.01);
    expect(report.nativeTotals).toEqual([{ currency: "CNY", incoming: 1, outgoing: 0 }]);
    expect(report.unknownBookedCount).toBe(0);
  });
  it("does not use an unmatched payment or incomplete component sum as a verified receipt", () => {
    const report = buildFinanceActualCash({ ...scope, ledger: [ledger[0]], payments: [payment] });
    expect(report.rows).toHaveLength(0);
    expect(report.unverifiedLedgerCount).toBe(1);
  });
  it("uses actual receipt date even when the linked ledger was posted in a different month", () => {
    const report = buildFinanceActualCash({
      ...scope,
      ledger: ledger.map((row) => ({ ...row, entry_date: "2026-10-30" })),
      payments: [payment],
    });
    expect(report.rows[0].date).toBe("2026-11-02");
    expect(report.rentIncomeXof).toBe(80);
  });
  it("excludes the original payment after a cross-month reversal and does not resurrect an operating copy", () => {
    const report = buildFinanceActualCash({
      ...scope,
      ledger,
      payments: [payment],
      reversedPaymentIds: [payment.id],
      operations: operations(),
      operationLinks: [{ id: "e1", payment_id: payment.id, ledger_entry_id: null }],
    });
    expect(report.rows).toHaveLength(0);
    expect(report.incomeXof).toBe(0);
    expect(report.unverifiedLedgerCount).toBe(3);
  });
  it.each(["daily_credit", "daily_payment_pending", "unknown_import"])(
    "does not classify %s as money received merely from a ledger link",
    (source_type) => {
      const report = buildFinanceActualCash({
        ...scope,
        ledger,
        payments: [{ ...payment, source_type }],
      });
      expect(report.rows).toHaveLength(0);
      expect(report.unverifiedLedgerCount).toBe(2);
    },
  );
});

it("shows confirmed extra daily receipts as customer-held cash, never as rental income", () => {
  const extra = {
    ...payment,
    source_type: "daily_payment_pending",
    request_kind: "daily_unallocated_receipt",
    amount: 80000,
  };
  const entry = {
    ...ledger[0],
    direction: "liability_in",
    category: "daily_credit",
    amount_xof: 80000,
  };
  const result = buildFinanceActualCash({ ...scope, payments: [extra], ledger: [entry] });
  expect(result).toMatchObject({
    incomeXof: 0,
    rentIncomeXof: 0,
    depositInXof: 80000,
    unverifiedLedgerCount: 0,
  });
  expect(result.rows).toHaveLength(1);
  for (const patch of [{ request_kind: null }, { source_type: "unknown" }]) {
    expect(
      buildFinanceActualCash({ ...scope, payments: [{ ...extra, ...patch }], ledger: [entry] })
        .unverifiedLedgerCount,
    ).toBe(1);
  }
  expect(
    buildFinanceActualCash({
      ...scope,
      payments: [extra],
      ledger: [{ ...entry, direction: "income" }],
    }).unverifiedLedgerCount,
  ).toBe(1);
});
