import { runFinanceRequest } from "@/features/finance/finance-request";
import { useState } from "react";
import { dictionaries } from "@/lib/i18n";
import { formatXof, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { formatDailyRentalError } from "./booking-presentation";
import { createBackfillBooking } from "./actions";
import { DailyCustomerSelect } from "./daily-customer-select";
import { businessDate } from "./receipt-analysis-query";
import { type BookingPanelProps, type RunPanelAction, stayNights } from "./booking-panel-model";
import { inputClass, labelClass } from "./booking-panel-fields";

export function BookingBackfillForm({
  locale,
  units,
  saving,
  runPanelAction,
  onBookingCreated,
}: Pick<BookingPanelProps, "locale" | "units" | "onBookingCreated"> & {
  saving: boolean;
  runPanelAction: RunPanelAction;
}) {
  const t = dictionaries[locale].dailyRentals;
  const formatError = (message?: string | null) => formatDailyRentalError(message, locale);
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
  const bfNights = stayNights(bfCheckIn, bfCheckOut);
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
          onChange={(event) => setBfStayStatus(event.target.value as "checked_in" | "checked_out")}
          className={inputClass}
        >
          <option value="checked_out">{locale === "zh" ? "已退房" : "Terminé"}</option>
          <option value="checked_in">{locale === "zh" ? "仍在住" : "Toujours en cours"}</option>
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
          <label className={labelClass}>{locale === "zh" ? "已收金额" : "Montant percu"}</label>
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
              <option value="bank_transfer">{locale === "zh" ? "银行转账" : "Virement"}</option>
              <option value="check">{locale === "zh" ? "支票" : "Chèque"}</option>
              <option value="other">{locale === "zh" ? "其他" : "Autre"}</option>
            </select>
          </div>
        </div>
      )}
      {bfCheckIn && bfCheckOut && (
        <p className="text-xs text-muted-foreground">
          {bfStayStatus === "checked_in" && (locale === "zh" ? "计划住宿：" : "Séjour prévu : ")}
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
          placeholder={locale === "zh" ? "如：补录2024年历史入住" : "ex: backfill sejour 2024"}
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
      <Button onClick={handleBackfillCreate} disabled={saving} className="w-full" variant="default">
        {saving ? "..." : locale === "zh" ? "确认补录" : "Confirmer le backfill"}
      </Button>
    </div>
  );
}
