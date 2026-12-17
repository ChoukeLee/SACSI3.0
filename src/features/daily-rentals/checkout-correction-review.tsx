import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Locale } from "@/lib/i18n";
import { formatXof } from "@/lib/utils";
import { formatDailyRentalError } from "./booking-presentation";
import {
  confirmCheckoutCorrection,
  type prepareCheckoutCorrection,
} from "./checkout-correction-actions";

export type CheckoutReview = Extract<
  Awaited<ReturnType<typeof prepareCheckoutCorrection>>,
  { ok: true }
>["review"];

export function CheckoutCorrectionReview({
  review,
  locale,
  onEdit,
  onChanged,
}: {
  review: CheckoutReview;
  locale: Locale;
  onEdit: () => void;
  onChanged: () => void;
}) {
  const text = (zh: string, fr: string) => (locale === "zh" ? zh : fr);
  const [facts, setFacts] = useState(false);
  const [settlement, setSettlement] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");
  const inFlight = useRef(false);
  const uncertain = error === "checkoutResultUnknown";

  const confirm = async () => {
    if (inFlight.current || !facts || !settlement || done) return;
    inFlight.current = true;
    setPending(true);
    try {
      const result = await confirmCheckoutCorrection({
        confirmationId: review.confirmationId,
        requestId: review.requestId,
        bookingId: review.bookingId,
        factsChecked: facts,
        settlementChecked: settlement,
      });
      if (!result.ok) {
        setError(result.error);
        return;
      }
      setDone(
        result.previous
          ? text(
              "原核对单已执行，本次未重复更正。请查看最新订单。",
              "Demande déjà exécutée. Aucun doublon. Vérifiez la réservation actuelle.",
            )
          : text(
              "已更正实际退房日期，应收已更新。",
              "Départ réel corrigé et montant dû mis à jour.",
            ),
      );
      onChanged();
    } catch {
      setError("checkoutResultUnknown");
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  if (done)
    return (
      <p role="status" className="text-sm font-medium text-foreground">
        {done}
      </p>
    );
  const items = [
    [text("房间 / 客人", "Logement / Client"), `${review.unit} · ${review.guest}`],
    [text("经办人 / 操作人", "Agent / Opérateur"), `${review.agent} · ${review.actor}`],
    [text("入住日", "Arrivée"), review.arrival],
    [text("实际退房", "Départ réel"), `${review.before} → ${review.after}`],
    [
      text("每晚 / 原优惠", "Nuit / Remise"),
      `${formatXof(review.price)} · ${formatXof(review.discount)}`,
    ],
    [
      text("应收", "Total dû"),
      `${formatXof(review.totalBefore)} → ${formatXof(review.totalAfter)}`,
    ],
    [
      text("已收 / 更正后欠款", "Payé / Solde corrigé"),
      `${formatXof(review.paid)} · ${formatXof(review.outstanding)}`,
    ],
    [text("原因", "Motif"), review.reason],
  ];
  return (
    <div className="space-y-3 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
      <p className="text-sm font-semibold">
        {text("核对退房日期更正", "Vérifier la correction du départ")}
      </p>
      <dl className="space-y-1.5 rounded-lg bg-white/70 p-2 text-foreground">
        {items.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-2">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words text-right tabular-nums">{value}</dd>
          </div>
        ))}
      </dl>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={facts}
          disabled={pending || uncertain}
          onChange={(event) => setFacts(event.target.checked)}
        />
        {text(
          "我已核对房间、客人、经办人、日期与金额。",
          "J’ai vérifié le logement, le client, l’agent, les dates et les montants.",
        )}
      </label>
      <label className="flex items-start gap-2">
        <input
          type="checkbox"
          checked={settlement}
          disabled={pending || uncertain}
          onChange={(event) => setSettlement(event.target.checked)}
        />
        {text(
          "我已核对原优惠和更正后欠款。保留原收款，本次无退款。",
          "J’ai vérifié la remise et le solde corrigé. Les paiements sont conservés, sans remboursement.",
        )}
      </label>
      {error && (
        <p role="alert" className="break-words text-accentRed-700">
          {formatDailyRentalError(error, locale)} · {review.requestId}
        </p>
      )}
      <div className="flex gap-2">
        <Button type="button" variant="outline" disabled={pending || uncertain} onClick={onEdit}>
          {text("返回修改", "Modifier")}
        </Button>
        <Button
          type="button"
          className="flex-1"
          onClick={confirm}
          disabled={pending || !facts || !settlement || (!!error && !uncertain)}
        >
          {pending
            ? text("核对中…", "Vérification…")
            : uncertain
              ? text("按原单重试", "Réessayer")
              : text("本人确认更正", "Confirmer la correction")}
        </Button>
      </div>
    </div>
  );
}
