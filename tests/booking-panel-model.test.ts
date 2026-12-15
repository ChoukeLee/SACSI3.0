import { describe, expect, it } from "vitest";
import {
  bookingPaymentSummary,
  checkoutQuote,
  stayNights,
} from "@/features/daily-rentals/booking-panel-model";

describe("daily booking draft previews", () => {
  it("excludes departure and shares the same UTC night count across forms", () => {
    expect(stayNights("2026-10-20", "2026-10-21")).toBe(1);
    expect(stayNights("2028-02-28", "2028-03-01")).toBe(2);
    expect(stayNights("2026-10-20", "")).toBe(0);
    expect(stayNights("2026-10-20", "2026-10-20")).toBe(0);
    expect(stayNights("2026-10-20", "2026-10-18")).toBe(0);
  });

  it("previews the original nightly price and manual discount without a negative bill", () => {
    const booking = {
      check_in: "2026-10-20",
      nightly_price_xof: 40000,
      manual_discount_amount_xof: 45000,
    };
    expect(checkoutQuote(booking, "2026-10-22")).toEqual({ nights: 2, gross: 80000, final: 35000 });
    expect(checkoutQuote(booking, "2026-10-21").final).toBe(0);
  });

  it("nets the current booking only, keeps reversal evidence separate from actual refunds and preserves input order", () => {
    const payments = [
      { id: "first", source_id: "stay", amount: 20000, payment_date: "2026-10-19" },
      { id: "another", source_id: "other", amount: 65000, payment_date: "2026-10-20" },
      {
        id: "reverse",
        source_id: "stay",
        amount: -20000,
        payment_date: "2026-10-20",
        reversal_of_payment_id: "first",
      },
      { id: "second", source_id: "stay", amount: 47000, payment_date: "2026-10-20" },
      {
        id: "refund",
        source_id: "stay",
        amount: -7000,
        payment_date: "2026-10-21",
        request_kind: "daily_refund",
      },
    ];
    const summary = bookingPaymentSummary(payments, "stay");
    expect(summary.totalPaid).toBe(40000);
    expect(summary.positiveBookingPayments.map((row) => row.id)).toEqual(["second", "first"]);
    expect(summary.actualRefunds.map((row) => row.id)).toEqual(["refund"]);
    expect(summary.reversedPaymentIds).toEqual(new Set(["first"]));
    expect(payments[0].id).toBe("first");
    expect(bookingPaymentSummary(payments).bookingPayments).toHaveLength(0);
  });
});
