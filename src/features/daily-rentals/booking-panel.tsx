"use client";

import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import { Check, UserX, DollarSign, CalendarClock, LogIn } from "lucide-react";
import { dictionaries } from "@/lib/i18n";
import { formatXof, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { RightDrawer } from "@/components/ui/operational";
import { formatDailyRentalError } from "./booking-presentation";
import { unitBuildingLabel } from "@/lib/unit-building-label";
import { calculateBilling } from "./billing";
import { allowCancelBooking, getPrimaryDailyAction } from "./daily-rental-policy";
import {
  confirmBooking,
  checkIn,
  completeCleaning,
  cancelBooking,
  reversePayment,
} from "./actions";
import { PendingDailyPayment, useDailyPayment } from "./use-daily-payment";
import { businessDate } from "./receipt-analysis-query";
import { ConfirmDialog } from "@/features/mobile/confirm-dialog";
import { shouldShowAdvanceReservationPayment } from "./daily-rental-policy";
import { notifyDailyDataChanged } from "./daily-read-invalidation";
import {
  type BookingPanelProps,
  type DailyPricedUnit,
  type AdvancedTask,
  type RunPanelAction,
  bookingPaymentSummary,
} from "./booking-panel-model";
import { inputClass, labelClass } from "./booking-panel-fields";
import { BookingCreateForm } from "./booking-create-form";
import { BookingBackfillForm } from "./booking-backfill-form";
import { BookingDetailSummary } from "./booking-detail-summary";
import { BookingCheckoutCorrection } from "./booking-checkout-correction";
import { BookingInHouseActions } from "./booking-in-house-actions";
import { useCheckoutChange } from "./use-checkout-change";
import { isStaleServerAction } from "@/lib/stale-server-action";
import { StaleActionRecovery } from "@/components/stale-action-recovery";

export function BookingPanel({
  suspended = false,
  onRetryWindow,
  booking,
  unitId,
  defaultDate,
  defaultCheckOut,
  units,
  customers,
  cleaningTasks,
  payments,
  locale,
  onClose,
  onChanged,
  onBookingCreated,
  onCleaningTaskCompleted,
  onOperationSnapshot,
  backfillMode,
  readOnly = false,
  canCorrectCheckin = false,
  canCorrectCheckout = false,
}: BookingPanelProps) {
  const t = dictionaries[locale].dailyRentals;
  const router = useRouter();
  const isNew = !booking && !backfillMode;
  const isBackfill = !!backfillMode;

  const refresh = () => {
    notifyDailyDataChanged();
    router.refresh();
    onChanged();
  };

  const [saving, setSaving] = useState(false);
  const { pending, recordSupplementaryPayment } = useDailyPayment(booking?.id);
  const [prepaidAmount, setPrepaidAmount] = useState("");
  const [suppAmount, setSuppAmount] = useState("");
  const [suppPaymentDate, setSuppPaymentDate] = useState(() => businessDate());
  const [actionError, setActionError] = useState("");
  const actionFeedback = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (actionError) actionFeedback.current?.focus();
  }, [actionError]);
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; amount: number } | null>(null);
  const [cancelBookingId, setCancelBookingId] = useState<string | null>(null);
  const cancelBookingButton = useRef<HTMLButtonElement>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [activeAdvancedTask, setActiveAdvancedTask] = useState<AdvancedTask>(null);
  useEffect(() => {
    setActiveAdvancedTask(null);
    setActionError("");
  }, [booking?.id, booking?.check_out, booking?.actual_check_out]);

  const selectedUnit = unitId
    ? (units.find((u) => u.id === unitId) as DailyPricedUnit | null)
    : null;
  const bookingKey = [booking?.id, booking?.check_out, booking?.actual_check_out].join(":");
  const summary = useMemo(
    () => bookingPaymentSummary(payments, booking?.id),
    [payments, booking?.id],
  );
  const { totalPaid, bookingPayments } = summary;
  const canCancelBooking = !!booking && !readOnly && allowCancelBooking(booking).allowed;
  const cancellationHasPayments = totalPaid !== 0 || Number(booking?.prepaid_amount_xof ?? 0) !== 0;
  const confirmingCancellation =
    canCancelBooking && booking.id === cancelBookingId && !cancellationHasPayments;
  const cancellationTitle = locale === "zh" ? "取消这笔预订？" : "Annuler cette réservation ?";
  const bookingCustomer = booking ? customers.find((c) => c.id === booking.customer_id) : null;
  const relatedCleaningTask = booking
    ? cleaningTasks.find((t) => t.daily_booking_id === booking.id)
    : null;
  // Unit-level cleaning: a cleaning task on the same unit from a different booking
  // (e.g. previous guest checked out → cleaning pending → this confirmed booking can't check in yet)
  const unitCleaningTask = booking
    ? (cleaningTasks.find(
        (t) =>
          t.unit_id === booking.unit_id && !t.is_completed && t.daily_booking_id !== booking.id,
      ) ?? null)
    : null;
  const effectiveCleaningTask =
    relatedCleaningTask && !relatedCleaningTask.is_completed
      ? relatedCleaningTask
      : unitCleaningTask;
  const billing = booking ? calculateBilling(booking) : null;
  const finalDue = billing?.finalAmount ?? 0;
  const rawOutstanding = finalDue - totalPaid;
  const outstanding = rawOutstanding <= 1 ? 0 : Math.max(0, rawOutstanding);
  const hasOutstandingBalance = outstanding > 0;
  const primaryAction = booking
    ? getPrimaryDailyAction({
        bookingStatus: booking.status as
          "pending_review" | "confirmed" | "checked_in" | "checked_out" | "cancelled",
        hasOpenCleaningTask: Boolean(effectiveCleaningTask),
        hasOutstandingBalance,
        operationalCondition: selectedUnit?.operational_condition,
      })
    : null;
  const showAdvanceReservationPayment = booking
    ? shouldShowAdvanceReservationPayment({
        bookingStatus: booking.status as
          "pending_review" | "confirmed" | "checked_in" | "checked_out" | "cancelled",
        checkIn: booking.check_in,
      })
    : false;

  useEffect(() => {
    if (booking?.status === "checked_out" && hasOutstandingBalance) {
      setSuppAmount((value) => value || String(outstanding));
    }
  }, [booking?.id, booking?.status, hasOutstandingBalance, outstanding]);

  const toN = (s: string) => parseInt(s, 10) || 0;

  const stalePage = isStaleServerAction(actionError);
  const formatError = (message?: string | null) =>
    isStaleServerAction(message) ? message! : formatDailyRentalError(message, locale);
  const runPanelAction: RunPanelAction = async (action, options = {}) => {
    if (suspended || saving || stalePage) return;
    setSaving(true);
    setActionError("");
    try {
      const result = await action();
      if (result && result.success === false) {
        setActionError(formatError(result.error ?? "unknownError"));
        return;
      }
      if (options.clearAdvancedTask) setActiveAdvancedTask(null);
      // Apply the authoritative operation snapshot immediately for responsive UI,
      // then refresh the server component tree to reconcile every related list.
      if (result?.data) onOperationSnapshot?.(result.data);
      refresh();
      if (options.closeOnSuccess) onClose();
    } catch (operationError) {
      notifyDailyDataChanged();
      setActionError(
        formatError(operationError instanceof Error ? operationError.message : "unknownError"),
      );
    } finally {
      setSaving(false);
    }
  };

  const checkoutChange = useCheckoutChange(booking, locale, runPanelAction, setActionError);
  const {
    changedCheckOutDate,
    setChangedCheckOutDate,
    handleChangeCheckoutDate,
    changedCheckoutNights,
    changedCheckoutFinal,
  } = checkoutChange;
  const handleConfirmBooking = async () => {
    await runPanelAction(() => confirmBooking(booking!.id), { closeOnSuccess: true });
  };

  const handleCheckIn = async () => {
    // A typed (or previously rejected) payment is never consent to collect
    // money through the separate check-in button.
    await runPanelAction(() => checkIn(booking!.id, 0), { closeOnSuccess: true });
  };

  const handleReservationPayment = async () => {
    const amount = Number(prepaidAmount);
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      setActionError(formatError("invalidPaymentAmount"));
      return;
    }
    if (amount > outstanding) {
      setActionError(formatError("paymentExceedsOutstanding"));
      return;
    }
    await runPanelAction(async () => {
      const result = await recordSupplementaryPayment({
        amount,
        paymentDate: suppPaymentDate || undefined,
      });
      if (result.success) setPrepaidAmount("");
      return result;
    });
  };

  const handleSuppPayment = async () => {
    const amt = Number(suppAmount);
    if (!Number.isSafeInteger(amt) || amt <= 0) {
      setActionError(formatError("invalidPaymentAmount"));
      return;
    }
    await runPanelAction(
      () =>
        recordSupplementaryPayment({
          amount: amt,
          paymentDate: suppPaymentDate || undefined,
        }),
      { closeOnSuccess: true, clearAdvancedTask: true },
    );
  };

  const handleCancelBooking = async () => {
    if (
      !booking ||
      booking.id !== cancelBookingId ||
      !canCancelBooking ||
      cancellationHasPayments ||
      saving
    )
      return;
    setCancelBookingId(null);
    await runPanelAction(() => cancelBooking(booking.id), { closeOnSuccess: true });
  };

  const handleCompleteCleaning = async () => {
    if (!effectiveCleaningTask) return;
    await runPanelAction(
      async () => {
        const result = await completeCleaning(effectiveCleaningTask.id);
        if (result.success && result.taskId && result.unitId && result.unitStatus) {
          onCleaningTaskCompleted?.(result.taskId, result.unitId, result.unitStatus);
        }
        return result;
      },
      { closeOnSuccess: true },
    );
  };

  const handleReversePayment = async () => {
    if (suspended || stalePage || !deleteTarget || !reversalReason.trim()) return;
    setSaving(true);
    setActionError("");
    try {
      const result = await reversePayment({
        paymentId: deleteTarget.id,
        reason: reversalReason.trim(),
        requestId: crypto.randomUUID(),
      });
      if (!result.success) {
        setActionError(formatError(result.error ?? "unknownError"));
        return;
      }
      if (result.data) onOperationSnapshot?.(result.data);
      refresh();
      setDeleteTarget(null);
      setReversalReason("");
    } catch (operationError) {
      notifyDailyDataChanged();
      setActionError(
        formatError(operationError instanceof Error ? operationError.message : "unknownError"),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <RightDrawer
        open
        title={
          isBackfill
            ? locale === "zh"
              ? "历史补录"
              : "Backfill"
            : isNew
              ? t.booking.newBooking
              : t.booking.title
        }
        subtitle={
          selectedUnit
            ? `${unitBuildingLabel(selectedUnit)} · ${selectedUnit.unit_no} · ${selectedUnit.floor_label}`
            : undefined
        }
        onClose={() => {
          if (!saving) onClose();
        }}
      >
        {suspended && (
          <div role="status" className="space-y-3 text-sm">
            <p>
              {locale === "zh"
                ? "草稿已保留，房态核实后可继续办理。"
                : "Brouillon conservé. Attendez la vérification du calendrier."}
            </p>
            {onRetryWindow && (
              <Button type="button" onClick={onRetryWindow}>
                {locale === "zh" ? "重新读取房态" : "Actualiser"}
              </Button>
            )}
          </div>
        )}
        {actionError && !suspended && (
          <div
            ref={actionFeedback}
            tabIndex={-1}
            role="alert"
            className="rounded-lg border border-accentRed-200 bg-accentRed-50 p-3 text-sm text-accentRed-700"
          >
            {stalePage ? <StaleActionRecovery locale={locale} /> : actionError}
          </div>
        )}
        <fieldset
          className="min-w-0 space-y-4"
          disabled={suspended || stalePage}
          hidden={suspended}
        >
          {!readOnly && booking && (
            <PendingDailyPayment
              pending={pending}
              disabled={saving}
              locale={locale}
              onCheck={() =>
                void runPanelAction(() => recordSupplementaryPayment(null), {
                  closeOnSuccess: true,
                })
              }
            />
          )}
          {isNew && (
            <BookingCreateForm
              unitId={unitId}
              selectedUnit={selectedUnit}
              defaultDate={defaultDate}
              defaultCheckOut={defaultCheckOut}
              locale={locale}
              saving={saving}
              runPanelAction={runPanelAction}
            />
          )}
          {isBackfill && (
            <BookingBackfillForm
              units={units}
              locale={locale}
              saving={saving}
              onBookingCreated={onBookingCreated}
              runPanelAction={runPanelAction}
            />
          )}
          {/* Booking Detail */}
          {booking && !isBackfill && (
            <>
              <BookingDetailSummary
                key={"summary:" + bookingKey}
                booking={booking}
                bookingCustomer={bookingCustomer}
                selectedUnit={selectedUnit}
                locale={locale}
                billing={billing}
                readOnly={readOnly}
                outstanding={outstanding}
                summary={summary}
                onReverse={(payment) => {
                  setDeleteTarget(payment);
                  setReversalReason("");
                }}
              />
              {/* Cleaning task summary. Open cleaning actions are rendered by the primary action block below. */}
              {effectiveCleaningTask &&
                (effectiveCleaningTask.is_completed ||
                  primaryAction?.action !== "complete_cleaning") && (
                  <div className="rounded-lg border border-cyan-200 bg-cyan-50 p-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-cyan-700">
                        {t.cleaning.title}:{" "}
                        {effectiveCleaningTask.is_completed
                          ? t.cleaning.completed
                          : t.cleaning.pending}
                      </span>
                    </div>
                  </div>
                )}

              {!readOnly && (
                <section className="space-y-3">
                  <p className="text-sm font-semibold text-foreground">
                    {locale === "zh" ? "下一步操作" : "Action suivante"}
                  </p>
                  <div className="space-y-2">
                    {showAdvanceReservationPayment && (
                      <div className="space-y-3 border-t border-border pt-3">
                        <div className="flex items-center justify-between gap-3">
                          <p className="text-sm font-semibold text-foreground">
                            {locale === "zh" ? "预订收款" : "Paiement de reservation"}
                          </p>
                          <span
                            className={cn(
                              "shrink-0 rounded-full px-2.5 py-1 text-xs font-semibold tabular-nums",
                              hasOutstandingBalance
                                ? "bg-accentAmber-50 text-accentAmber-700"
                                : "bg-accentGreen-50 text-accentGreen-700",
                            )}
                          >
                            {hasOutstandingBalance
                              ? `${locale === "zh" ? "待收" : "Solde"} ${formatXof(outstanding)}`
                              : locale === "zh"
                                ? "已登记"
                                : "Paye"}
                          </span>
                        </div>

                        {hasOutstandingBalance && (
                          <div className="space-y-2">
                            <div className="grid grid-cols-2 gap-2">
                              <div>
                                <label className={labelClass}>
                                  {locale === "zh" ? "本次收款" : "Montant"}
                                </label>
                                <input
                                  type="number"
                                  min={1}
                                  max={outstanding}
                                  value={prepaidAmount}
                                  onChange={(event) => setPrepaidAmount(event.target.value)}
                                  className={inputClass}
                                  placeholder={String(outstanding)}
                                />
                              </div>
                              <div>
                                <label className={labelClass}>
                                  {locale === "zh" ? "收款日期" : "Date paiement"}
                                </label>
                                <DateInput
                                  value={suppPaymentDate}
                                  onChangeValue={setSuppPaymentDate}
                                  className={inputClass}
                                />
                              </div>
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              size="lg"
                              onClick={handleReservationPayment}
                              disabled={
                                saving ||
                                toN(prepaidAmount) <= 0 ||
                                toN(prepaidAmount) > outstanding
                              }
                              className="w-full justify-center font-semibold"
                            >
                              <DollarSign />
                              {locale === "zh" ? "登记收款，暂不入住" : "Encaisser sans arrivée"}
                            </Button>
                          </div>
                        )}
                      </div>
                    )}

                    {primaryAction?.action === "confirm" && (
                      <div className="space-y-2">
                        <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-center">
                          <p className="text-xs font-semibold text-amber-700">
                            {locale === "zh"
                              ? "此预订仍处于待确认状态。确认后即可继续办理入住。"
                              : "Cette reservation attend confirmation. Confirmez-la avant l'arrivee."}
                          </p>
                        </div>
                        <Button
                          variant="default"
                          size="lg"
                          onClick={handleConfirmBooking}
                          disabled={saving}
                          className="w-full justify-center font-semibold"
                        >
                          <Check />
                          {t.booking.confirmBooking}
                        </Button>
                      </div>
                    )}

                    {/* ── confirmed + cleaning blocked → primary = complete_cleaning ── */}
                    {primaryAction?.action === "complete_cleaning" &&
                      booking.status === "confirmed" && (
                        <div className="space-y-2">
                          <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-center">
                            <p className="text-xs font-semibold text-amber-700">
                              {locale === "zh"
                                ? "此预订已确认，需先完成保洁后才能办理入住。"
                                : "Reservation confirmee. Le menage doit etre termine avant l'arrivee."}
                            </p>
                          </div>
                          {effectiveCleaningTask && (
                            <Button
                              variant="default"
                              size="lg"
                              onClick={handleCompleteCleaning}
                              disabled={saving}
                              className="w-full justify-center font-semibold"
                            >
                              <Check />
                              {t.cleaning.markComplete}
                            </Button>
                          )}
                        </div>
                      )}

                    {/* ── confirmed (no cleaning block) → primary = check_in ── */}
                    {primaryAction?.action === "check_in" && (
                      <div className="space-y-2">
                        <Button
                          variant="default"
                          size="lg"
                          onClick={handleCheckIn}
                          disabled={saving}
                          className="w-full justify-center font-semibold"
                        >
                          <LogIn />
                          {t.booking.checkIn}
                        </Button>
                        {booking.checkout_mode === "fixed" &&
                          (activeAdvancedTask === "changeCheckout" ? (
                            <div className="space-y-2 rounded-lg border border-border p-3">
                              <p className="text-sm font-semibold">
                                {locale === "zh" ? "修改退房日期" : "Modifier la date de départ"}
                              </p>
                              <DateInput
                                value={changedCheckOutDate}
                                onChangeValue={setChangedCheckOutDate}
                                className={inputClass}
                                min={booking.check_in}
                              />
                              <p className="text-xs text-muted-foreground">
                                {locale === "zh"
                                  ? "会按原每晚价格重算应收，已有收款保留。"
                                  : "Le montant sera recalculé au tarif actuel ; les paiements restent inchangés."}
                              </p>
                              {changedCheckoutNights > 0 && (
                                <p className="text-xs text-foreground/70">
                                  {locale === "zh"
                                    ? `${changedCheckoutNights} 晚 · 应收 ${formatXof(changedCheckoutFinal)}`
                                    : `${changedCheckoutNights} nuits · dû ${formatXof(changedCheckoutFinal)}`}
                                </p>
                              )}
                              <div className="flex gap-2">
                                <Button
                                  type="button"
                                  variant="outline"
                                  onClick={() => setActiveAdvancedTask(null)}
                                  disabled={saving}
                                >
                                  {locale === "zh" ? "取消" : "Annuler"}
                                </Button>
                                <Button
                                  type="button"
                                  onClick={handleChangeCheckoutDate}
                                  disabled={
                                    saving ||
                                    !changedCheckOutDate ||
                                    changedCheckoutNights <= 0 ||
                                    changedCheckOutDate === booking.check_out
                                  }
                                >
                                  {locale === "zh" ? "保存日期" : "Enregistrer"}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <Button
                              type="button"
                              variant="outline"
                              onClick={() => setActiveAdvancedTask("changeCheckout")}
                              disabled={saving}
                              className="w-full"
                            >
                              <CalendarClock />
                              {locale === "zh" ? "修改退房日期" : "Modifier la date de départ"}
                            </Button>
                          ))}
                      </div>
                    )}

                    {/* ── checked_in → primary = check_out ── */}
                    {primaryAction?.action === "check_out" && (
                      <BookingInHouseActions
                        key={"stay:" + bookingKey}
                        booking={booking}
                        locale={locale}
                        saving={saving}
                        finalDue={finalDue}
                        canCorrectCheckin={canCorrectCheckin}
                        hasPayments={bookingPayments.length > 0}
                        suppAmount={suppAmount}
                        setSuppAmount={setSuppAmount}
                        suppPaymentDate={suppPaymentDate}
                        setSuppPaymentDate={setSuppPaymentDate}
                        handleSuppPayment={handleSuppPayment}
                        runPanelAction={runPanelAction}
                        setActionError={setActionError}
                        activeAdvancedTask={activeAdvancedTask}
                        setActiveAdvancedTask={setActiveAdvancedTask}
                        checkoutChange={checkoutChange}
                      />
                    )}

                    {/* ── checked_out + unpaid → primary = collect_balance ── */}
                    {primaryAction?.action === "collect_balance" && (
                      <div className="space-y-3 rounded-lg border border-accentRed-200 bg-accentRed-50 p-3">
                        <div>
                          <p className="text-sm font-semibold text-accentRed-700">
                            {locale === "zh" ? "补录离店未付款" : "Encaisser le solde"}
                          </p>
                          <p className="mt-0.5 text-xs text-accentRed-700/80">
                            {locale === "zh"
                              ? `当前仍欠 ${formatXof(outstanding)}，补录后会同步财务、流水和审计日志。`
                              : `Solde restant ${formatXof(outstanding)}. Le paiement mettra a jour finance, ledger et audit.`}
                          </p>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className={labelClass}>{t.supplementaryPayment}</label>
                            <input
                              type="number"
                              value={suppAmount}
                              onChange={(e) => setSuppAmount(e.target.value)}
                              className={inputClass}
                            />
                          </div>
                          <div>
                            <label className={labelClass}>
                              {locale === "zh" ? "收款日期" : "Date paiement"}
                            </label>
                            <DateInput
                              value={suppPaymentDate}
                              onChangeValue={setSuppPaymentDate}
                              className={inputClass}
                            />
                          </div>
                        </div>
                        <Button
                          variant="default"
                          onClick={handleSuppPayment}
                          disabled={saving || (parseInt(suppAmount, 10) || 0) <= 0}
                          className="w-full"
                        >
                          <DollarSign className="h-4 w-4" />
                          {locale === "zh" ? "确认补录收款" : "Confirmer le paiement"}
                        </Button>
                      </div>
                    )}

                    {/* ── checked_out + cleaning pending → primary = complete_cleaning ── */}
                    {primaryAction?.action === "complete_cleaning" &&
                      booking.status === "checked_out" && (
                        <div className="space-y-2">
                          <div className="rounded-lg border border-cyan-200 bg-cyan-50 p-3 text-center">
                            <p className="text-xs font-semibold text-cyan-700 mb-2">
                              {t.cleaning.pending}
                            </p>
                            {effectiveCleaningTask && (
                              <Button
                                variant="default"
                                size="sm"
                                onClick={handleCompleteCleaning}
                                disabled={saving}
                              >
                                <Check className="h-3.5 w-3.5 mr-1" />
                                {t.cleaning.markComplete}
                              </Button>
                            )}
                          </div>
                        </div>
                      )}

                    {/* ── checked_out without cleaning → view_settlement (read-only) ── */}
                    {primaryAction?.action === "view_settlement" && (
                      <div className="rounded-lg bg-muted/50 p-3 text-center text-sm text-foreground/70">
                        {t.bookingStatus.checked_out}
                      </div>
                    )}

                    {booking.status === "checked_out" && canCorrectCheckout && !readOnly && (
                      <BookingCheckoutCorrection
                        key={"correction:" + bookingKey}
                        booking={booking}
                        locale={locale}
                        setActionError={setActionError}
                        totalPaid={totalPaid}
                        onChanged={refresh}
                      />
                    )}

                    {/* ── readonly (cancelled / blocked units / past dates) ── */}
                    {primaryAction?.action === "readonly" && (
                      <div className="rounded-lg bg-muted/50 p-3 text-center text-sm text-muted-foreground">
                        {primaryAction.reason === "booking_cancelled"
                          ? t.bookingStatus.cancelled
                          : primaryAction.reason
                            ? formatError(primaryAction.reason)
                            : locale === "zh"
                              ? "此房间当前不可操作"
                              : "Aucune action disponible"}
                      </div>
                    )}
                    {canCancelBooking && (
                      <div className="space-y-2">
                        <Button
                          type="button"
                          variant="outline"
                          size="lg"
                          ref={cancelBookingButton}
                          onClick={() => setCancelBookingId(booking.id)}
                          aria-expanded={confirmingCancellation}
                          disabled={saving || cancellationHasPayments}
                          className="w-full justify-center border-accentRed-200 font-semibold text-accentRed-600 hover:border-accentRed-300 hover:bg-accentRed-50 hover:text-accentRed-700"
                        >
                          <UserX />
                          {t.booking.cancelBooking}
                        </Button>
                        {cancellationHasPayments && (
                          <p className="text-xs text-muted-foreground">
                            {formatError("bookingHasPayments")}
                          </p>
                        )}
                        {confirmingCancellation && (
                          <div
                            role="group"
                            aria-label={cancellationTitle}
                            className="space-y-3 rounded-lg border border-accentRed-200 p-3"
                          >
                            <div className="space-y-1">
                              <p className="text-sm font-semibold">{cancellationTitle}</p>
                              <p className="text-xs text-muted-foreground">
                                {locale === "zh"
                                  ? "取消后，这笔预订将释放房间占用，应收也会标为已取消。"
                                  : "La réservation libérera le créneau de la chambre et la créance sera annulée."}
                              </p>
                            </div>
                            <div className="flex flex-wrap justify-end gap-2">
                              <Button
                                type="button"
                                variant="outline"
                                autoFocus
                                onClick={() => {
                                  setCancelBookingId(null);
                                  cancelBookingButton.current?.focus();
                                }}
                              >
                                {locale === "zh" ? "保留预订" : "Garder la réservation"}
                              </Button>
                              <Button
                                type="button"
                                variant="destructive"
                                onClick={() => void handleCancelBooking()}
                                disabled={saving}
                              >
                                {locale === "zh" ? "确认取消预订" : "Confirmer l’annulation"}
                              </Button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </section>
              )}
            </>
          )}
        </fieldset>
      </RightDrawer>

      <ConfirmDialog
        open={!suspended && deleteTarget !== null}
        onClose={() => {
          if (saving) return;
          setDeleteTarget(null);
          setReversalReason("");
        }}
        onConfirm={() => void handleReversePayment()}
        title={locale === "zh" ? "冲销收款记录" : "Annuler le paiement"}
        description={
          deleteTarget
            ? locale === "zh"
              ? `原收款 ${formatXof(deleteTarget.amount)} 将被保留，并新增等额冲销流水。`
              : `Le paiement original de ${formatXof(deleteTarget.amount)} sera conserve avec une ecriture d'annulation.`
            : ""
        }
        confirmLabel={locale === "zh" ? "确认冲销" : "Confirmer"}
        locale={locale}
        loading={saving}
        confirmDisabled={!reversalReason.trim()}
      >
        <div className="mb-4">
          <label className={labelClass}>
            {locale === "zh" ? "冲销原因（必填）" : "Motif obligatoire"}
          </label>
          <textarea
            value={reversalReason}
            onChange={(event) => setReversalReason(event.target.value)}
            className={cn(inputClass, "min-h-20 resize-y py-2")}
            placeholder={
              locale === "zh" ? "例如：重复收款、金额录入错误" : "Ex. doublon ou montant incorrect"
            }
          />
        </div>
      </ConfirmDialog>
    </>
  );
}
