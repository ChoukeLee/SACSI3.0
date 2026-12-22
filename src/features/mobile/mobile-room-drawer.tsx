"use client";

import { useState, useCallback, useEffect } from "react";
import { createPortal } from "react-dom";
import { notifyDailyDataChanged } from "@/features/daily-rentals/daily-read-invalidation";
import { BookingNotesEditor } from "@/features/daily-rentals/booking-notes-editor";
import { formatDailyRentalError } from "@/features/daily-rentals/booking-presentation";
import { PendingDailyPayment, useDailyPayment } from "@/features/daily-rentals/use-daily-payment";
import { businessDate } from "@/features/daily-rentals/receipt-analysis-query";
import { allowCancelBooking } from "@/features/daily-rentals/daily-rental-policy";
import { useRouter } from "next/navigation";
import {
  X,
  Phone,
  Copy,
  Check,
  ChevronRight,
  CreditCard,
  Wrench,
  Lock,
  Unlock,
  CalendarPlus,
  DoorOpen,
  UserX,
} from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { formatXof, cn } from "@/lib/utils";
import { StatusBadge } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { ConfirmDialog } from "./confirm-dialog";
import type { RoomState } from "./room-state";
import type { UnitStatus } from "@/types/domain";
import {
  cancelBooking,
  checkOut,
  completeCleaning,
  extendStay,
} from "@/features/daily-rentals/actions";
import { updateUnitStatus } from "@/features/units/actions";
import { useOptimisticOperation } from "@/hooks/use-optimistic-operation";

function displayStatusToUnitStatus(s: RoomState["displayStatus"]): UnitStatus {
  switch (s) {
    case "occupied":
    case "checking_out_today":
      return "daily_occupied";
    case "reserved":
      return "reserved";
    case "cleaning":
      return "cleaning_pending";
    case "available":
      return "available";
    default:
      return "available";
  }
}

type MobileActionLabels = (typeof dictionaries)[keyof typeof dictionaries]["mobile"]["actions"];

function drawerActionLabel(action: Exclude<DrawerAction, null>, labels: MobileActionLabels) {
  switch (action.type) {
    case "checkout":
      return labels.checkOut;
    case "payment":
      return labels.recordPayment;
    case "cleaning":
      return labels.completeCleaning;
    case "maintenance":
      return labels.maintenance;
    case "lock":
      return labels.lock;
    case "markAvailable":
      return labels.markAvailable;
    case "extendStay":
      return labels.extendStay;
  }
}

interface MobileRoomDrawerProps {
  room: RoomState | null;
  open: boolean;
  onClose: () => void;
  locale: Locale;
  readOnly?: boolean;
  onCleaningCompleted?: (result: {
    taskId: string;
    unitId: string;
    unitStatus: UnitStatus;
  }) => void;
  suspended?: boolean;
}

type DrawerAction =
  | { type: "checkout" }
  | { type: "payment" }
  | { type: "cleaning" }
  | { type: "maintenance" }
  | { type: "lock" }
  | { type: "markAvailable" }
  | { type: "extendStay" }
  | null;

