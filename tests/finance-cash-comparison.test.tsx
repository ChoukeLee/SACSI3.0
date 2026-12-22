// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import {
  buildFinanceActualCash,
  type ActualCashEvidence,
} from "@/features/finance/finance-actual-cash-model";
import { compareCashAndLedger } from "@/features/finance/finance-cash-comparison";
import { CashComparisonView } from "@/features/finance/finance-cash-comparison-view";
import { loadCashComparison } from "@/features/finance/finance-cash-comparison-server";
import type { FinanceReadResult } from "@/features/finance/finance-read";
import type { PaymentRow } from "@/types/database";

const mock = vi.hoisted(() => ({ rpc: vi.fn(), read: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mock.rpc }) }));
vi.mock("@/features/finance/finance-actual-cash-server", () => ({
  getCashWithEvidence: mock.read,
}));
const scope = { projectId: "A", dateFrom: "2026-11-01", dateTo: "2026-11-30" };
const day = "2026-11-03";
const payment = {
  id: "p1",
  payment_date: day,
  amount: 710000,
  currency: "XOF",
  exchange_rate_to_xof: 1,
  source_type: "lease_contract",
  payment_method: "cash",
} as PaymentRow;
const rent = {
  id: "l1",
  payment_id: "p1",
  entry_date: day,
  direction: "income",
  category: "lease_rent",
  amount_xof: 600000,
  building_label: "Building",
  unit_label: "109",
};
const fee = { ...rent, id: "l2", category: "property_fee", amount_xof: 40000 };
const deposit = {
  ...rent,
  id: "l3",
  category: "lease_deposit",
  direction: "liability_in",
  amount_xof: 70000,
};
const operation = {
  id: "entry",
  assetId: "warehouse",
  amountNative: 300000,
  currency: "XOF",
  cashDate: day,
  kind: "income",
  status: "verified",
  category: "rent",
  bookedAmountXof: 300000,
  description: "private note",
  sourceRef: "private evidence",
};
const operations = {
  projectId: "A",
  assets: [{ id: "warehouse", projectId: "A", displayName: "B02" }],
  entries: [
    operation,
    { ...operation, id: "dup", amountNative: 40000, bookedAmountXof: 40000 },
    { ...operation, id: "unverified", status: "pending" },
    { ...operation, id: "invalid", status: "voided" },
  ],
} as unknown as ActualCashEvidence["operations"];
const base: ActualCashEvidence = {
  ...scope,
  ledger: [rent, fee, deposit],
  payments: [payment],
  operations,
  operationLinks: [{ id: "dup", payment_id: null, ledger_entry_id: "l2" }],
};
function journal(
  rows: FinanceReadResult["rows"],
  income: number,
  liability_in = 0,
  expense = 0,
  liability_out = 0,
): FinanceReadResult {
  return {
    kind: "ledger",
    page: 1,
    pageSize: 50,
    total: rows.length,
    rows,
    summary: { income, expense, liability_in, liability_out },
  };
}
const full = journal(base.ledger, 640000, 70000);
const compare = (input: ActualCashEvidence = base, report = full) =>
  compareCashAndLedger(buildFinanceActualCash(input), input, report);

