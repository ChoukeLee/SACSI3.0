import { beforeEach, describe, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ rpc: vi.fn(), requireRole: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ requireRole: mocks.requireRole }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc: mocks.rpc }) }));
import {
  getFinanceActualCash,
  getCashWithEvidence,
} from "@/features/finance/finance-actual-cash-server";

const projectId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const buildingId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const scope = { projectId, dateFrom: "2026-11-01", dateTo: "2026-11-30" };
const payment = {
  id: "p1",
  amount: 100,
  currency: "XOF",
  exchange_rate_to_xof: 1,
  payment_date: "2026-11-02",
  source_type: "lease_rent",
  unit_id: "u1",
  payment_method: "cash",
  reversal_of_payment_id: null,
};
const posting = {
  id: "l1",
  payment_id: "p1",
  entry_date: "2026-10-30",
  effective_building_id: buildingId,
  direction: "income",
  category: "lease_rent",
  amount_xof: 100,
  unit_id: "u1",
  building_id: buildingId,
};
const snapshot = {
  ...scope,
  buildingId: null,
  summary: false,
  income: 0,
  rentIncome: 0,
  rentCount: 0,
  operations: { projectId, assets: [], entries: [], canWrite: false },
  operationLinks: [],
  ledger: [posting],
  payments: [payment],
  reversedPaymentIds: [],
  ambiguousPaymentIds: [],
};
beforeEach(() => {
  vi.resetAllMocks();
  mocks.rpc.mockResolvedValue({ data: snapshot, error: null });
});
describe("SACSI actual cash snapshot", () => {
  it("uses one request, preserving the actual payment date across posting months", async () => {
    const { cash, evidence } = await getCashWithEvidence(scope);
    expect(mocks.requireRole).toHaveBeenCalledWith("admin", "boss", "finance");
    expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith("finance_actual_cash_evidence_rpc", {
      p_project_id: projectId,
      p_building_id: null,
      p_date_from: scope.dateFrom,
      p_date_to: scope.dateTo,
      p_summary: false,
    });
    expect(cash.rentIncomeXof).toBe(100);
    expect(cash.rows[0].date).toBe("2026-11-02");
    expect(evidence?.ledger[0].entry_date).toBe("2026-10-30");
  });
  it("passes the authorized building to the database and excludes ambiguous payments", async () => {
    mocks.rpc.mockResolvedValue({
      data: { ...snapshot, buildingId, payments: [], ambiguousPaymentIds: ["p1"] },
    });
    const result = await getFinanceActualCash({ ...scope, buildingId });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "finance_actual_cash_evidence_rpc",
      expect.objectContaining({ p_building_id: buildingId }),
    );
    expect(result.rentIncomeXof).toBe(0);
    expect(result.unverifiedLedgerCount).toBe(1);
  });
  it("excludes cross-month reversal identities", async () => {
    mocks.rpc.mockResolvedValue({ data: { ...snapshot, reversedPaymentIds: ["p1"] } });
    const result = await getFinanceActualCash(scope);
    expect(result.rows).toHaveLength(0);
    expect(result.unverifiedLedgerCount).toBe(1);
  });
  it("combines compact XOF income with detailed exceptions only on the dashboard", async () => {
    mocks.rpc.mockResolvedValue({
      data: { ...snapshot, summary: true, income: 400, rentIncome: 250, rentCount: 3 },
    });
    const result = await getFinanceActualCash({ ...scope, summaryOnly: true });
    expect(result).toMatchObject({
      incomeXof: 500,
      rentIncomeXof: 350,
      rentReceiptCount: 4,
      nativeTotals: [{ currency: "XOF", incoming: 500, outgoing: 0 }],
      rows: [],
    });
    expect(mocks.rpc).toHaveBeenCalledWith(
      "finance_actual_cash_evidence_rpc",
      expect.objectContaining({ p_summary: true }),
    );
    await expect(getCashWithEvidence(scope)).rejects.toThrow("ActualCashReadUnavailable");
  });
  it.each([
    { projectId: "other" },
    { buildingId },
    { dateFrom: "2026-11-04" },
    { income: 100 },
    { operations: { ...snapshot.operations, projectId: "other" } },
    { payments: [] },
    { ledger: [posting, posting] },
    { operationLinks: [{ id: "missing" }] },
    { ambiguousPaymentIds: ["p1"] },
  ])("rejects inconsistent evidence %j", async (patch) => {
    mocks.rpc.mockResolvedValue({ data: { ...snapshot, ...patch } });
    await expect(getFinanceActualCash(scope)).rejects.toThrow("ActualCashReadUnavailable");
  });
  it("does not fall back to a wider project on denial", async () => {
    mocks.rpc.mockResolvedValue({ error: { code: "42501" } });
    await expect(getFinanceActualCash(scope)).rejects.toThrow("ActualCashScopeUnavailable");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });
});
