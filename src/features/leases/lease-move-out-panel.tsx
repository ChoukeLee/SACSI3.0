import { useState } from "react";
import { dictionaries } from "@/lib/i18n";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import type { processMoveOut } from "./actions";
import { type LeaseFormProps, PanelShell, inputClass, labelClass } from "./lease-operation-shell";

export type LeaseSettlement = Omit<
  Parameters<typeof processMoveOut>[0],
  "contractId" | "requestId" | "expectedUpdatedAt"
>;
export function LeaseMoveOutPanel({
  locale,
  saving,
  error,
  closeOperation,
  submit,
}: LeaseFormProps<LeaseSettlement>) {
  const t = dictionaries[locale].leases;
  const [moEndDate, setMoEndDate] = useState(new Date().toISOString().slice(0, 10));
  const [moUnpaid, setMoUnpaid] = useState(0);
  const [moUtility, setMoUtility] = useState(false);
  const [moDeduction, setMoDeduction] = useState(0);
  const [moRefund, setMoRefund] = useState(0);
  const [moCollectedConfirmed, setMoCollectedConfirmed] = useState(false);
  const [moMethod, setMoMethod] = useState<
    "cash" | "check" | "bank_transfer" | "offset" | "other" | ""
  >("");
  const handleMoveOut = () =>
    submit({
      actualEndDate: moEndDate,
      unpaidRentXof: moUnpaid,
      utilityCleared: moUtility,
      depositDeductionXof: moDeduction,
      depositRefundXof: moRefund,
      rentCollectedConfirmed: moCollectedConfirmed,
      paymentMethod: moMethod || undefined,
    });
  return (
    <PanelShell onClose={closeOperation} title={t.settlement.moveOut}>
      <fieldset disabled={saving} className="space-y-4">
        <div>
          <label className={labelClass}>{t.form.actualEndDate}</label>
          <DateInput value={moEndDate} onChangeValue={setMoEndDate} className={inputClass} />
        </div>
        <div>
          <label className={labelClass}>
            {locale === "zh" ? "本次已实际补收租金（XOF）" : "Loyer effectivement reçu (XOF)"}
          </label>
          <input
            type="number"
            value={moUnpaid}
            onChange={(e) => setMoUnpaid(Number(e.target.value))}
            className={inputClass}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={moUtility}
            onChange={(e) => setMoUtility(e.target.checked)}
          />
          {locale === "zh" ? "水电已结清" : "Charges reglees"}
        </label>
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="text-xs text-muted-foreground">
              {locale === "zh" ? "押金扣除（非租金抵扣，XOF）" : "Retenue hors loyer (XOF)"}
            </label>
            <input
              type="number"
              value={moDeduction}
              onChange={(e) => setMoDeduction(Number(e.target.value))}
              className={inputClass}
            />
          </div>
          <div>
            <label className="text-xs text-muted-foreground">
              {locale === "zh" ? "本次实际退还押金（XOF）" : "Dépôt effectivement remboursé (XOF)"}
            </label>
            <input
              type="number"
              value={moRefund}
              onChange={(e) => setMoRefund(Number(e.target.value))}
              className={inputClass}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">
          {locale === "zh"
            ? "补收款只冲抵已有到期欠租；欠款不会自动记为已收。退还与扣除须等于核实后的剩余实收押金。"
            : "Seuls les encaissements réels règlent les impayés existants. Le dépôt doit être vérifié."}
        </p>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={moCollectedConfirmed}
            onChange={(e) => setMoCollectedConfirmed(e.target.checked)}
          />
          {locale === "zh"
            ? "我确认上述补收和退还均已实际发生"
            : "Je confirme les encaissements et remboursements réels"}
        </label>
        <div>
          <label className={labelClass}>
            {locale === "zh"
              ? "实际收退款方式（不同方式请分开登记后再结算）"
              : "Mode de paiement réel"}
          </label>
          <select
            className={inputClass}
            value={moMethod}
            onChange={(e) => setMoMethod(e.target.value as typeof moMethod)}
          >
            <option value="">{locale === "zh" ? "请选择" : "Choisir"}</option>
            <option value="cash">{locale === "zh" ? "现金" : "Espèces"}</option>
            <option value="check">{locale === "zh" ? "支票" : "Chèque"}</option>
            <option value="bank_transfer">{locale === "zh" ? "银行转账" : "Virement"}</option>
            <option value="offset">{locale === "zh" ? "抵扣/转款" : "Compensation"}</option>
            <option value="other">{locale === "zh" ? "其他" : "Autre"}</option>
          </select>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button className="w-full" onClick={handleMoveOut} disabled={saving}>
          {saving ? "..." : locale === "zh" ? "确认退租" : "Confirmer"}
        </Button>
      </fieldset>
    </PanelShell>
  );
}
