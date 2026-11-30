import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});
it("does not report a planned future departure as an invalid historical backfill", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T12:00:00Z"));
  const { scanDailyRentalIssues } = await import("@/features/daily-rentals/daily-rental-audit");
  const scan = (status: string, checkOut: string) =>
    scanDailyRentalIssues({
      dailyBookings: [
        {
          id: "synthetic",
          unit_id: "unit",
          customer_id: "agent",
          check_in: "2026-11-29",
          check_out: checkOut,
          status,
          checkout_mode: "fixed",
          notes: "[历史补录] 合成测试",
          nightly_price_xof: 40000,
          total_amount_xof: 40000,
          final_amount_xof: 40000,
        },
      ],
      units: [
        {
          id: "unit",
          unit_no: "1002",
          status: status === "checked_in" ? "daily_occupied" : "available",
        },
      ],
      payments: [],
      receivables: [],
      cleaningTasks: [],
      ledgerEntries: [],
      auditLogs: [{ entity_id: "synthetic", action: "daily_booking_backfill" }],
    }).filter((issue) => issue.id.startsWith("dr_bf_"));
  expect(scan("checked_in", "2026-12-02")).toEqual([]);
  expect(scan("checked_out", "2026-11-30")).toEqual([]);
  expect(scan("checked_out", "2026-12-02")).toEqual([
    expect.objectContaining({ id: "dr_bf_future_syntheti" }),
  ]);
});