export function MobileRoomDrawer({
  room,
  open,
  onClose,
  locale,
  readOnly = false,
  onCleaningCompleted,
  suspended = false,
}: MobileRoomDrawerProps) {
  const t = dictionaries[locale].mobile;
  const router = useRouter();
  const [action, setAction] = useState<DrawerAction>(null);
  const [loading, setLoading] = useState(false);
  const [actionError, setActionError] = useState("");
  const { pending, recordSupplementaryPayment } = useDailyPayment(room?.booking?.id);
  const [cancellationBookingId, setCancellationBookingId] = useState<string | null>(null);
  const [cancellationError, setCancellationError] = useState<string | null>(null);
  const [paymentAmount, setPaymentAmount] = useState("");
  const [extendDate, setExtendDate] = useState("");
  const [phoneCopied, setPhoneCopied] = useState(false);
  const [showMore, setShowMore] = useState(false);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);
  const refreshRoom = () => {
    notifyDailyDataChanged(room?.unit.building_id);
    router.refresh();
  };
  const { pendingLabel, runOptimisticOperation } = useOptimisticOperation({
    setBusy: setLoading,
    onRefresh: refreshRoom,
    clearErrors: () => setActionError(""),
    onError: (message) => {
      setActionError(formatDailyRentalError(message, locale));
      if (action?.type !== "payment" && action?.type !== "extendStay") setAction(null);
      notifyDailyDataChanged(room?.unit.building_id);
    },
  });

  const resetState = useCallback(() => {
    setAction(null);
    setActionError("");
    setLoading(false);
    setCancellationBookingId(null);
    setCancellationError(null);
    setPaymentAmount("");
    setExtendDate("");
    setShowMore(false);
  }, []);

  const handleClose = useCallback(() => {
    resetState();
    onClose();
  }, [resetState, onClose]);

  useEffect(() => {
    setPortalTarget(document.body);
  }, []);

  useEffect(() => {
    if (!open || suspended) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open, suspended]);

  if (!open || !room || !portalTarget) return null;

  const unitStatus = displayStatusToUnitStatus(room.displayStatus);
  const isOccupied =
    room.displayStatus === "occupied" || room.displayStatus === "checking_out_today";
  const isCleaning = room.displayStatus === "cleaning";
  const isAvailable = room.displayStatus === "available";
  const booking = room.booking;
  const cancellableBooking = booking && allowCancelBooking(booking).allowed ? booking : null;
  const hasKnownPayments = room.totalPaid !== 0 || Number(booking?.prepaid_amount_xof ?? 0) !== 0;
  const cancelReservationLabel = locale === "zh" ? "取消预订" : "Annuler la réservation";

  const confirmCancellation = async () => {
    if (
      readOnly ||
      suspended ||
      loading ||
      hasKnownPayments ||
      !cancellableBooking ||
      cancellableBooking.id !== cancellationBookingId
    )
      return;
    setLoading(true);
    setCancellationError(null);
    try {
      const result = await cancelBooking(cancellableBooking.id);
      if (!result.success) {
        setCancellationError(formatDailyRentalError(result.error, locale));
        return;
      }
    } catch {
      setCancellationError(formatDailyRentalError(null, locale));
      return;
    } finally {
      setLoading(false);
    }
    handleClose();
    refreshRoom();
  };

  const handleCopyPhone = async () => {
    if (room.customer?.phone) {
      try {
        await navigator.clipboard.writeText(room.customer.phone);
        setPhoneCopied(true);
        setTimeout(() => setPhoneCopied(false), 2000);
      } catch {
        // Fallback for non-HTTPS
        const input = document.createElement("input");
        input.value = room.customer.phone;
        document.body.appendChild(input);
        input.select();
        document.execCommand("copy");
        document.body.removeChild(input);
        setPhoneCopied(true);
        setTimeout(() => setPhoneCopied(false), 2000);
      }
    }
  };

  const executeAction = async () => {
    if (readOnly || suspended || loading || !action || !room) return;
    const currentAction = action;
    const currentRoom = room;
    const amount = paymentAmount;
    const checkoutDate = extendDate;
    const label = drawerActionLabel(currentAction, actionLabels);
    await runOptimisticOperation(
      label,
      async () => {
        if (currentAction.type === "checkout" && currentRoom.booking) {
          return checkOut(currentRoom.booking.id, {});
        } else if (currentAction.type === "payment" && currentRoom.booking && amount) {
          return recordSupplementaryPayment({ amount: Number(amount) });
        } else if (currentAction.type === "cleaning" && currentRoom.cleaningTask) {
          const result = await completeCleaning(currentRoom.cleaningTask.id);
          if (result.success && result.taskId && result.unitId && result.unitStatus) {
            onCleaningCompleted?.({
              taskId: result.taskId,
              unitId: result.unitId,
              unitStatus: result.unitStatus,
            });
          }
          return result;
        } else if (currentAction.type === "maintenance") {
          return updateUnitStatus(currentRoom.unit.id, "maintenance", currentRoom.unit.updated_at);
        } else if (currentAction.type === "lock") {
          return updateUnitStatus(currentRoom.unit.id, "locked", currentRoom.unit.updated_at);
        } else if (currentAction.type === "markAvailable") {
          return updateUnitStatus(currentRoom.unit.id, "available", currentRoom.unit.updated_at);
        } else if (currentAction.type === "extendStay" && currentRoom.booking && checkoutDate) {
          const currentCheckOut = currentRoom.booking.check_out ?? businessDate();
          const newDate = new Date(checkoutDate);
          const oldDate = new Date(currentCheckOut);
          const extraNights = Math.max(
            1,
            Math.ceil((newDate.getTime() - oldDate.getTime()) / (1000 * 60 * 60 * 24)),
          );
          const extraAmount = Math.round(
            extraNights * Number(currentRoom.booking.nightly_price_xof),
          );
          return extendStay(
            currentRoom.booking.id,
            checkoutDate,
            extraNights,
            extraAmount,
            crypto.randomUUID(),
          );
        }
        return { success: false, error: "dailyTargetChanged" };
      },
      { onSuccess: handleClose },
    );
  };

  const actionLabels = t.actions;

  return createPortal(
    <>
      {/* Overlay */}
      <div
        hidden={suspended}
        inert={suspended}
        data-mobile-modal="true"
        className="fixed inset-0 z-panel"
        onClick={loading ? undefined : handleClose}
      >
        <div className="absolute inset-0 bg-black/20" />
        {/* Bottom sheet */}
        <div
          className="absolute inset-x-0 bottom-0 flex max-h-[calc(100dvh-var(--safe-top)-0.5rem)] flex-col overflow-hidden rounded-t-xl bg-card shadow-panel animate-in slide-in-from-bottom-4 duration-normal"
          onClick={(e) => e.stopPropagation()}
          role="dialog"
          aria-modal="true"
          aria-label={`${room.unit.unit_no} ${dictionaries[locale].statuses[unitStatus]}`}
        >
          {/* Handle */}
          <div className="flex justify-center pt-3 pb-1">
            <div className="h-1 w-10 rounded-full bg-muted-foreground/40" />
          </div>

          {/* Header */}
          <div className="flex items-center justify-between px-5 py-2">
            <div className="flex items-baseline gap-2.5">
              <span className="font-mono text-xl font-semibold text-foreground">
                {room.unit.unit_no}
              </span>
              <StatusBadge status={unitStatus} label={dictionaries[locale].statuses[unitStatus]} />
            </div>
            <button
              onClick={handleClose}
              disabled={loading}
              className="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              aria-label={actionLabels.cancel}
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {actionError && (
            <p role="alert" className="px-5 py-2 text-sm text-accentRed-600">
              {actionError}
            </p>
          )}
          <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pb-[calc(1.5rem+var(--safe-bottom))]">
            {!readOnly && booking && (
              <PendingDailyPayment
                pending={pending}
                disabled={loading}
                locale={locale}
                onCheck={() =>
                  void runOptimisticOperation(
                    actionLabels.recordPayment,
                    () => recordSupplementaryPayment(null),
                    { onSuccess: handleClose },
                  )
                }
              />
            )}
            {/* Guest info */}
            {room.customer && (
              <div className="rounded-xl border border-border bg-muted/50 p-3.5 space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-muted-foreground">{t.drawer.guest}</p>
                </div>
                <p className="text-sm font-semibold text-foreground">{room.customer.name}</p>
                {room.customer.phone && (
                  <button
                    onClick={handleCopyPhone}
                    className="flex min-h-11 items-center gap-2 text-sm text-accentBlue-600 active:opacity-70"
                  >
                    <Phone className="h-3.5 w-3.5" />
                    {room.customer.phone}
                    {phoneCopied ? (
                      <Check className="h-3.5 w-3.5 text-accentGreen-600" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                )}
              </div>
            )}

            {/* Stay info */}
            {room.booking && (
              <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
                <div className="grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <p className="text-muted-foreground/60">{t.drawer.checkIn}</p>
                    <p className="font-medium text-foreground">{room.booking.check_in}</p>
                  </div>
                  <div>
                    <p className="text-muted-foreground/60">{t.drawer.checkOut}</p>
                    <p className="font-medium text-foreground">
                      {room.booking.checkout_mode === "open"
                        ? t.drawer.openEnded
                        : (room.booking.check_out ?? t.drawer.openEnded)}
                    </p>
                  </div>
                </div>
                {room.billing && (
                  <div className="mt-3 pt-3 border-t border-border/60">
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-muted-foreground/60">{t.drawer.nights}</span>
                      <span className="font-medium text-foreground">{room.billing.nights}</span>
                    </div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-muted-foreground/60">{t.drawer.paid}</span>
                      <span className="font-semibold text-accentGreen-600">
                        {formatXof(room.totalPaid)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between text-xs mb-1.5">
                      <span className="text-muted-foreground/60">{t.drawer.total}</span>
                      <span className="font-medium text-foreground">
                        {formatXof(room.billing.finalAmount)}
                      </span>
                    </div>
                    {room.billing.outstanding > 0 && (
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-muted-foreground/60">{t.drawer.outstanding}</span>
                        <span className="font-semibold text-accentRed-600">
                          {formatXof(room.billing.outstanding)}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {room.booking && (
              <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
                <BookingNotesEditor
                  booking={room.booking}
                  buildingId={room.unit.building_id}
                  locale={locale}
                  readOnly={readOnly}
                />
              </div>
            )}
            <div className="rounded-xl border border-border bg-card p-3.5 shadow-xs">
              <p className="mb-1 text-xs font-medium text-muted-foreground">
                {locale === "zh" ? "房源备注" : "Note du logement"}
              </p>
              <p className="whitespace-pre-wrap break-words text-xs text-foreground/70">
                {room.unit.notes || t.drawer.noNotes}
              </p>
            </div>

            {/* Payment input (when payment action active) */}
            {!readOnly && action?.type === "payment" && (
              <div className="rounded-xl border border-accentBlue-200 bg-accentBlue-50 p-3.5">
                <p className="mb-2 text-xs font-medium text-foreground">
                  {actionLabels.recordPaymentTitle}
                </p>
                <div className="flex gap-2">
                  <input
                    type="number"
                    inputMode="decimal"
                    value={paymentAmount}
                    disabled={loading}
                    onChange={(e) => setPaymentAmount(e.target.value)}
                    placeholder={actionLabels.recordPaymentPlaceholder}
                    className="flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-offset-2 placeholder:text-muted-foreground/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/60"
                    autoFocus
                  />
                  <Button
                    variant="default"
                    size="sm"
                    onClick={executeAction}
                    disabled={loading || !paymentAmount || Number(paymentAmount) <= 0}
                    className="min-h-11"
                  >
                    {pendingLabel || actionLabels.save}
                  </Button>
                </div>
              </div>
            )}

            {/* Extend stay input (when extend action active) */}
            {!readOnly && action?.type === "extendStay" && room.booking && (
              <div className="rounded-xl border border-cyan-200 bg-cyan-50 p-3.5">
                <p className="mb-2 text-xs font-medium text-foreground">
                  {actionLabels.extendStayDesc}
                </p>
                <div className="flex gap-2 items-end">
                  <div className="flex-1">
                    <label className="text-xs text-muted-foreground block mb-1">
                      {locale === "zh" ? "新离店日期" : "Nouvelle date départ"}
                    </label>
                    <DateInput
                      value={extendDate}
                      onChangeValue={setExtendDate}
                      min={room.booking.check_out ?? businessDate()}
                      className="w-full rounded-lg border border-border bg-card px-3 py-2 text-sm text-foreground outline-offset-2 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring/60"
                      autoFocus
                    />
                  </div>
                  <Button
                    variant="default"
                    size="sm"
                    onClick={executeAction}
                    disabled={loading || !extendDate}
                    className="min-h-11"
                  >
                    {pendingLabel || actionLabels.save}
                  </Button>
                </div>
              </div>
            )}

            {/* Primary actions */}
            <fieldset disabled={loading} className="min-w-0 space-y-2" hidden={readOnly}>
              {cancellableBooking &&
                (hasKnownPayments ? (
                  <p className="rounded-xl border border-border bg-muted/50 px-4 py-3 text-sm text-muted-foreground">
                    {formatDailyRentalError("bookingHasPayments", locale)}
                  </p>
                ) : (
                  <button
                    type="button"
                    disabled={loading}
                    onClick={() => {
                      setAction(null);
                      setCancellationError(null);
                      setCancellationBookingId(cancellableBooking.id);
                    }}
                    className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-accentRed-600 active:bg-muted/50 disabled:opacity-50"
                  >
                    <span className="flex items-center gap-2">
                      <UserX className="h-4 w-4" />
                      {cancelReservationLabel}
                    </span>
                    <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                  </button>
                ))}
              {isOccupied && (
                <>
                  <button
                    onClick={() => setAction({ type: "checkout" })}
                    className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-foreground active:bg-muted/50"
                  >
                    <span className="flex items-center gap-2">
                      <DoorOpen className="h-4 w-4 text-accentBlue-600" />
                      {actionLabels.checkOut}
                    </span>
                    <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                  </button>
                  <button
                    onClick={() => setAction({ type: "payment" })}
                    className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-foreground active:bg-muted/50"
                  >
                    <span className="flex items-center gap-2">
                      <CreditCard className="h-4 w-4 text-accentGreen-600" />
                      {actionLabels.recordPayment}
                    </span>
                    <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                  </button>
                </>
              )}

              {isCleaning && room.cleaningTask && (
                <button
                  onClick={() => setAction({ type: "cleaning" })}
                  className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-foreground active:bg-muted/50"
                >
                  <span className="flex items-center gap-2">
                    <Check className="h-4 w-4 text-accentGreen-600" />
                    {actionLabels.completeCleaning}
                  </span>
                  <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                </button>
              )}

              {/* More actions toggle */}
              {!showMore ? (
                <button
                  onClick={() => setShowMore(true)}
                  className="flex min-h-[44px] w-full items-center justify-center gap-1 rounded-xl px-4 py-2.5 text-xs font-medium text-muted-foreground active:bg-muted/50"
                >
                  {t.roomCard.more}
                </button>
              ) : (
                <div className="space-y-2 pt-1">
                  {isOccupied && (
                    <button
                      onClick={() => setAction({ type: "extendStay" })}
                      className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-foreground active:bg-muted/50"
                    >
                      <span className="flex items-center gap-2">
                        <CalendarPlus className="h-4 w-4 text-brand-cyan-600" />
                        {actionLabels.extendStay}
                      </span>
                      <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                    </button>
                  )}
                  {(isOccupied || isAvailable) && (
                    <button
                      onClick={() => setAction({ type: "maintenance" })}
                      className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-foreground active:bg-muted/50"
                    >
                      <span className="flex items-center gap-2">
                        <Wrench className="h-4 w-4 text-accentRed-600" />
                        {actionLabels.maintenance}
                      </span>
                      <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                    </button>
                  )}
                  {(isOccupied || isAvailable) && (
                    <button
                      onClick={() => setAction({ type: "lock" })}
                      className="flex min-h-[44px] w-full items-center justify-between rounded-xl border border-border bg-card px-4 py-3 text-sm font-medium text-foreground active:bg-muted/50"
                    >
                      <span className="flex items-center gap-2">
                        <Lock className="h-4 w-4 text-foreground/60" />
                        {actionLabels.lock}
                      </span>
                      <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                    </button>
                  )}
                  {room.unit.status === "maintenance" || room.unit.status === "locked" ? (
                    <button
                      onClick={() => setAction({ type: "markAvailable" })}
                      className="flex w-full items-center justify-between rounded-xl border border-border bg-white px-4 py-3 text-sm font-semibold text-brand-green-700 active:bg-muted/50 min-h-[44px]"
                    >
                      <span className="flex items-center gap-2">
                        <Unlock className="h-4 w-4 text-accentGreen-600" />
                        {actionLabels.markAvailable}
                      </span>
                      <ChevronRight className="h-4 w-4 text-muted-foreground/60" />
                    </button>
                  ) : null}
                </div>
              )}
            </fieldset>
          </div>
        </div>
      </div>

      {/* Confirmation dialogs */}
      <ConfirmDialog
        open={
          !suspended &&
          !readOnly &&
          cancellationBookingId !== null &&
          cancellationBookingId === booking?.id
        }
        onClose={() => {
          setCancellationBookingId(null);
          setCancellationError(null);
        }}
        onConfirm={confirmCancellation}
        title={cancelReservationLabel}
        description={
          locale === "zh"
            ? "取消后将释放这笔预订占用的日期。"
            : "Les dates bloquées par cette réservation seront libérées."
        }
        confirmLabel={locale === "zh" ? "确认取消预订" : "Confirmer l’annulation"}
        locale={locale}
        loading={loading}
        confirmDisabled={!cancellableBooking || hasKnownPayments}
      >
        {cancellationError && (
          <p className="text-sm text-accentRed-600" role="alert">
            {cancellationError}
          </p>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={!suspended && !readOnly && action?.type === "checkout"}
        onClose={() => setAction(null)}
        onConfirm={executeAction}
        title={actionLabels.checkOutConfirm}
        description={actionLabels.checkOutDesc}
        locale={locale}
        loading={loading}
      />
      <ConfirmDialog
        open={!suspended && !readOnly && action?.type === "maintenance"}
        onClose={() => setAction(null)}
        onConfirm={executeAction}
        title={actionLabels.maintenanceConfirm}
        description={actionLabels.maintenanceDesc}
        locale={locale}
        loading={loading}
      />
      <ConfirmDialog
        open={!suspended && !readOnly && action?.type === "lock"}
        onClose={() => setAction(null)}
        onConfirm={executeAction}
        title={actionLabels.lockConfirm}
        description={actionLabels.lockDesc}
        locale={locale}
        loading={loading}
      />
      <ConfirmDialog
        open={!suspended && !readOnly && action?.type === "markAvailable"}
        onClose={() => setAction(null)}
        onConfirm={executeAction}
        title={actionLabels.markAvailableConfirm}
        description={actionLabels.markAvailableDesc}
        locale={locale}
        loading={loading}
      />
      <ConfirmDialog
        open={!suspended && !readOnly && action?.type === "cleaning"}
        onClose={() => setAction(null)}
        onConfirm={executeAction}
        title={actionLabels.completeCleaning}
        locale={locale}
        loading={loading}
      />
    </>,
    portalTarget,
  );
}
