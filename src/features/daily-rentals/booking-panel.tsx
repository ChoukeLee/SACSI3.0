"use client";

import { runFinanceRequest } from "@/features/finance/finance-request";
import { useState, useEffect, useMemo, useRef } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  UserX,
  Printer,
  DollarSign,
  Percent,
  Trash2,
  MoreHorizontal,
  WalletCards,
  CalendarClock,
  ChevronDown,
  LogIn,
} from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { formatXof, cn } from "@/lib/utils";
import { statusDisplayLabel } from "@/lib/display-labels";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateInput } from "@/components/ui/date-input";
import { RightDrawer, controlClass } from "@/components/ui/operational";
import type { UnitRow, DailyBookingRow } from "@/types/database";
import type { UnitStatus } from "@/types/domain";
import type { CustomerSummary } from "./customer-summary";
import {
  addDays,
  getLodgingBusinessTypeLabel,
  getLodgingBusinessTypeClass,
  formatDailyRentalError,
} from "./booking-presentation";
import { unitBuildingLabel } from "@/lib/unit-building-label";
import { printDailyReceipt } from "@/features/print";
import { calculateBilling } from "./billing";
import {
  allowCancelBooking,
  getDailyLodgingBusinessType,
  getPrimaryDailyAction,
  type DailyLodgingBusinessType,
} from "./daily-rental-policy";
import {
  createBooking,
  createBackfillBooking,
  confirmBooking,
  checkIn,
  checkOut,
  completeCleaning,
  extendStay,
  changeCheckoutDate,
  cancelBooking,
  recordSupplementaryPayment,
  applyDiscount,
  reversePayment,
  setFixedCheckout,
  voidErroneousCheckin,
} from "./actions";
import type { DailyOperationSnapshot } from "./actions";
import { ConfirmDialog } from "@/features/mobile/confirm-dialog";
import { shouldShowAdvanceReservationPayment } from "./daily-rental-policy";
import { notifyDailyDataChanged } from "./daily-read-invalidation";
import { DailyCustomerSelect } from "./daily-customer-select";
import { BookingNotesEditor } from "./booking-notes-editor";
import { businessDate } from "./receipt-analysis-query";

