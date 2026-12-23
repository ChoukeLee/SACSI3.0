import { useState } from "react";
import { Printer, Percent, Trash2, WalletCards, CalendarClock, ChevronDown } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { formatXof, cn } from "@/lib/utils";
import { statusDisplayLabel } from "@/lib/display-labels";
import { Button } from "@/components/ui/button";
import type { DailyBookingRow } from "@/types/database";
import type { CustomerSummary } from "./customer-summary";
import { getLodgingBusinessTypeLabel, getLodgingBusinessTypeClass } from "./booking-presentation";
import { printDailyReceipt } from "@/features/print";
import { getDailyLodgingBusinessType } from "./daily-rental-policy";
import { BookingNotesEditor } from "./booking-notes-editor";
import type { DailyPricedUnit, bookingPaymentSummary } from "./booking-panel-model";
import type { BillingResult } from "./billing";

export function BookingDetailSummary({
  booking,
  bookingCustomer,
  selectedUnit,
  locale,
  billing,
  readOnly,
  outstanding,
  summary,
  onReverse,
}: {
  booking: DailyBookingRow;
  bookingCustomer?: CustomerSummary | null;
  selectedUnit: DailyPricedUnit | null;
  locale: Locale;
  billing: BillingResult | null;
  readOnly: boolean;
  outstanding: number;
  summary: ReturnType<typeof bookingPaymentSummary>;
  onReverse: (payment: { id: string; amount: number }) => void;
}) {
  const t = dictionaries[locale].dailyRentals;
  const [showPaymentHistory, setShowPaymentHistory] = useState(false);
  const { totalPaid, positiveBookingPayments, reversedPaymentIds, actualRefunds } = summary;
  const hasOutstandingBalance = outstanding > 0;
  const lodgingBusinessType =
    booking && billing
      ? getDailyLodgingBusinessType({
          status: booking.status as
            "pending_review" | "confirmed" | "checked_in" | "checked_out" | "cancelled",
          checkoutMode: booking.checkout_mode,
          paidAmount: totalPaid,
          finalAmount: billing.finalAmount,
        })
      : null;
  const lodgingBusinessLabel = lodgingBusinessType
    ? getLodgingBusinessTypeLabel(lodgingBusinessType, locale)
    : null;
  const lodgingBusinessToneClass = lodgingBusinessType
    ? getLodgingBusinessTypeClass(lodgingBusinessType)
    : "";
  return (
    <>
      <section className="border-b border-border pb-4">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <p className="truncate text-base font-semibold text-foreground">
              {bookingCustomer?.name ??
                booking.guest_name ??
                booking.customer_id?.slice(0, 8) ??
                (locale === "fr" ? "Responsable à compléter" : "经办待补")}
            </p>
            {bookingCustomer?.phone && (
              <p className="mt-0.5 text-xs text-muted-foreground">{bookingCustomer.phone}</p>
            )}
          </div>
          <Button
            size="icon"
            variant="ghost"
            onClick={() =>
              printDailyReceipt({ booking, unit: selectedUnit ?? null, customer: null }, locale)
            }
            aria-label={dictionaries[locale].settings.print.print}
            className="h-8 w-8 shrink-0"
          >
            <Printer className="h-4 w-4" />
          </Button>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-2">
          {lodgingBusinessLabel && (
            <span
              className={cn(
                "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs font-semibold",
                lodgingBusinessToneClass,
              )}
            >
              <CalendarClock className="h-3.5 w-3.5" />
              {lodgingBusinessLabel}
            </span>
          )}
          <span className="inline-flex rounded-full border border-border bg-muted px-2.5 py-1 text-xs font-semibold text-foreground/75">
            {t.bookingStatus[booking.status as keyof typeof t.bookingStatus] ??
              statusDisplayLabel(booking.status, locale)}
          </span>
        </div>

        <div className="mt-3 grid grid-cols-2 gap-3 text-sm">
          <div className="rounded-lg bg-muted px-3 py-2">
            <p className="text-xs text-muted-foreground">{t.booking.checkInDate}</p>
            <p className="mt-0.5 font-semibold text-foreground">{booking.check_in}</p>
          </div>
          <div className="rounded-lg bg-muted px-3 py-2">
            <p className="text-xs text-muted-foreground">
              {booking.status === "checked_out" || booking.checkout_mode === "open"
                ? t.actualCheckOutDate
                : t.booking.checkOutDate}
            </p>
            <p className="mt-0.5 font-semibold text-foreground">
              {booking.status === "checked_out"
                ? (booking.actual_check_out ?? booking.check_out ?? "—")
                : booking.checkout_mode === "open"
                  ? (booking.actual_check_out ?? "—")
                  : booking.check_out}
            </p>
          </div>
        </div>
      </section>

      <div className="border-b border-border pb-4">
        <BookingNotesEditor
          booking={booking}
          buildingId={selectedUnit?.building_id}
          locale={locale}
          readOnly={readOnly}
        />
      </div>

      <section className="border-b border-border pb-4">
        <div className="flex items-center justify-between gap-3">
          <p className="text-sm font-semibold text-foreground">
            {locale === "zh" ? "费用与收款" : "Frais et paiements"}
          </p>
          <span
            className={cn(
              "text-sm font-semibold tabular-nums",
              hasOutstandingBalance ? "text-accentRed-600" : "text-accentGreen-700",
            )}
          >
            {hasOutstandingBalance ? formatXof(outstanding) : locale === "zh" ? "已付清" : "Paye"}
          </span>
        </div>

        {billing && (
          <div className="mt-3 grid grid-cols-3 gap-x-3 gap-y-2 text-xs">
            <div>
              <p className="text-muted-foreground">{t.booking.nightlyPrice}</p>
              <p className="mt-0.5 font-medium tabular-nums text-foreground">
                {formatXof(Number(booking.nightly_price_xof))}
              </p>
            </div>
            <div>
              <p className="text-muted-foreground">{t.booking.nights}</p>
              <p className="mt-0.5 font-medium tabular-nums text-foreground">
                {billing.nights}
                {locale === "zh" ? "晚" : " nuits"}
              </p>
            </div>
            <div className="text-right">
              <p className="text-muted-foreground">{t.billing.finalAmount}</p>
              <p className="mt-0.5 font-semibold tabular-nums text-foreground">
                {formatXof(billing.finalAmount)}
              </p>
            </div>
            {(billing.discount > 0 || billing.settlementAdjustment !== 0) && (
              <div className="col-span-3 flex items-center justify-between border-t border-border pt-2">
                <span className="text-muted-foreground">
                  {t.billing.grossAmount} {formatXof(billing.grossAmount)}
                </span>
                {billing.discount > 0 && (
                  <span className="font-medium tabular-nums text-accentGreen-700">
                    {t.billing.discount} -{formatXof(billing.discount)}
                  </span>
                )}
              </div>
            )}
            {billing.settlementAdjustment !== 0 && (
              <div className="col-span-3 space-y-1 border-t border-border pt-2">
                <div className="flex items-center justify-between">
                  <span className="text-muted-foreground">
                    {locale === "zh" ? "约定结算调整" : "Ajustement de règlement convenu"}
                  </span>
                  <span className="font-medium tabular-nums text-foreground">
                    {billing.settlementAdjustment > 0 ? "+" : ""}
                    {formatXof(billing.settlementAdjustment)}
                  </span>
                </div>
                <p className="break-words text-muted-foreground">
                  {booking.settlement_adjustment_reason ||
                    (locale === "zh" ? "调整原因待核对" : "Motif de l’ajustement à vérifier")}
                </p>
              </div>
            )}
            <div className="col-span-3 flex items-center justify-between border-t border-border pt-2 text-sm">
              <span className="text-muted-foreground">{t.billing.paid}</span>
              <span className="font-semibold tabular-nums text-accentGreen-700">
                {formatXof(totalPaid)}
              </span>
            </div>
          </div>
        )}

        {positiveBookingPayments.length > 0 && (
          <div className="mt-3 border-t border-border pt-2">
            <button
              type="button"
              aria-expanded={showPaymentHistory}
              onClick={() => setShowPaymentHistory((value) => !value)}
              className="flex min-h-9 w-full items-center justify-between gap-3 rounded-lg px-1 text-left transition-colors hover:bg-muted/50"
            >
              <p className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
                <WalletCards className="h-3.5 w-3.5" />
                {locale === "zh"
                  ? `收款记录 · ${positiveBookingPayments.length}笔`
                  : `${positiveBookingPayments.length} paiement(s)`}
              </p>
              <span className="inline-flex items-center gap-1 text-xs font-medium text-foreground/70">
                {showPaymentHistory
                  ? locale === "zh"
                    ? "收起"
                    : "Reduire"
                  : locale === "zh"
                    ? "展开"
                    : "Afficher"}
                <ChevronDown
                  className={cn(
                    "h-3.5 w-3.5 transition-transform",
                    showPaymentHistory && "rotate-180",
                  )}
                />
              </span>
            </button>
            {showPaymentHistory && (
              <ul className="divide-y divide-border/70">
                {positiveBookingPayments.map((payment) => {
                  const isReversed = reversedPaymentIds.has(payment.id);
                  return (
                    <li
                      key={payment.id}
                      className="group flex min-h-9 items-center justify-between gap-3 text-xs"
                    >
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="whitespace-nowrap tabular-nums text-foreground/70">
                          {payment.payment_date}
                        </span>
                        {isReversed && (
                          <span className="text-muted-foreground">
                            {locale === "zh" ? "已冲销" : "Annule"}
                          </span>
                        )}
                      </div>
                      <div className="flex shrink-0 items-center gap-1">
                        <span
                          className={cn(
                            "font-semibold tabular-nums",
                            isReversed
                              ? "text-muted-foreground line-through"
                              : "text-accentGreen-700",
                          )}
                        >
                          {formatXof(Number(payment.amount))}
                        </span>
                        {!readOnly && !isReversed && actualRefunds.length === 0 && (
                          <button
                            type="button"
                            className="rounded p-1 text-muted-foreground/60 transition-colors hover:bg-accentRed-50 hover:text-accentRed-600"
                            onClick={() =>
                              onReverse({ id: payment.id, amount: Number(payment.amount) })
                            }
                            title={locale === "zh" ? "冲销此收款" : "Annuler ce paiement"}
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
            {actualRefunds.length > 0 && (
              <div className="space-y-2 border-t pt-3 text-xs">
                <p>
                  {locale === "zh"
                    ? "实际退款（不是错误收款冲正）"
                    : "Remboursements réels (hors contrepassations)"}
                </p>
                {actualRefunds.map((p) => (
                  <p key={p.id} className="flex justify-between">
                    <span>{p.payment_date}</span>
                    <span>{formatXof(Math.abs(Number(p.amount)))}</span>
                  </p>
                ))}
                <p className="text-muted-foreground">
                  {locale === "zh"
                    ? "此单已有实际退款，如需冲正原收款，请先联系管理员核对。"
                    : "Remboursement existant : consulter un administrateur avant toute contrepassation."}
                </p>
              </div>
            )}
          </div>
        )}
      </section>

      {billing?.eligibleForMonthlyDiscount && hasOutstandingBalance && (
        <div className="rounded-lg border border-amber-200 bg-accentAmber-50 p-3 text-xs text-accentAmber-700">
          <Percent className="inline h-3.5 w-3.5 mr-1" />
          {t.monthlyDiscountHint
            .replace("{nights}", String(billing.nights))
            .replace("{gross}", formatXof(billing.grossAmount))}
        </div>
      )}
    </>
  );
}
