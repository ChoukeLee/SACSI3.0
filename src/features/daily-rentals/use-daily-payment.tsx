"use client";

import { useContext, useEffect, useState } from "react";
import type { Locale } from "@/lib/i18n";
import { recordSupplementaryPayment, verifyDailyPayment } from "./actions";
import { paymentKey, readPending, submitDailyPayment } from "./daily-payment-request";
import { businessDate } from "./receipt-analysis-query";
import { Button } from "@/components/ui/button";

import { DailyViewer } from "./daily-viewer";

export function useDailyPayment(bookingId?: string) {
  const viewerId = useContext(DailyViewer);
  const scope = { viewerId: viewerId ?? "", bookingId: bookingId ?? "" };
  const key = paymentKey(scope);
  const [state, setState] = useState<{ key: string; pending: ReturnType<typeof readPending> }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    if (!viewerId || !bookingId) return;
    const update = () => {
      try {
        setState({ key, pending: readPending(window.localStorage, key) });
      } catch {
        // The submit path also checks storage and refuses an unsaved request.
        setState(undefined);
      }
    };
    update();
    window.addEventListener("storage", update);
    return () => window.removeEventListener("storage", update);
  }, [key, viewerId, bookingId, revision]);
  const pending = state?.key === key ? state.pending : null;
  async function submit(input: { amount: number; paymentDate?: string } | null) {
    const response = await submitDailyPayment(
      scope,
      input
        ? {
            amount: input.amount,
            paymentDate: input.paymentDate || pending?.paymentDate || businessDate(),
          }
        : null,
      recordSupplementaryPayment,
      verifyDailyPayment,
    );
    setRevision((value) => value + 1);
    return response;
  }
  return { pending, recordSupplementaryPayment: submit };
}

export function PendingDailyPayment({
  pending,
  disabled,
  locale,
  onCheck,
}: {
  pending: ReturnType<typeof readPending>;
  disabled: boolean;
  locale: Locale;
  onCheck: () => void;
}) {
  if (!pending) return null;
  return (
    <div className="space-y-2 rounded-lg bg-muted p-3 text-sm" role="status">
      <p>
        {locale === "zh"
          ? `${pending.paymentDate} 有一笔收款结果待核，核实前请勿换设备重复登记。`
          : `Encaissement du ${pending.paymentDate} à vérifier. Ne le ressaisissez pas ailleurs.`}
      </p>
      <p className="break-all font-mono text-xs">{pending.requestId}</p>
      <Button type="button" variant="outline" disabled={disabled} onClick={onCheck}>
        {locale === "zh" ? "按原号核实收款" : "Vérifier le paiement initial"}
      </Button>
    </div>
  );
}
