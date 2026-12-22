import { beforeEach, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  single: vi.fn(),
  eq: vi.fn(),
  select: vi.fn(),
  like: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => db }));
vi.mock("@/lib/auth", () => ({ requireRole: vi.fn() }));
vi.mock("@/features/finance/finance-operation-service", () => ({
  submitFinanceOperation: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));

import { createSaleContract } from "@/features/sales/actions";
import {
  recordCombinedLeasePayment,
  recordLeaseFinancialEntry,
} from "@/features/leases/lease-payment-actions";

beforeEach(() => {
  vi.clearAllMocks();
  db.from.mockReturnValue(db);
  db.select.mockReturnValue(db);
  db.eq.mockReturnValue(db);
  db.like.mockResolvedValue({ data: [] });
  db.rpc.mockResolvedValue({
    data: { success: true, reference_no: "sample", contract_id: "sale" },
  });
});

it.each(["SACSI", "CIMAC", "OTHER", undefined])(
  "requires an explicitly sellable SACSI unit before creating a sale (%s)",
  async (code) => {
    db.single.mockResolvedValue({
      data: { unit_no: "101", building: { code: "SACSI11", project: { code, allows_sale: true } } },
    });
    const result = await createSaleContract({
      unitId: "unit",
      customerId: "customer",
      contractNo: "proposal",
      signedDate: "2026-11-09",
      totalAmountXof: 100000,
      paymentPlanType: "full",
      requestId: "sale-request",
    });
    expect(result.success).toBe(code === "SACSI");
    expect(db.rpc).toHaveBeenCalledTimes(code === "SACSI" ? 1 : 0);
    if (code !== "SACSI") expect(db.from).toHaveBeenCalledTimes(1);
  },
);

const payment = {
  contractId: "lease",
  paymentDate: "2026-11-09",
  paidThroughDate: "2026-11-30",
  paymentMethod: "cash",
} as const;

it.each(["rent", "combined"])(
  "reuses the existing contract lookup to restrict %s receipts to SACSI",
  async (kind) => {
    const run = () =>
      kind === "rent"
        ? recordLeaseFinancialEntry({
            ...payment,
            businessType: "rent_income",
            amount: 1000,
            currency: "XOF",
            exchangeRateToXof: 1,
            requestId: "rent-request",
          })
        : recordCombinedLeasePayment({
            ...payment,
            rentAmountXof: 1000,
            propertyAmountXof: 50,
            rentRequestId: "rent-request",
            propertyRequestId: "fee-request",
          });
    db.single.mockResolvedValue({ data: null });
    expect((await run()).success).toBe(false);
    expect(db.rpc).not.toHaveBeenCalled();
    expect(db.from).toHaveBeenCalledTimes(1);
    expect(db.select).toHaveBeenCalledWith(
      expect.stringMatching(/unit:units!inner.*building:buildings!inner.*project:projects!inner/),
    );
    expect(db.eq).toHaveBeenCalledWith("unit.building.project.code", "SACSI");
    db.single.mockResolvedValue({
      data: {
        id: "lease",
        contract_no: "LEASE-101",
        rent_currency: "XOF",
        unit: { unit_no: "101", building: { code: "SACSI11", project: { code: "SACSI" } } },
      },
    });
    expect((await run()).success).toBe(true);
    expect(db.rpc).toHaveBeenCalledTimes(1);
  },
);
