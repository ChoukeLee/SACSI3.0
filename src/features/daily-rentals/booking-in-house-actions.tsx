import { useState } from "react";
import { Check, UserX, DollarSign, Percent, MoreHorizontal, CalendarClock } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { formatXof } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DateInput } from "@/components/ui/date-input";
import type { DailyBookingRow } from "@/types/database";
import { addDays, formatDailyRentalError } from "./booking-presentation";
import { businessDate } from "./receipt-analysis-query";
import {
  checkOut,
  extendStay,
  applyDiscount,
  setFixedCheckout,
  voidErroneousCheckin,
} from "./actions";
import { ConfirmDialog } from "@/features/mobile/confirm-dialog";
import { type AdvancedTask, type RunPanelAction, stayNights } from "./booking-panel-model";
import { inputClass, labelClass } from "./booking-panel-fields";
import type { useCheckoutChange } from "./use-checkout-change";

export function BookingInHouseActions({
  booking,
  locale,
  saving,
  finalDue,
  canCorrectCheckin,
  hasPayments,
  suppAmount,
  setSuppAmount,
  suppPaymentDate,
  setSuppPaymentDate,
  handleSuppPayment,
  runPanelAction,
  setActionError,
  activeAdvancedTask,
  setActiveAdvancedTask,
  checkoutChange,
}: {
  booking: DailyBookingRow;
  locale: Locale;
  saving: boolean;
  finalDue: number;
  canCorrectCheckin: boolean;
  hasPayments: boolean;
  suppAmount: string;
  setSuppAmount: (amount: string) => void;
  suppPaymentDate: string;
  setSuppPaymentDate: (date: string) => void;
  handleSuppPayment: () => Promise<void>;
  runPanelAction: RunPanelAction;
  setActionError: (message: string) => void;
  activeAdvancedTask: AdvancedTask;
  setActiveAdvancedTask: (task: AdvancedTask) => void;
  checkoutChange: ReturnType<typeof useCheckoutChange>;
}) {
  const t = dictionaries[locale].dailyRentals;
  const toN = (s: string) => parseInt(s, 10) || 0;
  const formatError = (message?: string | null) => formatDailyRentalError(message, locale);
  const [actualCheckOut, setActualCheckOut] = useState(() => businessDate());
  const [discountAmount, setDiscountAmount] = useState("");
  const [discountReason, setDiscountReason] = useState("");
  const [extendDays, setExtendDays] = useState("1");
  const [fixedCheckOutDate, setFixedCheckOutDate] = useState("");
  const [showAdvancedActions, setShowAdvancedActions] = useState(false);
  const [correctionReason, setCorrectionReason] = useState("");
  const [confirmCorrection, setConfirmCorrection] = useState(false);
  const {
    changedCheckOutDate,
    setChangedCheckOutDate,
    handleChangeCheckoutDate,
    changedCheckoutNights,
    changedCheckoutFinal,
  } = checkoutChange;
  const handleCheckOut = async () => {
    const disc = toN(discountAmount);
    await runPanelAction(
      () =>
        checkOut(booking.id, {
          actualCheckOut: booking?.checkout_mode === "open" ? actualCheckOut : undefined,
          discountAmount: disc || undefined,
          discountReason: discountReason || undefined,
        }),
      { closeOnSuccess: true },
    );
  };

  const handleDiscount = async () => {
    const amt = toN(discountAmount);
    if (amt <= 0) return;
    await runPanelAction(
      () =>
        applyDiscount({
          bookingId: booking.id,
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
    const extraAmount = Math.round(Number(booking.nightly_price_xof) * days);
    const nextCheckOut = booking.check_out ? addDays(booking.check_out, days) : "";
    await runPanelAction(
      () => extendStay(booking.id, nextCheckOut, days, extraAmount, crypto.randomUUID()),
      { closeOnSuccess: true },
    );
  };

  const fixedCheckOutNights = stayNights(booking.check_in, fixedCheckOutDate);
  const handleSetFixedCheckout = async () => {
    if (!fixedCheckOutDate) {
      setActionError(formatError("checkOutRequired"));
      return;
    }
    await runPanelAction(() => setFixedCheckout(booking.id, fixedCheckOutDate), {
      closeOnSuccess: true,
    });
  };
  return (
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
            <span className="text-muted-foreground">{t.booking.calculatedTotal}</span>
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
                      {locale === "zh" ? "记录手动优惠原因" : "Ajuster le montant"}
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
                        {locale === "zh" ? "修改退房日期" : "Modifier la date de départ"}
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
                      <span className="block text-sm font-semibold">{t.setFixedCheckout}</span>
                      <span className="block text-xs text-muted-foreground">
                        {locale === "zh" ? "把不固定离店改为固定日期" : "Fixer une date de depart"}
                      </span>
                    </span>
                  </button>
                )}
                {canCorrectCheckin && !hasPayments && Number(booking.prepaid_amount_xof) === 0 && (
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
                        {locale === "zh" ? "管理员纠错" : "Correction administrateur"}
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
                        (locale === "zh" ? "修改退房日期" : "Modifier la date de départ")}
                      {activeAdvancedTask === "fixedCheckout" && t.setFixedCheckout}
                      {activeAdvancedTask === "correction" &&
                        (locale === "zh"
                          ? "管理员纠错：撤销误入住"
                          : "Correction admin : annuler une arrivée erronée")}
                    </p>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      {locale === "zh" ? "只处理当前选中的业务动作" : "Action ciblee uniquement"}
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
                      disabled={saving || (parseInt(discountAmount, 10) || 0) <= 0}
                      className="w-full"
                    >
                      <Percent className="h-3 w-3 mr-1" />
                      {t.applyDiscount}
                    </Button>
                  </div>
                )}

                {activeAdvancedTask === "extend" && booking.checkout_mode === "fixed" && (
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
                        Number(booking.nightly_price_xof) * (parseInt(extendDays, 10) || 1),
                      )}
                    </span>
                    <Button variant="secondary" size="sm" onClick={handleExtend} disabled={saving}>
                      {t.booking.extendStay}
                    </Button>
                  </div>
                )}

                {activeAdvancedTask === "changeCheckout" && booking.checkout_mode === "fixed" && (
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

                {activeAdvancedTask === "fixedCheckout" && booking.checkout_mode === "open" && (
                  <div className="space-y-2">
                    <p className="text-xs text-muted-foreground">{t.setFixedCheckoutDesc}</p>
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
                            formatXof(fixedCheckOutNights * Number(booking.nightly_price_xof)),
                          )}
                      </p>
                    )}
                  </div>
                )}

                {activeAdvancedTask === "correction" &&
                  canCorrectCheckin &&
                  !hasPayments &&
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
                        onChange={(event) => setCorrectionReason(event.target.value)}
                        disabled={saving}
                        placeholder={
                          locale === "zh" ? "填写纠错原因（至少5个字）" : "Motif de correction"
                        }
                      />
                      <Button
                        variant="outline"
                        className="w-full border-accentRed-200 text-accentRed-600 hover:bg-accentRed-50 hover:text-accentRed-700"
                        disabled={saving || correctionReason.trim().length < 5}
                        onClick={() => setConfirmCorrection(true)}
                      >
                        <UserX className="h-4 w-4" />
                        {locale === "zh" ? "撤销误入住" : "Annuler l’arrivée erronée"}
                      </Button>
                      <ConfirmDialog
                        open={confirmCorrection}
                        locale={locale}
                        title={locale === "zh" ? "确认撤销误入住" : "Confirmer la correction"}
                        description={correctionReason}
                        loading={saving}
                        confirmLabel={locale === "zh" ? "确认撤销误入住" : "Confirmer"}
                        onClose={() => setConfirmCorrection(false)}
                        onConfirm={() =>
                          void runPanelAction(
                            () => voidErroneousCheckin(booking.id, correctionReason),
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
  );
}
