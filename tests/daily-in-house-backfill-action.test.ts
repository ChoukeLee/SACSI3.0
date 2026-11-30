import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ role: vi.fn(), client: vi.fn(), submit: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({
  requireRole: mocks.role,
  getCurrentUser: vi.fn(),
  hasPermission: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("@/features/finance/finance-operation-service", () => ({
  submitFinanceOperation: mocks.submit,
}));
import { createBackfillBooking } from "@/features/daily-rentals/actions";

const input = {
  unitId: "unit",
  customerId: "agent",
  checkIn: "2026-11-29",
  checkOut: "2026-11-30",
  nightlyPriceXof: 40000,
  prepaidAmountXof: 40000,
  paymentDate: "2026-11-30",
  paymentMethod: "cash" as const,
  reason: "Synthetic missed check-in",
  requestId: "original-request",
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
  vi.resetAllMocks();
  mocks.submit.mockResolvedValue({ success: true });
  mocks.client.mockResolvedValue({
    from: (table: string) => {
      const query = {
        select: vi.fn(() => query),
        eq: vi.fn(() => query),
        maybeSingle: async () => ({
          error: null,
          data:
            table === "customers"
              ? { id: "agent", name: "振咏", is_blacklisted: false }
              : { id: "unit" },
        }),
      };
      return query;
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
});
it("uses the distinct in-house operation with the same request and real payment facts", async () => {
  await createBackfillBooking({ ...input, stayStatus: "checked_in" });
  expect(mocks.role).toHaveBeenCalledWith("admin");
  const { requestId, ...payload } = input;
  expect(mocks.submit).toHaveBeenCalledWith(
    "daily_backfill_in_house",
    { ...payload, stayStatus: "checked_in" },
    requestId,
  );
});
it("retains the old operation and payload for ended backfills", async () => {
  await createBackfillBooking(input);
  const { requestId, ...payload } = input;
  expect(mocks.submit).toHaveBeenCalledWith("daily_backfill", payload, requestId);
});
it("rejects non-administrators before accessing any data or posting money", async () => {
  mocks.role.mockRejectedValueOnce(new Error("forbidden"));
  await expect(createBackfillBooking({ ...input, stayStatus: "checked_in" })).rejects.toThrow(
    "forbidden",
  );
  expect(mocks.client).not.toHaveBeenCalled();
  expect(mocks.submit).not.toHaveBeenCalled();
});
it("rejects today's arrival through the backfill action", async () => {
  expect(
    await createBackfillBooking({ ...input, stayStatus: "checked_in", checkIn: "2026-11-30" }),
  ).toMatchObject({ success: false, rejected: true, error: "backfillMustBePastDate" });
  expect(mocks.submit).not.toHaveBeenCalled();
});