describe("cash bridge and source attribution", () => {
  const daily: PaymentRow = {
    ...payment,
    source_id: "booking",
    source_type: "daily_booking",
    request_kind: "daily_payment",
    unit_id: "u1",
    amount: 100,
  };
  const incoming = { ...rent, unit_id: "u1", category: "daily_rental", amount_xof: 100 };
  const partial = {
    ...daily,
    id: "r",
    amount: -30,
    request_kind: "daily_partial_refund",
    reversal_of_payment_id: daily.id,
  };
  const outgoing = {
    ...incoming,
    id: "expense",
    payment_id: "r",
    direction: "expense",
    amount_xof: 30,
  };
  it.each([100, 30])(
    "preserves the daily receipt and the actual refund of %i as distinct cash events",
    (amount) => {
      const refund =
        amount === 100
          ? {
              ...partial,
              amount: -amount,
              request_kind: "daily_refund",
              reversal_of_payment_id: null,
            }
          : partial;
      const ledger = [incoming, { ...outgoing, amount_xof: amount }];
      const evidence = { ...scope, ledger, payments: [daily, refund] };
      const cash = buildFinanceActualCash(evidence);
      expect(cash).toMatchObject({
        incomeXof: 100,
        expenseXof: amount,
        unverifiedLedgerCount: 0,
        nativeTotals: [{ currency: "XOF", incoming: 100, outgoing: amount }],
      });
      expect(cash.rows.find((row) => row.paymentId === "r")).toMatchObject({
        dailyRefund: refund.request_kind,
        kind: "expense",
        amountNative: amount,
        cashDirection: "out",
      });
      const comparison = compare(evidence, journal(ledger, 100, 0, amount));
      expect(comparison.lines.map((row) => row.reason)).toEqual(["matched", "matched"]);
      expect(comparison.difference).toMatchObject({ income: 0, expense: 0 });
    },
  );
  it("uses an earlier original only to validate this month's partial refund", () => {
    const original = { ...daily, payment_date: "2026-10-31" };
    const evidence = { ...scope, ledger: [outgoing], payments: [partial, original] };
    expect(buildFinanceActualCash(evidence)).toMatchObject({
      incomeXof: 0,
      expenseXof: 30,
      expenseReceiptCount: 1,
      unverifiedLedgerCount: 0,
    });
    expect(compare(evidence, journal([outgoing], 0, 0, 30)).lines[0].reason).toBe("matched");
  });
  it("keeps a real correction and its original out of cash", () => {
    const correction = { ...partial, amount: -100, request_kind: "daily_reversal" };
    const ledger = [incoming, { ...outgoing, amount_xof: 100 }];
    const evidence = { ...scope, ledger, payments: [daily, correction] };
    expect(buildFinanceActualCash(evidence).rows).toHaveLength(0);
    expect(compare(evidence, journal(ledger, 100, 0, 100)).lines.map((row) => row.reason)).toEqual([
      "reversed",
      "reversed",
    ]);
  });
  it.each([
    { source_id: "other" },
    { unit_id: "other" },
    { amount: 20 },
    { amount: 100.01 },
    { currency: "USD" },
    { request_kind: "daily_reversal" },
    { payment_method: "offset" },
    { reversal_of_payment_id: "another" },
  ] as Partial<PaymentRow>[])(
    "does not accept a partial refund with incompatible evidence %j",
    (patch) => {
      const cash = buildFinanceActualCash({
        ...scope,
        ledger: [outgoing],
        payments: [{ ...daily, ...patch }, partial],
      });
      expect(cash.rows).toHaveLength(0);
      expect(cash.unverifiedLedgerCount).toBe(1);
    },
  );
  it.each([
    { amount_xof: 31 },
    { direction: "income" },
    { category: "lease_rent" },
    { unit_id: "other" },
  ])("rejects a mismatched refund posting %j", (patch) => {
    const cash = buildFinanceActualCash({
      ...scope,
      ledger: [{ ...outgoing, ...patch }],
      payments: [daily, partial],
    });
    expect(cash.rows).toHaveLength(0);
    expect(cash.unverifiedLedgerCount).toBe(1);
  });
  it("counts all split components, removes only explicit linked copies and never serializes raw proof", () => {
    const data = compare();
    expect(data.actual).toEqual({
      income: 940000,
      expense: 0,
      liability_in: 70000,
      liability_out: 0,
    });
    expect(data.payments.income).toBe(640000);
    expect(data.operations.income).toBe(300000);
    expect(data.difference.income).toBe(300000);
    expect(data.difference.liability_in).toBe(0);
    expect(data.lines.filter((row) => row.reason === "matched")).toHaveLength(3);
    expect(data.lines.find((row) => row.reason === "duplicate")).toMatchObject({
      ledgerId: "l2",
      cashXof: null,
      journalXof: null,
    });
    expect(data.lines.map((row) => row.reason)).toEqual(
      expect.arrayContaining(["voided", "pending", "operating"]),
    );
    expect(JSON.stringify(data)).not.toContain("private");
  });
  it("compares payment dates versus posting dates without assuming that journal-only entries have been collected", () => {
    const later = { ...rent, id: "other", payment_id: "other", amount_xof: 150000 };
    const input = {
      ...base,
      operations: null,
      ledger: [{ ...rent, entry_date: "2026-10-31" }, fee, deposit],
    };
    const data = compare(input, journal([later, fee, deposit], 190000, 70000));
    expect(data.difference.income).toBe(450000);
    expect(data.lines.find((row) => row.reason === "journalOnly")).toMatchObject({
      cashXof: null,
      journalXof: 150000,
      cashDate: null,
    });
    expect(data.lines.find((row) => row.reason === "shifted")).toMatchObject({
      cashXof: 600000,
      journalXof: null,
      journalDate: "2026-10-31",
    });
  });
  it("separates noncash, reversals, negative corrections, actual deposit refunds and unsupported standalone entries", () => {
    const offset = { ...rent, id: "offset", payment_id: null, category: "sale_internal_offset" };
    const adjustment = { ...rent, id: "neg", payment_id: "p2", amount_xof: -600000 };
    const refund = {
      ...rent,
      id: "refund",
      payment_id: "p3",
      amount_xof: 100,
      direction: "liability_out",
      category: "lease_deposit_refund",
    };
    const unsupported = { ...fee, id: "standalone", payment_id: null };
    const ledger = [rent, offset, adjustment, refund, unsupported];
    const data = compare(
      {
        ...scope,
        ledger,
        payments: [
          { ...payment, amount: 600000 },
          { ...payment, id: "p2", amount: -600000, reversal_of_payment_id: "p1" },
          { ...payment, id: "p3", source_type: "lease_deposit_refund", amount: 100 },
        ],
      },
      journal(ledger, 40000, 0, 0, 100),
    );
    expect(data.lines.filter((row) => row.reason === "reversed")).toHaveLength(2);
    expect(data.lines.find((row) => row.reason === "noncash")).toMatchObject({
      journalXof: null,
      cashXof: null,
    });
    expect(data.lines.find((row) => row.reason === "unlinked")?.journalXof).toBe(40000);
    expect(data.actual.liability_out).toBe(100);
    expect(data.difference.income).toBe(-40000);
  });
  it.each(["CNY", "USD"] as const)(
    "keeps native %s separate from XOF and labels it in both languages",
    (currency) => {
      const ledger = [{ ...rent, amount_xof: 0, amount_native: 100.01, currency }];
      const data = compare(
        {
          ...scope,
          ledger,
          payments: [{ ...payment, amount: 100.01, currency, native_settlement: true }],
        },
        journal(ledger, 0),
      );
      expect(data.lines[0]).toMatchObject({
        amount: 100.01,
        currency,
        cashXof: null,
        journalXof: null,
        cashNative: 100.01,
        journalNative: 100.01,
      });
      expect(data.native).toEqual([
        {
          currency,
          direction: "income",
          journal: 100.01,
          payments: 100.01,
          operations: 0,
          actual: 100.01,
          difference: 0,
        },
      ]);
      for (const locale of ["zh", "fr"] as const) {
        const html = renderToStaticMarkup(
          <CashComparisonView locale={locale} comparison={data} href="/finance" />,
        );
        expect(html).toContain(currency);
        expect(html).toContain(
          locale === "zh" ? "收支与分录核对" : "Rapprocher paiements et écritures",
        );
      }
    },
  );
  it("keeps operation-only CNY, native USD and verified XOF in three different totals", () => {
    const ledger = [
      ...base.ledger,
      {
        ...rent,
        id: "usd-ledger",
        payment_id: "usd",
        currency: "USD",
        amount_xof: 0,
        amount_native: 22.4,
      },
    ];
    const input = {
      ...base,
      ledger,
      payments: [
        payment,
        {
          ...payment,
          id: "usd",
          amount: 22.4,
          currency: "USD",
          native_settlement: true,
        } as PaymentRow,
      ],
      operations: {
        ...operations,
        entries: [{ ...operation, amountNative: 3.2, currency: "CNY", bookedAmountXof: null }],
      } as ActualCashEvidence["operations"],
    };
    const data = compare(input, journal(ledger, 640000, 70000));
    expect(data.native).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ currency: "CNY", actual: 3.2, journal: 0, difference: 3.2 }),
        expect.objectContaining({ currency: "USD", actual: 22.4, journal: 22.4, difference: 0 }),
      ]),
    );
    expect(data.actual.income).toBe(640000);
    expect(data.difference.income).toBe(0);
    expect(() => compare(input, { ...journal(ledger, 640000, 70000), nativeSummary: [] })).toThrow(
      "CashComparisonUnavailable",
    );
  });
  it("does not invent a matched USD receipt from a native line on an XOF payment", () => {
    const ledger = [
      { ...rent, amount_xof: 100, currency: "XOF" },
      { ...fee, amount_xof: 0, amount_native: 10, currency: "USD" },
    ];
    const result = compare(
      { ...scope, ledger, payments: [{ ...payment, amount: 100 }] },
      journal(ledger, 100),
    );
    expect(result.lines.every((line) => line.reason === "review")).toBe(true);
    expect(result.actual.income).toBe(0);
    expect(result.difference.income).toBe(-100);
    expect(result.native).toEqual([
      expect.objectContaining({ currency: "USD", journal: 10, actual: 0, difference: -10 }),
    ]);
  });
  it("requires the exact original amount in both the payment and the comparison snapshot", () => {
    const ledger = [{ ...rent, amount_xof: 0, amount_native: 10, currency: "USD" }];
    const paid = {
      ...payment,
      currency: "USD" as const,
      amount: 10.01,
      native_settlement: true,
      exchange_rate_to_xof: null,
    };
    const input = { ...scope, ledger, payments: [paid] };
    const report = journal(ledger, 0);
    const result = compare(input, report);
    expect(result.lines[0].reason).toBe("review");
    expect(result.native[0]).toMatchObject({ actual: 0, journal: 10, difference: -10 });
    const prior = buildFinanceActualCash({ ...input, payments: [{ ...paid, amount: 10 }] });
    expect(() => compareCashAndLedger(prior, input, report)).toThrow("CashComparisonUnavailable");
    const stale = buildFinanceActualCash({
      ...input,
      ledger: [{ ...ledger[0], amount_native: 10.01 }],
    });
    expect(() => compareCashAndLedger(stale, input, report)).toThrow("CashComparisonUnavailable");
  });
  it("reconciles a historically converted CNY payment only in XOF even with amount_cny", () => {
    const ledger = [
      { ...rent, currency: "XOF", amount_native: null, amount_cny: 100, amount_xof: 8000 },
    ];
    const input = {
      ...scope,
      ledger,
      payments: [{ ...payment, currency: "CNY" as const, amount: 100, exchange_rate_to_xof: 80 }],
    };
    const result = compare(input, journal(ledger, 8000));
    expect(result.lines[0]).toMatchObject({ reason: "matched", currency: "XOF", cashXof: 8000 });
    expect(result.native).toEqual([]);
    expect(result.actual.income).toBe(8000);
    expect(result.difference.income).toBe(0);
  });
  it("does not leak a second building's part for an ambiguous receipt", () => {
    const input = {
      ...scope,
      ledger: [
        { ...rent, effective_building_id: "b1" },
        { ...fee, effective_building_id: "b2", unit_label: "Other building" },
      ],
      payments: [],
      ambiguousPaymentIds: ["p1"],
    };
    const data = compareCashAndLedger(
      buildFinanceActualCash(input),
      input,
      journal([rent], 600000),
      "b1",
    );
    expect(data.lines).toHaveLength(1);
    expect(data.lines[0].reason).toBe("multipleBuildings");
    expect(JSON.stringify(data)).not.toContain("Other building");
  });
  it("rejects changed summaries, incomplete pages, stale evidence and inconsistent scopes", () => {
    for (const report of [
      { ...full, total: 80 },
      journal([rent, fee, deposit], 639999, 70000),
      journal([rent, fee, { ...deposit, unit_id: "new" }], 640000, 70000),
      journal([rent, rent, deposit], 1200000, 70000),
    ]) {
      expect(() => compare(base, report)).toThrow("CashComparisonUnavailable");
    }
    expect(() =>
      compareCashAndLedger(buildFinanceActualCash(base), { ...base, projectId: "foreign" }, full),
    ).toThrow("CashComparisonUnavailable");
  });
});

