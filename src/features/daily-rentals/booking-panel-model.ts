import type { Locale } from "@/lib/i18n";
import type { UnitRow, DailyBookingRow } from "@/types/database";
import type { UnitStatus } from "@/types/domain";
import type { CustomerSummary } from "./customer-summary";
import type { DailyOperationSnapshot } from "./actions";

export interface BookingPanelProps {
  suspended?: boolean;
  onRetryWindow?: () => void;
  booking: DailyBookingRow | null;
  unitId: string | null;
  defaultDate?: string;
  defaultCheckOut?: string;
  units: UnitRow[];
  customers: CustomerSummary[];
  cleaningTasks: {
    id: string;
    unit_id: string;
    daily_booking_id: string | null;
    is_completed: boolean;
    completed_at?: string | null;
  }[];
  payments: {
    id: string;
    source_id: string;
    amount: number;
    payment_date: string;
    reversal_of_payment_id?: string | null;
    request_kind?: string | null;
  }[];
  locale: Locale;
  onClose: () => void;
  onChanged: () => void;
  onBookingCreated?: (booking: DailyBookingRow) => void;
  onCleaningTaskCompleted?: (taskId: string, unitId: string, status: UnitStatus) => void;
  onOperationSnapshot?: (snapshot: DailyOperationSnapshot) => void;
  backfillMode?: boolean;
  readOnly?: boolean;
  canCorrectCheckin?: boolean;
  canCorrectCheckout?: boolean;
}
export type DailyPricedUnit = UnitRow & { daily_rental_price_xof?: number | null };

export type AdvancedTask =
  "payment" | "discount" | "extend" | "changeCheckout" | "fixedCheckout" | "correction" | null;

export type RunPanelAction = (
  action: () => Promise<{ success: boolean; error?: string; data?: DailyOperationSnapshot } | void>,
  options?: { closeOnSuccess?: boolean; clearAdvancedTask?: boolean },
) => Promise<void>;

// Drafts may be incomplete. The one-night minimum in calculateBilling applies only to an actual stay.
export function stayNights(arrival: string, departure: string) {
  if (!arrival || !departure) return 0;
  const duration = Date.parse(departure) - Date.parse(arrival);
  return Number.isFinite(duration) ? Math.max(0, Math.round(duration / 86400000)) : 0;
}

// Used only to preview a date change. The server validates the operation and returns the bill.
export function checkoutQuote(
  booking: Pick<DailyBookingRow, "check_in" | "nightly_price_xof" | "manual_discount_amount_xof">,
  departure: string,
) {
  const nights = stayNights(booking.check_in, departure);
  const gross = nights * Number(booking.nightly_price_xof ?? 0);
  const final = Math.max(0, gross - Number(booking.manual_discount_amount_xof ?? 0));
  return { nights, gross, final };
}

export function bookingPaymentSummary(payments: BookingPanelProps["payments"], bookingId?: string) {
  const bookingPayments = payments.filter((p) => p.source_id === bookingId);
  const totalPaid = bookingPayments.reduce((s, p) => s + Number(p.amount), 0);
  const actualRefunds = bookingPayments.filter((p) => p.request_kind === "daily_refund");
  const reversedPaymentIds = new Set(
    bookingPayments.map((payment) => payment.reversal_of_payment_id).filter(Boolean),
  );
  const positiveBookingPayments = bookingPayments
    .filter((payment) => Number(payment.amount) > 0)
    .sort((left, right) => right.payment_date.localeCompare(left.payment_date));
  return { bookingPayments, totalPaid, actualRefunds, reversedPaymentIds, positiveBookingPayments };
}