interface BookingPanelProps {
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

type DailyPricedUnit = UnitRow & { daily_rental_price_xof?: number | null };

type AdvancedTask =
  "payment" | "discount" | "extend" | "changeCheckout" | "fixedCheckout" | "correction" | null;

export function BookingPanel({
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

  const [newCustomerId, setNewCustomerId] = useState("");
  const [newCheckIn, setNewCheckIn] = useState(defaultDate ?? "");
  const [newCheckOut, setNewCheckOut] = useState("");
  const [newNightlyPrice, setNewNightlyPrice] = useState("40000");
  const [newCheckoutMode, setNewCheckoutMode] = useState<"fixed" | "open">("fixed");
  const [newNotes, setNewNotes] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const createRequestIdRef = useRef<string | null>(null);

  const [prepaidAmount, setPrepaidAmount] = useState("");
  const [suppAmount, setSuppAmount] = useState("");
  const [suppPaymentDate, setSuppPaymentDate] = useState(new Date().toISOString().slice(0, 10));
  const [actualCheckOut, setActualCheckOut] = useState(new Date().toISOString().slice(0, 10));
  const [discountAmount, setDiscountAmount] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [extendDays, setExtendDays] = useState("1");
  const [fixedCheckOutDate, setFixedCheckOutDate] = useState("");
  const [changedCheckOutDate, setChangedCheckOutDate] = useState("");
  const [actionError, setActionError] = useState("");
  const [deleteTarget, setDeleteTarget] = useState<{ id: string; amount: number } | null>(null);
  const [cancelBookingId, setCancelBookingId] = useState<string | null>(null);
  const cancelBookingButton = useRef<HTMLButtonElement>(null);
  const [reversalReason, setReversalReason] = useState("");
  const [showAdvancedActions, setShowAdvancedActions] = useState(false);
  const [activeAdvancedTask, setActiveAdvancedTask] = useState<AdvancedTask>(null);
  const [showPaymentHistory, setShowPaymentHistory] = useState(false);
  const [correctionReason, setCorrectionReason] = useState("");
  const [confirmCorrection, setConfirmCorrection] = useState(false);
  const changeCheckoutRequestIdRef = useRef<string | null>(null);
  const [checkoutCorrectionDate, setCheckoutCorrectionDate] = useState(
    booking?.actual_check_out ?? booking?.check_out ?? "",
  );
  const [checkoutCorrectionReason, setCheckoutCorrectionReason] = useState("");
  const [checkoutCorrectionPreparing, setCheckoutCorrectionPreparing] = useState(false);
  const checkoutCorrectionRequestRef = useRef<{ signature: string; requestId: string } | null>(
    null,
  );

  // ── Backfill form state ──
  const [bfUnitId, setBfUnitId] = useState("");
  const [bfCustomerId, setBfCustomerId] = useState("");
  const [bfStayStatus, setBfStayStatus] = useState<"checked_in" | "checked_out">("checked_out");
  const [bfCheckIn, setBfCheckIn] = useState("");
  const [bfCheckOut, setBfCheckOut] = useState("");
  const [bfNightlyPrice, setBfNightlyPrice] = useState("40000");
  const [bfPaidAmount, setBfPaidAmount] = useState("0");
  const [bfPaymentDate, setBfPaymentDate] = useState("");
  const [bfPaymentMethod, setBfPaymentMethod] = useState("");
  const [bfReason, setBfReason] = useState("");
  const [bfNotes, setBfNotes] = useState("");
  const [bfError, setBfError] = useState("");

  useEffect(() => {
    if (defaultDate) {
      setNewCheckIn(defaultDate);
      const nextDay = new Date(defaultDate + "T00:00:00Z");
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      setNewCheckOut(
        defaultCheckOut && defaultCheckOut > defaultDate
          ? defaultCheckOut
          : nextDay.toISOString().slice(0, 10),
      );
    }
  }, [defaultDate, defaultCheckOut]);

  useEffect(() => {
    setShowAdvancedActions(false);
    setActiveAdvancedTask(null);
    setShowPaymentHistory(false);
    setActionError("");
    setCorrectionReason("");
    setConfirmCorrection(false);
    setChangedCheckOutDate(booking?.check_out ?? "");
    setCheckoutCorrectionDate(booking?.actual_check_out ?? booking?.check_out ?? "");
    setCheckoutCorrectionReason("");
    checkoutCorrectionRequestRef.current = null;
    changeCheckoutRequestIdRef.current = null;
  }, [booking?.id, booking?.check_out, booking?.actual_check_out]);

  const selectedUnit = unitId
    ? (units.find((u) => u.id === unitId) as DailyPricedUnit | null)
    : null;
  useEffect(() => {
    if (!isNew || !selectedUnit?.daily_rental_price_xof) return;
    setNewNightlyPrice(String(selectedUnit.daily_rental_price_xof));
  }, [isNew, selectedUnit?.id, selectedUnit?.daily_rental_price_xof]);
  const bookingPayments = useMemo(
    () => payments.filter((p) => p.source_id === booking?.id),
    [payments, booking],
  );
  const totalPaid = bookingPayments.reduce((s, p) => s + Number(p.amount), 0);
  const canCancelBooking = !!booking && !readOnly && allowCancelBooking(booking).allowed;
  const cancellationHasPayments = totalPaid !== 0 || Number(booking?.prepaid_amount_xof ?? 0) !== 0;
  const confirmingCancellation =
    canCancelBooking && booking.id === cancelBookingId && !cancellationHasPayments;
  const cancellationTitle = locale === "zh" ? "取消这笔预订？" : "Annuler cette réservation ?";
  const actualRefunds = bookingPayments.filter((p) => p.request_kind === "daily_refund");
  const reversedPaymentIds = useMemo(
    () => new Set(bookingPayments.map((payment) => payment.reversal_of_payment_id).filter(Boolean)),
    [bookingPayments],
  );
  const positiveBookingPayments = useMemo(
    () =>
      bookingPayments
        .filter((payment) => Number(payment.amount) > 0)
        .sort((left, right) => right.payment_date.localeCompare(left.payment_date)),
    [bookingPayments],
  );

  const newNights = useMemo(() => {
    if (!newCheckIn || !newCheckOut) return 0;
    return Math.max(
      0,
      Math.ceil(
        (new Date(newCheckOut).getTime() - new Date(newCheckIn).getTime()) / (1000 * 60 * 60 * 24),
      ),
    );
  }, [newCheckIn, newCheckOut]);

  const newTotal = newNights * (parseInt(newNightlyPrice, 10) || 0);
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
      setSuppAmount(String(outstanding));
      setSuppPaymentDate(new Date().toISOString().slice(0, 10));
    }
  }, [booking?.id, booking?.status, hasOutstandingBalance, outstanding]);

  const toN = (s: string) => parseInt(s, 10) || 0;

  const inputClass = cn("w-full bg-card", controlClass);
  const labelClass = "mb-1 block text-xs font-semibold text-muted-foreground";
  const formatError = (message?: string | null) => formatDailyRentalError(message, locale);
  const runPanelAction = async (
    action: () => Promise<{
      success: boolean;
      error?: string;
      data?: DailyOperationSnapshot;
    } | void>,
    options: {
      closeOnSuccess?: boolean;
      clearAdvancedTask?: boolean;
    } = {},
  ) => {
    setSaving(true);
    setActionError("");
    setError("");
    if (options.clearAdvancedTask) setActiveAdvancedTask(null);
    try {
      const result = await action();
      if (result && result.success === false) {
        setActionError(formatError(result.error ?? "unknownError"));
        return;
      }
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

  const handleCreate = async () => {
    if (!newCustomerId) {
      setError(t.booking.noCustomer);
      return;
    }
    if (newCheckoutMode === "fixed" && newNights <= 0) {
      setError(formatError("invalidDateRange"));
      return;
    }
    setError("");
    const nightlyPrice = toN(newNightlyPrice) || 40000;
    const requestId = createRequestIdRef.current ?? crypto.randomUUID();
    createRequestIdRef.current = requestId;
    await runPanelAction(
      async () =>
        createBooking({
          unitId: unitId!,
          customerId: newCustomerId,
          checkIn: newCheckIn,
          checkOut: newCheckoutMode === "fixed" ? newCheckOut : undefined,
          checkoutMode: newCheckoutMode,
          nightlyPriceXof: nightlyPrice,
          notes: newNotes || undefined,
          requestId,
        }),
      { closeOnSuccess: true },
    );
  };

  const handleConfirmBooking = async () => {
    await runPanelAction(() => confirmBooking(booking!.id), { closeOnSuccess: true });
  };

  const handleCheckIn = async () => {
    const prepay = toN(prepaidAmount);
    const requestId = prepay > 0 ? crypto.randomUUID() : undefined;
    await runPanelAction(() => checkIn(booking!.id, prepay, requestId), { closeOnSuccess: true });
  };

  const handleReservationPayment = async () => {
    const amount = toN(prepaidAmount);
    if (amount <= 0 || amount > outstanding) return;
    await runPanelAction(() =>
      recordSupplementaryPayment({
        bookingId: booking!.id,
        amount,
        paymentDate: suppPaymentDate || undefined,
        requestId: crypto.randomUUID(),
      }),
    );
    setPrepaidAmount("");
  };

  const handleCheckOut = async () => {
    const disc = toN(discountAmount);
    await runPanelAction(
      () =>
        checkOut(booking!.id, {
          actualCheckOut: booking?.checkout_mode === "open" ? actualCheckOut : undefined,
          discountAmount: disc || undefined,
          discountReason: discountReason || undefined,
        }),
      { closeOnSuccess: true },
    );
  };

  const handleSuppPayment = async () => {
    const amt = toN(suppAmount);
    if (amt <= 0) return;
    await runPanelAction(
      () =>
        recordSupplementaryPayment({
          bookingId: booking!.id,
          amount: amt,
          paymentDate: suppPaymentDate || undefined,
          requestId: crypto.randomUUID(),
        }),
      { closeOnSuccess: true, clearAdvancedTask: true },
    );
    setSuppAmount("");
  };

  const handleDiscount = async () => {
    const amt = toN(discountAmount);
    if (amt <= 0) return;
    await runPanelAction(
      () =>
        applyDiscount({
          bookingId: booking!.id,
          amount: amt,
          reason: discountReason || (locale === "zh" ? "手动优惠" : "Remise manuelle"),
        }),
      { closeOnSuccess: true, clearAdvancedTask: true },
    );
    setDiscountAmount("");
    setDiscountReason("");
  };

  const handleExtend = async () => {
    const days = toN(extendDays) || 1;
    const extraAmount = Math.round(Number(booking!.nightly_price_xof) * days);
    const nextCheckOut = booking!.check_out ? addDays(booking!.check_out, days) : "";
    await runPanelAction(
      () => extendStay(booking!.id, nextCheckOut, days, extraAmount, crypto.randomUUID()),
      { closeOnSuccess: true },
    );
  };

  const fixedCheckOutNights = useMemo(() => {
    if (!booking || !fixedCheckOutDate) return 0;
    return Math.max(
      0,
      Math.ceil(
        (new Date(fixedCheckOutDate).getTime() - new Date(booking.check_in).getTime()) /
          (1000 * 60 * 60 * 24),
      ),
    );
  }, [booking, fixedCheckOutDate]);

  const handleSetFixedCheckout = async () => {
    if (!fixedCheckOutDate) {
      setActionError(formatError("checkOutRequired"));
      return;
    }
    await runPanelAction(() => setFixedCheckout(booking!.id, fixedCheckOutDate), {
      closeOnSuccess: true,
    });
  };

  const handleChangeCheckoutDate = async () => {
    if (!changedCheckOutDate) {
      setActionError(formatError("checkOutRequired"));
      return;
    }
    const requestId = changeCheckoutRequestIdRef.current ?? crypto.randomUUID();
    changeCheckoutRequestIdRef.current = requestId;
    await runPanelAction(() => changeCheckoutDate(booking!.id, changedCheckOutDate, requestId), {
      closeOnSuccess: true,
    });
  };

  const changedCheckoutNights = useMemo(() => {
    if (!booking || !changedCheckOutDate) return 0;
    return Math.max(
      0,
      Math.round(
        (Date.parse(`${changedCheckOutDate}T00:00:00Z`) -
          Date.parse(`${booking.check_in}T00:00:00Z`)) /
          86400000,
      ),
    );
  }, [booking, changedCheckOutDate]);
  const changedCheckoutFinal = Math.max(
    0,
    changedCheckoutNights * Number(booking?.nightly_price_xof ?? 0) -
      Number(booking?.manual_discount_amount_xof ?? 0),
  );

  const checkoutCorrectionNights = useMemo(() => {
    if (!booking || !checkoutCorrectionDate) return 0;
    return Math.max(
      0,
      Math.round(
        (Date.parse(`${checkoutCorrectionDate}T00:00:00Z`) -
          Date.parse(`${booking.check_in}T00:00:00Z`)) /
          86400000,
      ),
    );
  }, [booking, checkoutCorrectionDate]);
  const checkoutCorrectionGross =
    checkoutCorrectionNights * Number(booking?.nightly_price_xof ?? 0);
  const checkoutCorrectionReasonLength = Array.from(checkoutCorrectionReason.trim()).length;
  const checkoutCorrectionFinal = Math.max(
    0,
    checkoutCorrectionGross - Number(booking?.manual_discount_amount_xof ?? 0),
  );

  const handlePrepareCheckoutCorrection = async () => {
    if (!booking || !checkoutCorrectionDate || checkoutCorrectionReasonLength < 5) return;
    setCheckoutCorrectionPreparing(true);
    setActionError("");
    try {
      const requestFields = {
        operation: "correct_checkout",
        originalInstruction: `更正日租订单实际退房日期为 ${checkoutCorrectionDate}；保留已有收款并按原日价重算应收。`,
        bookingId: booking.id,
        actualCheckOut: checkoutCorrectionDate,
        discountAmountXof: Number(booking.manual_discount_amount_xof ?? 0),
        reason: checkoutCorrectionReason.trim(),
        inputSource: "natural_language",
      };
      const signature = JSON.stringify(requestFields);
      if (checkoutCorrectionRequestRef.current?.signature !== signature) {
        checkoutCorrectionRequestRef.current = { signature, requestId: crypto.randomUUID() };
      }
      const request = {
        ...requestFields,
        requestId: checkoutCorrectionRequestRef.current.requestId,
      };
      const preparedResponse = await fetch("/api/operator/v1/booking-operations/prepare", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(request),
      });
      const prepared = await preparedResponse.json();
      if (!preparedResponse.ok || typeof prepared.previewProof !== "string") {
        throw new Error(prepared.message ?? prepared.code ?? "operation_unavailable");
      }
      const draftResponse = await fetch("/api/operator/v1/booking-operations/drafts", {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ request, previewProof: prepared.previewProof }),
      });
      const draft = await draftResponse.json();
      if (
        !draftResponse.ok ||
        typeof draft.confirmationPath !== "string" ||
        !["awaiting_account_confirmation", "completed_previously"].includes(draft.status)
      ) {
        throw new Error(draft.message ?? draft.code ?? "operation_unavailable");
      }
      router.push(`${locale === "fr" ? "/fr" : ""}${draft.confirmationPath}`);
    } catch (prepareError) {
      setActionError(
        formatError(prepareError instanceof Error ? prepareError.message : "operation_unavailable"),
      );
    } finally {
      setCheckoutCorrectionPreparing(false);
    }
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
    if (!deleteTarget || !reversalReason.trim()) return;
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

  const bfNights = useMemo(() => {
    if (!bfCheckIn || !bfCheckOut) return 0;
    return Math.max(
      0,
      Math.ceil(
        (new Date(bfCheckOut).getTime() - new Date(bfCheckIn).getTime()) / (1000 * 60 * 60 * 24),
      ),
    );
  }, [bfCheckIn, bfCheckOut]);
  const bfTotal = bfNights * (parseInt(bfNightlyPrice, 10) || 0);

  const handleBackfillCreate = async () => {
    if (!bfUnitId) {
      setBfError(locale === "zh" ? "请选择房间。" : "Veuillez choisir une chambre.");
      return;
    }
    if (!bfCustomerId) {
      setBfError(t.booking.noCustomer);
      return;
    }
    if (!bfCheckIn || !bfCheckOut) {
      setBfError(formatError("invalidDateRange"));
      return;
    }
    if (
      bfCheckIn >= businessDate() ||
      bfCheckOut <= bfCheckIn ||
      (bfStayStatus === "checked_out" ? bfCheckOut > businessDate() : bfCheckOut < businessDate())
    ) {
      setBfError(
        formatError(
          bfStayStatus === "checked_out" ? "backfillMustBeCompleted" : "backfillMustBeInHouse",
        ),
      );
      return;
    }
    if (
      !Number.isSafeInteger(Number(bfNightlyPrice)) ||
      Number(bfNightlyPrice) <= 0 ||
      !Number.isSafeInteger(bfTotal) ||
      !Number.isSafeInteger(Number(bfPaidAmount)) ||
      Number(bfPaidAmount) < 0 ||
      Number(bfPaidAmount) > bfTotal
    ) {
      setBfError(
        locale === "zh"
          ? "请核对整数日价和已收金额，已收不能超过房费。"
          : "Vérifiez le tarif entier et le montant perçu.",
      );
      return;
    }
    if (!bfReason.trim()) {
      setBfError(locale === "zh" ? "请填写补录原因。" : "Veuillez indiquer la raison du backfill.");
      return;
    }
    if (Number(bfPaidAmount) > 0 && (!bfPaymentDate || !bfPaymentMethod)) {
      setBfError(
        locale === "zh"
          ? "请填写实际收款日期和方式。"
          : "Renseignez la date et le mode de paiement.",
      );
      return;
    }
    if (Number(bfPaidAmount) > 0 && bfPaymentDate > businessDate()) {
      setBfError(
        locale === "zh"
          ? "实际收款日期不能晚于今天。"
          : "La date d’encaissement ne peut pas être future.",
      );
      return;
    }
    setBfError("");
    await runPanelAction(
      async () => {
        const payload = {
          unitId: bfUnitId,
          customerId: bfCustomerId,
          checkIn: bfCheckIn,
          checkOut: bfCheckOut,
          ...(bfStayStatus === "checked_in" ? { stayStatus: bfStayStatus } : {}),
          nightlyPriceXof: Number(bfNightlyPrice),
          prepaidAmountXof: Number(bfPaidAmount),
          ...(Number(bfPaidAmount) > 0
            ? {
                paymentDate: bfPaymentDate,
                paymentMethod: bfPaymentMethod as "cash" | "check" | "bank_transfer" | "other",
              }
            : {}),
          reason: bfReason,
          notes: bfNotes || undefined,
        };
        const result = await runFinanceRequest("daily_backfill", bfUnitId, payload, (requestId) =>
          createBackfillBooking({ ...payload, requestId }),
        );
        if (result.success && result.data?.booking) onBookingCreated?.(result.data.booking);
        if (!result.success) setBfError(formatError(result.error));
        return result;
      },
      { closeOnSuccess: true },
    );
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
        <div className="space-y-4">
          {/* New Booking */}
          {isNew && (
            <>
              <div>
                <label className={labelClass}>{t.booking.customer}</label>
                <DailyCustomerSelect
                  buildingId={selectedUnit?.building_id ?? null}
                  value={newCustomerId}
                  onChange={setNewCustomerId}
                  locale={locale}
                  placeholder={t.booking.noCustomer}
                />
              </div>
              <div>
                <label className={labelClass}>{t.checkoutModeLabel}</label>
                <div
                  className="grid grid-cols-2 gap-2"
                  role="radiogroup"
                  aria-label={t.checkoutModeLabel}
                >
                  {[
                    { value: "fixed" as const, label: t.fixedCheckout },
                    { value: "open" as const, label: t.openCheckout },
                  ].map((item) => (
                    <button
                      key={item.value}
                      type="button"
                      onClick={() => setNewCheckoutMode(item.value)}
                      className={cn(
                        "h-9 rounded-lg border px-3 text-sm font-medium shadow-xs transition-colors",
                        newCheckoutMode === item.value
                          ? "border-primary bg-primary text-primary-foreground"
                          : "border-border bg-card text-muted-foreground hover:bg-white hover:text-foreground",
                      )}
                      role="radio"
                      aria-checked={newCheckoutMode === item.value}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">
                  {t.checkoutModeHint}
                </p>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>{t.booking.checkInDate}</label>
                  <DateInput
                    value={newCheckIn}
                    onChangeValue={setNewCheckIn}
                    className={inputClass}
                    min={new Date().toISOString().slice(0, 10)}
                  />
                </div>
                {newCheckoutMode === "fixed" && (
                  <div>
                    <label className={labelClass}>{t.booking.checkOutDate}</label>
                    <DateInput
                      value={newCheckOut}
                      onChangeValue={setNewCheckOut}
                      className={inputClass}
                    />
                  </div>
                )}
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>{t.booking.nightlyPrice}</label>
                  <input
                    type="number"
                    value={newNightlyPrice}
                    onChange={(e) => setNewNightlyPrice(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>{t.booking.totalAmount}</label>
                  <p className="mt-2 text-sm font-semibold text-foreground">
                    {newCheckoutMode === "fixed"
                      ? `${newNights} ${t.booking.nights} = ${formatXof(newTotal)}`
                      : `${t.booking.nights}×${newNightlyPrice.toLocaleString()} ${locale === "zh" ? "起" : "min"}`}
                  </p>
                </div>
              </div>
              <div>
                <label className={labelClass}>{t.booking.notes}</label>
                <textarea
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  rows={2}
                  className={cn(inputClass, "resize-none overflow-hidden")}
                />
              </div>
              {error && (
                <p className="text-sm text-accentRed-600" role="alert">
                  {error}
                </p>
              )}
              <Button onClick={handleCreate} disabled={saving} className="w-full" variant="default">
                {saving ? "..." : t.booking.newBooking}
              </Button>
            </>
          )}

          {/* ── Backfill Form (admin only) ── */}
          {isBackfill && (
            <div className="space-y-3">
              <div className="rounded-lg border border-accentAmber-200 bg-accentAmber-50 p-3 text-xs text-accentAmber-700">
                {bfStayStatus === "checked_in"
                  ? locale === "zh"
                    ? "补录过去入住、目前仍在住的住宿。房间将登记为在住，退房日期为计划日期。"
                    : "Saisir un séjour commencé dans le passé et toujours en cours. La chambre sera occupée ; le départ est prévu."
                  : locale === "zh"
                    ? "补录已结束的住宿，填写实际退房日期。不会改变当前房态或创建保洁任务。"
                    : "Saisir un séjour terminé avec sa date de départ réelle, sans modifier l’état actuel de la chambre ni créer de ménage."}
              </div>
              <div>
                <label htmlFor="backfill-stay-status" className={labelClass}>
                  {locale === "zh" ? "住宿状态" : "État du séjour"}
                </label>
                <select
                  id="backfill-stay-status"
                  value={bfStayStatus}
                  onChange={(event) =>
                    setBfStayStatus(event.target.value as "checked_in" | "checked_out")
                  }
                  className={inputClass}
                >
                  <option value="checked_out">{locale === "zh" ? "已退房" : "Terminé"}</option>
                  <option value="checked_in">
                    {locale === "zh" ? "仍在住" : "Toujours en cours"}
                  </option>
                </select>
              </div>
              <div>
                <label htmlFor="backfill-unit" className={labelClass}>
                  {locale === "zh" ? "房间" : "Chambre"}
                </label>
                <select
                  id="backfill-unit"
                  value={bfUnitId}
                  onChange={(e) => setBfUnitId(e.target.value)}
                  className={inputClass}
                >
                  <option value="">{locale === "zh" ? "选择房间" : "Choisir"}</option>
                  {units.map((u) => (
                    <option key={u.id} value={u.id}>
                      {u.unit_no} ({u.floor_label})
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelClass}>{t.booking.customer}</label>
                <DailyCustomerSelect
                  buildingId={units.find((unit) => unit.id === bfUnitId)?.building_id ?? null}
                  value={bfCustomerId}
                  onChange={setBfCustomerId}
                  locale={locale}
                  placeholder={t.booking.noCustomer}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>{t.booking.checkInDate}</label>
                  <DateInput
                    aria-label={t.booking.checkInDate}
                    value={bfCheckIn}
                    onChangeValue={setBfCheckIn}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>
                    {bfStayStatus === "checked_in"
                      ? locale === "zh"
                        ? "计划退房日期"
                        : "Départ prévu"
                      : locale === "zh"
                        ? "实际退房日期"
                        : "Départ réel"}
                  </label>
                  <DateInput
                    aria-label={
                      bfStayStatus === "checked_in"
                        ? locale === "zh"
                          ? "计划退房日期"
                          : "Départ prévu"
                        : locale === "zh"
                          ? "实际退房日期"
                          : "Départ réel"
                    }
                    value={bfCheckOut}
                    onChangeValue={setBfCheckOut}
                    min={bfStayStatus === "checked_in" ? businessDate() : undefined}
                    max={bfStayStatus === "checked_out" ? businessDate() : undefined}
                    className={inputClass}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelClass}>{t.booking.nightlyPrice}</label>
                  <input
                    aria-label={t.booking.nightlyPrice}
                    type="number"
                    value={bfNightlyPrice}
                    onChange={(e) => setBfNightlyPrice(e.target.value)}
                    className={inputClass}
                  />
                </div>
                <div>
                  <label className={labelClass}>
                    {locale === "zh" ? "已收金额" : "Montant percu"}
                  </label>
                  <input
                    aria-label={locale === "zh" ? "已收金额" : "Montant percu"}
                    type="number"
                    value={bfPaidAmount}
                    onChange={(e) => setBfPaidAmount(e.target.value)}
                    className={inputClass}
                  />
                </div>
              </div>
              {Number(bfPaidAmount) > 0 && (
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="backfill-payment-date" className={labelClass}>
                      {locale === "zh" ? "实际收款日期" : "Date d’encaissement"}
                    </label>
                    <DateInput
                      id="backfill-payment-date"
                      value={bfPaymentDate}
                      onChangeValue={setBfPaymentDate}
                      max={businessDate()}
                      className={inputClass}
                    />
                  </div>
                  <div>
                    <label htmlFor="backfill-payment-method" className={labelClass}>
                      {locale === "zh" ? "收款方式" : "Mode de paiement"}
                    </label>
                    <select
                      id="backfill-payment-method"
                      value={bfPaymentMethod}
                      onChange={(e) => setBfPaymentMethod(e.target.value)}
                      className={inputClass}
                    >
                      <option value="">{locale === "zh" ? "请选择" : "Choisir"}</option>
                      <option value="cash">{locale === "zh" ? "现金" : "Espèces"}</option>
                      <option value="bank_transfer">
                        {locale === "zh" ? "银行转账" : "Virement"}
                      </option>
                      <option value="check">{locale === "zh" ? "支票" : "Chèque"}</option>
                      <option value="other">{locale === "zh" ? "其他" : "Autre"}</option>
                    </select>
                  </div>
                </div>
              )}
              {bfCheckIn && bfCheckOut && (
                <p className="text-xs text-muted-foreground">
                  {bfStayStatus === "checked_in" &&
                    (locale === "zh" ? "计划住宿：" : "Séjour prévu : ")}
                  {bfNights} {locale === "zh" ? "晚 ×" : "nuits ×"}{" "}
                  {parseInt(bfNightlyPrice, 10).toLocaleString()} = {formatXof(bfTotal)}{" "}
                  {parseInt(bfPaidAmount, 10) > 0 && (
                    <span className="text-accentGreen-600">
                      ({locale === "zh" ? "已收" : "percu"} {formatXof(parseInt(bfPaidAmount, 10))})
                    </span>
                  )}
                </p>
              )}
              <div>
                <label className={labelClass}>{locale === "zh" ? "补录原因 *" : "Raison *"}</label>
                <input
                  type="text"
                  aria-label={locale === "zh" ? "补录原因" : "Raison"}
                  value={bfReason}
                  onChange={(e) => setBfReason(e.target.value)}
                  className={inputClass}
                  placeholder={
                    locale === "zh" ? "如：补录2024年历史入住" : "ex: backfill sejour 2024"
                  }
                />
              </div>
              <div>
                <label className={labelClass}>{t.booking.notes}</label>
                <textarea
                  value={bfNotes}
                  onChange={(e) => setBfNotes(e.target.value)}
                  rows={2}
                  className={cn(inputClass, "resize-none overflow-hidden")}
                />
              </div>
              {bfError && (
                <p className="text-sm text-accentRed-600" role="alert">
                  {bfError}
                </p>
              )}
              <Button
                onClick={handleBackfillCreate}
                disabled={saving}
                className="w-full"
                variant="default"
              >
                {saving ? "..." : locale === "zh" ? "确认补录" : "Confirmer le backfill"}
              </Button>
            </div>
          )}

          {/* Booking Detail */}
          {booking && !isBackfill && (
            <>
              <section className="border-b border-border pb-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="truncate text-base font-semibold text-foreground">
                      {bookingCustomer?.name ?? booking.customer_id.slice(0, 8)}
                    </p>
                    {bookingCustomer?.phone && (
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {bookingCustomer.phone}
                      </p>
                    )}
                  </div>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() =>
                      printDailyReceipt(
                        { booking, unit: selectedUnit ?? null, customer: null },
                        locale,
                      )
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
                    {hasOutstandingBalance
                      ? formatXof(outstanding)
                      : locale === "zh"
                        ? "已付清"
                        : "Paye"}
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
                            (locale === "zh"
                              ? "调整原因待核对"
                              : "Motif de l’ajustement à vérifier")}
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
                                    onClick={() => {
                                      setDeleteTarget({
                                        id: payment.id,
                                        amount: Number(payment.amount),
                                      });
                                      setReversalReason("");
                                    }}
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
                      <div className="space-y-3">
                        {/* ── Checkout total + date ── */}
                        <div className="space-y-2 border-t border-border pt-3">
                          {booking.checkout_mode === "open" && (
                            <div>
                              <label className={labelClass}>{t.actualCheckOutDate}</label>
                              <DateInput
                                value={actualCheckOut}
                                onChangeValue={setActualCheckOut}
                                className={inputClass}
                              />
                            </div>
                          )}
                          {booking.checkout_mode === "open" && (
                            <div className="flex items-center justify-between gap-3 text-sm">
                              <span className="text-muted-foreground">
                                {t.booking.calculatedTotal}
                              </span>
                              <span className="font-semibold tabular-nums text-foreground">
                                {formatXof(finalDue)}
                              </span>
                            </div>
                          )}
                        </div>

                        <Button
                          variant="default"
                          size="lg"
                          onClick={handleCheckOut}
                          disabled={saving}
                          className="w-full justify-center font-semibold"
                        >
                          <Check />
                          {t.booking.confirmCheckOut}
                        </Button>

                        {/* More actions: choose one task, then show one focused form */}
                        <div className="rounded-lg border border-border bg-card">
                          <button
                            type="button"
                            onClick={() => {
                              setShowAdvancedActions((value) => !value);
                              setActiveAdvancedTask(null);
                            }}
                            className="flex h-10 w-full items-center justify-center gap-2 rounded-lg px-3 text-sm font-semibold text-foreground transition-colors hover:bg-muted/60"
                          >
                            <MoreHorizontal className="h-4 w-4" />
                            {showAdvancedActions
                              ? locale === "zh"
                                ? "收起更多业务"
                                : "Masquer"
                              : locale === "zh"
                                ? "更多业务操作"
                                : "Plus d'actions"}
                          </button>

                          {showAdvancedActions && (
                            <div className="border-t border-border p-3">
                              {activeAdvancedTask === null ? (
                                <div className="grid gap-2 sm:grid-cols-2">
                                  <button
                                    type="button"
                                    onClick={() => setActiveAdvancedTask("payment")}
                                    className="flex min-h-14 items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/70"
                                  >
                                    <DollarSign className="h-4 w-4 shrink-0 text-muted-foreground" />
                                    <span>
                                      <span className="block text-sm font-semibold">
                                        {locale === "zh" ? "补缴收款" : "Paiement"}
                                      </span>
                                      <span className="block text-xs text-muted-foreground">
                                        {locale === "zh" ? "登记追加收款" : "Ajouter un paiement"}
                                      </span>
                                    </span>
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => setActiveAdvancedTask("discount")}
                                    className="flex min-h-14 items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/70"
                                  >
                                    <Percent className="h-4 w-4 shrink-0 text-muted-foreground" />
                                    <span>
                                      <span className="block text-sm font-semibold">
                                        {locale === "zh" ? "优惠调整" : "Remise"}
                                      </span>
                                      <span className="block text-xs text-muted-foreground">
                                        {locale === "zh"
                                          ? "记录手动优惠原因"
                                          : "Ajuster le montant"}
                                      </span>
                                    </span>
                                  </button>
                                  {booking.checkout_mode === "fixed" && (
                                    <button
                                      type="button"
                                      onClick={() => setActiveAdvancedTask("changeCheckout")}
                                      className="flex min-h-14 items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/70"
                                    >
                                      <CalendarClock className="h-4 w-4 shrink-0 text-muted-foreground" />
                                      <span>
                                        <span className="block text-sm font-semibold">
                                          {locale === "zh"
                                            ? "修改退房日期"
                                            : "Modifier la date de départ"}
                                        </span>
                                        <span className="block text-xs text-muted-foreground">
                                          {locale === "zh"
                                            ? "可提前或延后，自动重算应收"
                                            : "Avancer ou repousser et recalculer le montant"}
                                        </span>
                                      </span>
                                    </button>
                                  )}
                                  {booking.checkout_mode === "open" && (
                                    <button
                                      type="button"
                                      onClick={() => setActiveAdvancedTask("fixedCheckout")}
                                      className="flex min-h-14 items-center gap-3 rounded-lg border border-border bg-muted/30 px-3 py-2 text-left transition-colors hover:bg-muted/70"
                                    >
                                      <CalendarClock className="h-4 w-4 shrink-0 text-muted-foreground" />
                                      <span>
                                        <span className="block text-sm font-semibold">
                                          {t.setFixedCheckout}
                                        </span>
                                        <span className="block text-xs text-muted-foreground">
                                          {locale === "zh"
                                            ? "把不固定离店改为固定日期"
                                            : "Fixer une date de depart"}
                                        </span>
                                      </span>
                                    </button>
                                  )}
                                  {canCorrectCheckin &&
                                    bookingPayments.length === 0 &&
                                    Number(booking.prepaid_amount_xof) === 0 && (
                                      <button
                                        type="button"
                                        onClick={() => setActiveAdvancedTask("correction")}
                                        className="flex min-h-14 items-center gap-3 rounded-lg border border-accentRed-200 bg-accentRed-50 px-3 py-2 text-left transition-colors hover:bg-accentRed-100"
                                      >
                                        <UserX className="h-4 w-4 shrink-0 text-accentRed-600" />
                                        <span>
                                          <span className="block text-sm font-semibold text-accentRed-700">
                                            {locale === "zh" ? "撤销误入住" : "Annuler l’arrivée"}
                                          </span>
                                          <span className="block text-xs text-accentRed-600">
                                            {locale === "zh"
                                              ? "管理员纠错"
                                              : "Correction administrateur"}
                                          </span>
                                        </span>
                                      </button>
                                    )}
                                </div>
                              ) : (
                                <div className="space-y-3">
                                  <div className="flex items-center justify-between gap-3">
                                    <div>
                                      <p className="text-sm font-semibold text-foreground">
                                        {activeAdvancedTask === "payment" &&
                                          (locale === "zh" ? "补缴收款" : "Paiement")}
                                        {activeAdvancedTask === "discount" &&
                                          (locale === "zh" ? "优惠调整" : "Remise")}
                                        {activeAdvancedTask === "extend" && t.booking.extendStay}
                                        {activeAdvancedTask === "changeCheckout" &&
                                          (locale === "zh"
                                            ? "修改退房日期"
                                            : "Modifier la date de départ")}
                                        {activeAdvancedTask === "fixedCheckout" &&
                                          t.setFixedCheckout}
                                        {activeAdvancedTask === "correction" &&
                                          (locale === "zh"
                                            ? "管理员纠错：撤销误入住"
                                            : "Correction admin : annuler une arrivée erronée")}
                                      </p>
                                      <p className="mt-0.5 text-xs text-muted-foreground">
                                        {locale === "zh"
                                          ? "只处理当前选中的业务动作"
                                          : "Action ciblee uniquement"}
                                      </p>
                                    </div>
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="sm"
                                      onClick={() => setActiveAdvancedTask(null)}
                                    >
                                      {locale === "zh" ? "返回" : "Retour"}
                                    </Button>
                                  </div>

                                  {activeAdvancedTask === "payment" && (
                                    <div className="space-y-2">
                                      <div className="grid grid-cols-[1fr_auto] gap-2">
                                        <input
                                          type="number"
                                          value={suppAmount}
                                          onChange={(e) => setSuppAmount(e.target.value)}
                                          className={inputClass}
                                          placeholder={t.booking.totalAmount}
                                        />
                                        <Button
                                          variant="secondary"
                                          size="sm"
                                          onClick={handleSuppPayment}
                                          disabled={saving || (parseInt(suppAmount, 10) || 0) <= 0}
                                          className="shrink-0"
                                        >
                                          <DollarSign className="h-3 w-3" />
                                          {locale === "zh" ? "收" : "+"}
                                        </Button>
                                      </div>
                                      <div>
                                        <DateInput
                                          value={suppPaymentDate}
                                          onChangeValue={setSuppPaymentDate}
                                          className={inputClass}
                                        />
                                      </div>
                                    </div>
                                  )}

                                  {activeAdvancedTask === "discount" && (
                                    <div className="space-y-2">
                                      <div className="grid grid-cols-2 gap-2">
                                        <input
                                          type="number"
                                          value={discountAmount}
                                          onChange={(e) => setDiscountAmount(e.target.value)}
                                          className={inputClass}
                                          placeholder={t.discountAmount}
                                        />
                                        <input
                                          type="text"
                                          value={discountReason}
                                          onChange={(e) => setDiscountReason(e.target.value)}
                                          className={inputClass}
                                          placeholder={t.discountReason}
                                        />
                                      </div>
                                      <Button
                                        variant="secondary"
                                        size="sm"
                                        onClick={handleDiscount}
                                        disabled={
                                          saving || (parseInt(discountAmount, 10) || 0) <= 0
                                        }
                                        className="w-full"
                                      >
                                        <Percent className="h-3 w-3 mr-1" />
                                        {t.applyDiscount}
                                      </Button>
                                    </div>
                                  )}

                                  {activeAdvancedTask === "extend" &&
                                    booking.checkout_mode === "fixed" && (
                                      <div className="flex items-center gap-2">
                                        <input
                                          type="number"
                                          min={1}
                                          value={extendDays}
                                          onChange={(e) => setExtendDays(e.target.value)}
                                          className="h-9 w-16 rounded-lg border border-border px-2 text-sm shadow-sm transition-colors duration-fast hover:border-ring/30 focus-visible:border-ring focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/20"
                                        />
                                        <span className="flex-1 text-xs text-foreground/70">
                                          +
                                          {formatXof(
                                            Number(booking.nightly_price_xof) *
                                              (parseInt(extendDays, 10) || 1),
                                          )}
                                        </span>
                                        <Button
                                          variant="secondary"
                                          size="sm"
                                          onClick={handleExtend}
                                          disabled={saving}
                                        >
                                          {t.booking.extendStay}
                                        </Button>
                                      </div>
                                    )}

                                  {activeAdvancedTask === "changeCheckout" &&
                                    booking.checkout_mode === "fixed" && (
                                      <div className="space-y-2">
                                        <p className="text-xs text-muted-foreground">
                                          {locale === "zh"
                                            ? "修改后会按原每晚价格重算房费并同步应收；已有收款保留。若新应收低于已收，系统会阻止提交。"
                                            : "Le montant sera recalculé au tarif actuel et la créance synchronisée. Les paiements restent inchangés."}
                                        </p>
                                        <div className="flex items-center gap-2">
                                          <DateInput
                                            value={changedCheckOutDate}
                                            onChangeValue={setChangedCheckOutDate}
                                            className={inputClass}
                                            min={booking.check_in}
                                          />
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={handleChangeCheckoutDate}
                                            disabled={
                                              saving ||
                                              !changedCheckOutDate ||
                                              changedCheckoutNights <= 0 ||
                                              changedCheckOutDate === booking.check_out
                                            }
                                            className="shrink-0"
                                          >
                                            {locale === "zh" ? "保存日期" : "Enregistrer"}
                                          </Button>
                                        </div>
                                        {changedCheckoutNights > 0 && (
                                          <p className="text-xs text-foreground/70">
                                            {locale === "zh"
                                              ? `${changedCheckoutNights} 晚 · 应收 ${formatXof(changedCheckoutFinal)}`
                                              : `${changedCheckoutNights} nuits · dû ${formatXof(changedCheckoutFinal)}`}
                                          </p>
                                        )}
                                      </div>
                                    )}

                                  {activeAdvancedTask === "fixedCheckout" &&
                                    booking.checkout_mode === "open" && (
                                      <div className="space-y-2">
                                        <p className="text-xs text-muted-foreground">
                                          {t.setFixedCheckoutDesc}
                                        </p>
                                        <div className="flex items-center gap-2">
                                          <DateInput
                                            value={fixedCheckOutDate}
                                            onChangeValue={setFixedCheckOutDate}
                                            className={inputClass}
                                            min={booking.check_in}
                                          />
                                          <Button
                                            variant="secondary"
                                            size="sm"
                                            onClick={handleSetFixedCheckout}
                                            disabled={saving || !fixedCheckOutDate}
                                            className="shrink-0"
                                          >
                                            {t.setFixedCheckoutButton}
                                          </Button>
                                        </div>
                                        {fixedCheckOutDate && fixedCheckOutNights > 0 && (
                                          <p className="text-xs text-foreground/70">
                                            {t.setFixedCheckoutNights
                                              .replace("{nights}", String(fixedCheckOutNights))
                                              .replace(
                                                "{amount}",
                                                formatXof(
                                                  fixedCheckOutNights *
                                                    Number(booking.nightly_price_xof),
                                                ),
                                              )}
                                          </p>
                                        )}
                                      </div>
                                    )}

                                  {activeAdvancedTask === "correction" &&
                                    canCorrectCheckin &&
                                    bookingPayments.length === 0 &&
                                    Number(booking.prepaid_amount_xof) === 0 && (
                                      <div className="space-y-3">
                                        <p className="text-xs text-muted-foreground">
                                          {locale === "zh"
                                            ? "仅用于重复或误录入住。撤销未收应收，保留历史；不会办理退房或生成保洁任务。"
                                            : "Doublon ou erreur uniquement. Historique conservé, sans départ ni ménage."}
                                        </p>
                                        <Input
                                          aria-label="误入住撤销原因"
                                          value={correctionReason}
                                          onChange={(event) =>
                                            setCorrectionReason(event.target.value)
                                          }
                                          disabled={saving}
                                          placeholder={
                                            locale === "zh"
                                              ? "填写纠错原因（至少5个字）"
                                              : "Motif de correction"
                                          }
                                        />
                                        <Button
                                          variant="outline"
                                          className="w-full border-accentRed-200 text-accentRed-600 hover:bg-accentRed-50 hover:text-accentRed-700"
                                          disabled={saving || correctionReason.trim().length < 5}
                                          onClick={() => setConfirmCorrection(true)}
                                        >
                                          <UserX className="h-4 w-4" />
                                          {locale === "zh"
                                            ? "撤销误入住"
                                            : "Annuler l’arrivée erronée"}
                                        </Button>
                                        <ConfirmDialog
                                          open={confirmCorrection}
                                          locale={locale}
                                          title={
                                            locale === "zh"
                                              ? "确认撤销误入住"
                                              : "Confirmer la correction"
                                          }
                                          description={correctionReason}
                                          loading={saving}
                                          confirmLabel={
                                            locale === "zh" ? "确认撤销误入住" : "Confirmer"
                                          }
                                          onClose={() => setConfirmCorrection(false)}
                                          onConfirm={() =>
                                            void runPanelAction(
                                              () =>
                                                voidErroneousCheckin(booking.id, correctionReason),
                                              { closeOnSuccess: true },
                                            )
                                          }
                                        />
                                      </div>
                                    )}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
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
                      <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3">
                        <div>
                          <p className="text-sm font-semibold text-amber-900">
                            {locale === "zh" ? "更正已退房日期" : "Corriger le départ enregistré"}
                          </p>
                          <p className="mt-0.5 text-xs text-amber-900/80">
                            {locale === "zh"
                              ? "只更正已发生的实际退房日期。系统会按原日价重算应收，保留原收款、房态和保洁记录；提交后还需本人核对确认。"
                              : "Corrige uniquement un départ déjà effectué. Le montant est recalculé au tarif initial ; les paiements, l’état du logement et le ménage sont conservés. Une confirmation personnelle sera demandée."}
                          </p>
                        </div>
                        {booking.checkout_mode !== "fixed" ||
                        Number(booking.settlement_adjustment_amount_xof ?? 0) !== 0 ||
                        !booking.actual_check_out ? (
                          <p className="text-xs text-amber-900/80">
                            {locale === "zh"
                              ? "此订单使用开放式住期、特殊结算价或缺少实际退房日期，暂不适用自助更正。"
                              : "Ce séjour ouvert, règlement spécial ou départ manquant nécessite une vérification manuelle."}
                          </p>
                        ) : (
                          <>
                            <div>
                              <label className={labelClass}>
                                {locale === "zh" ? "更正后的实际退房日期" : "Départ réel corrigé"}
                              </label>
                              <DateInput
                                value={checkoutCorrectionDate}
                                onChangeValue={setCheckoutCorrectionDate}
                                className={inputClass}
                                min={addDays(booking.check_in, 1)}
                                max={
                                  booking.actual_check_out < businessDate()
                                    ? booking.actual_check_out
                                    : businessDate()
                                }
                              />
                            </div>
                            <p className="text-xs text-amber-900/80">
                              {locale === "zh"
                                ? `原优惠 ${formatXof(Number(booking.manual_discount_amount_xof ?? 0))} 保留。`
                                : `La remise existante de ${formatXof(Number(booking.manual_discount_amount_xof ?? 0))} est conservée.`}
                            </p>
                            <div className="rounded-lg border border-amber-200/70 bg-white/70 p-2 text-xs text-foreground/80">
                              <p>
                                {locale === "zh" ? "预计房费" : "Montant estimé"}：
                                {checkoutCorrectionNights} {locale === "zh" ? "晚" : "nuits"} ·{" "}
                                {formatXof(checkoutCorrectionFinal)}
                              </p>
                              <p>
                                {locale === "zh" ? "已收" : "Déjà payé"} {formatXof(totalPaid)} ·{" "}
                                {locale === "zh" ? "更正后欠款" : "Solde après correction"}{" "}
                                {formatXof(Math.max(0, checkoutCorrectionFinal - totalPaid))}
                              </p>
                              {checkoutCorrectionFinal < totalPaid && (
                                <p className="mt-1 font-medium text-accentRed-700">
                                  {locale === "zh"
                                    ? "更正后应收低于已收，需先核对并登记实际退款，暂不能直接提交。"
                                    : "Le nouveau montant est inférieur aux paiements reçus. Vérifiez d’abord le remboursement réel."}
                                </p>
                              )}
                            </div>
                            <div>
                              <label className={labelClass}>
                                {locale === "zh" ? "更正原因" : "Motif de correction"}
                              </label>
                              <Input
                                value={checkoutCorrectionReason}
                                onChange={(event) =>
                                  setCheckoutCorrectionReason(event.target.value)
                                }
                                disabled={checkoutCorrectionPreparing}
                                placeholder={
                                  locale === "zh"
                                    ? "例如：客人10月14日实际离店，原记录日期错误"
                                    : "Ex. : départ réel le 14 octobre, date enregistrée incorrecte"
                                }
                              />
                              {checkoutCorrectionReasonLength < 5 && (
                                <p className="mt-1 text-xs text-amber-900/80" role="status">
                                  {locale === "zh"
                                    ? `更正原因至少5个字符，当前${checkoutCorrectionReasonLength}个；例如“客人提前退房”。`
                                    : `Saisissez au moins 5 caractères (${checkoutCorrectionReasonLength} actuellement), par exemple « départ anticipé du client ».`}
                                </p>
                              )}
                            </div>
                            <Button
                              type="button"
                              variant="outline"
                              onClick={handlePrepareCheckoutCorrection}
                              disabled={
                                checkoutCorrectionPreparing ||
                                !checkoutCorrectionDate ||
                                checkoutCorrectionDate >= booking.actual_check_out ||
                                checkoutCorrectionDate > businessDate() ||
                                checkoutCorrectionNights <= 0 ||
                                checkoutCorrectionReasonLength < 5 ||
                                checkoutCorrectionFinal < totalPaid
                              }
                              className="w-full border-amber-300"
                            >
                              {checkoutCorrectionPreparing
                                ? locale === "zh"
                                  ? "正在准备核对单…"
                                  : "Préparation…"
                                : locale === "zh"
                                  ? "查看并确认更正"
                                  : "Vérifier et confirmer"}
                            </Button>
                          </>
                        )}
                      </div>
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
              {actionError && (
                <p className="text-sm text-accentRed-600" role="alert">
                  {actionError}
                </p>
              )}
            </>
          )}
        </div>
      </RightDrawer>

      <ConfirmDialog
        open={deleteTarget !== null}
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