describe("on-demand server comparison", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mock.read.mockResolvedValue({ cash: buildFinanceActualCash(base), evidence: base });
    mock.rpc.mockResolvedValue({ error: null, data: full });
  });
  it("uses the entire scope once when only a page was provided and reuses a complete report", async () => {
    const complete = await loadCashComparison(scope, full);
    expect(mock.rpc).not.toHaveBeenCalled();
    const partial = await loadCashComparison(scope, { ...full, rows: [rent] });
    expect(mock.rpc).toHaveBeenCalledExactlyOnceWith("finance_read_rpc", {
      p_kind: "ledger",
      p_page: 1,
      p_export: true,
      p_filters: scope,
    });
    expect(partial.comparison).toEqual(complete.comparison);
    expect(partial.comparison?.difference.income).toBe(300000);
  });
  it("preserves actual cash without substituting a zero difference when the ledger fails", async () => {
    mock.rpc.mockResolvedValueOnce({ data: null, error: { code: "timeout" } });
    const response = await loadCashComparison(scope);
    expect(response.cash.incomeXof).toBe(940000);
    expect(response.comparison).toBeNull();
    expect(
      renderToStaticMarkup(
        <CashComparisonView locale="zh" comparison={response.comparison} href="/finance" />,
      ),
    ).toContain("暂不显示差额");
  });
  it("refuses a changed posting or native summary even if IDs and XOF totals are unchanged", async () => {
    const changed = await loadCashComparison(scope, {
      ...full,
      rows: [{ ...rent, payment_id: "new" }],
    });
    expect(changed.comparison).toBeNull();
    const native = await loadCashComparison(scope, {
      ...full,
      rows: [rent],
      nativeSummary: [{ currency: "USD", income: 50 }] as FinanceReadResult["nativeSummary"],
    });
    expect(native.comparison).toBeNull();
  });
  it("does not read an unauthorized ledger", async () => {
    mock.read.mockRejectedValueOnce(new Error("ActualCashScopeUnavailable"));
    await expect(loadCashComparison(scope)).rejects.toThrow("ActualCashScopeUnavailable");
    expect(mock.rpc).not.toHaveBeenCalled();
  });
});
