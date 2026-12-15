import { formatPropertyXof } from "@/lib/property-money";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import type { SalePaymentScheduleRow, ReceivableRow } from "@/types/database";
import { type SalePaymentInput, type SaleFormProps, suggestSalePayment } from "./sale-form-model";
import { inputClass } from "./sale-form-fields";

export function SalePaymentForm({
  locale,
  saving,
  error,
  onCancel,
  initialScheduleId,
  contractSchedules,
  receivables,
  onSubmit,
}: SaleFormProps & {
  contractSchedules: SalePaymentScheduleRow[];
  receivables: ReceivableRow[];
  initialScheduleId: string;
  onSubmit: (draft: SalePaymentInput) => Promise<void>;
}) {
  const formatXof = (amount: number) => formatPropertyXof(amount, locale);
  const [payScheduleId, setPayScheduleId] = useState(initialScheduleId);
  const [payAmount, setPayAmount] = useState(0);
  const [payDate, setPayDate] = useState(new Date().toISOString().slice(0, 10));
  const [payReceiptNo, setPayReceiptNo] = useState("");
  const handlePay = () =>
    onSubmit({
      scheduleId: payScheduleId,
      amount: payAmount,
      paymentDate: payDate,
      receiptNo: payReceiptNo || undefined,
    });
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="sale-action-schedule" className="text-xs text-muted-foreground">
            {locale === "zh" ? "选择分期" : "Echeance"}
          </label>
          <select
            id="sale-action-schedule"
            disabled={saving}
            value={payScheduleId}
            onChange={(e) => {
              setPayScheduleId(e.target.value);
              const schedule = contractSchedules.find((row) => row.id === e.target.value);
              setPayAmount(schedule ? suggestSalePayment(schedule, receivables) : 0);
            }}
            className={inputClass}
          >
            <option value="">-</option>
            {contractSchedules
              .filter((s) => s.status !== "paid")
              .map((s) => (
                <option key={s.id} value={s.id}>
                  #{s.installment_no} {s.due_date} {formatXof(Number(s.amount_xof))}
                </option>
              ))}
          </select>
        </div>
        <div>
          <label htmlFor="sale-action-payment-date" className="text-xs text-muted-foreground">
            {locale === "zh" ? "收款日期" : "Date"}
          </label>
          <DateInput
            id="sale-action-payment-date"
            disabled={saving}
            value={payDate}
            onChangeValue={setPayDate}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="sale-action-amount" className="text-xs text-muted-foreground">
            {locale === "zh" ? "金额" : "Montant"}
          </label>
          <input
            id="sale-action-amount"
            disabled={saving}
            type="number"
            value={payAmount}
            onChange={(e) => setPayAmount(Number(e.target.value))}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="sale-action-receipt" className="text-xs text-muted-foreground">
            {locale === "zh" ? "收据号" : "Recu"}
          </label>
          <input
            id="sale-action-receipt"
            disabled={saving}
            type="text"
            value={payReceiptNo}
            onChange={(e) => setPayReceiptNo(e.target.value)}
            className={inputClass}
          />
        </div>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        {!contractSchedules.some((schedule) => schedule.status !== "paid") ? (
          <p className="text-xs text-muted-foreground">
            {locale === "zh"
              ? "暂无可选分期，请先核对付款计划。"
              : "Aucune échéance disponible. Vérifiez le plan de paiement."}
          </p>
        ) : null}
        <Button size="sm" onClick={handlePay} disabled={saving || !payScheduleId || payAmount <= 0}>
          {saving ? "..." : locale === "zh" ? "确认收款" : "Encaisser"}
        </Button>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          {locale === "zh" ? "取消" : "Annuler"}
        </Button>
      </div>
    </div>
  );
}
export function SaleInstallmentForm({
  locale,
  saving,
  error,
  onCancel,
  onSubmit,
}: SaleFormProps & { onSubmit: (dueDate: string, amount: number) => Promise<void> }) {
  const [flexDueDate, setFlexDueDate] = useState("");
  const [flexAmount, setFlexAmount] = useState(0);
  const handleAddFlex = () => onSubmit(flexDueDate, flexAmount);
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label htmlFor="sale-action-due-date" className="text-xs text-muted-foreground">
            {locale === "zh" ? "到期日" : "Echeance"}
          </label>
          <DateInput
            id="sale-action-due-date"
            disabled={saving}
            value={flexDueDate}
            onChangeValue={setFlexDueDate}
            className={inputClass}
          />
        </div>
        <div>
          <label htmlFor="sale-action-amount" className="text-xs text-muted-foreground">
            {locale === "zh" ? "金额" : "Montant"}
          </label>
          <input
            id="sale-action-amount"
            disabled={saving}
            type="number"
            value={flexAmount}
            onChange={(e) => setFlexAmount(Number(e.target.value))}
            className={inputClass}
          />
        </div>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={handleAddFlex}
          disabled={saving || !flexDueDate || flexAmount <= 0}
        >
          {saving ? "..." : locale === "zh" ? "新增" : "Ajouter"}
        </Button>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onCancel}>
          {locale === "zh" ? "取消" : "Annuler"}
        </Button>
      </div>
    </div>
  );
}
export function SaleTerminationForm({
  locale,
  saving,
  error,
  onCancel,
  onSubmit,
}: SaleFormProps & { onSubmit: (reason: string) => Promise<void> }) {
  const [termReason, setTermReason] = useState("");
  const handleTerminateSale = () => onSubmit(termReason);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        {locale === "zh"
          ? "终止后保留历史合同与财务记录，不代表已退款或欠款已清。请核对后确认。"
          : "Les contrats et écritures restent conservés. La résiliation ne confirme ni un remboursement ni le règlement des dettes."}
      </p>
      <label className="block space-y-2 text-sm">
        <span>{locale === "zh" ? "终止原因" : "Motif"}</span>
        <textarea
          disabled={saving}
          className={inputClass}
          value={termReason}
          onChange={(event) => setTermReason(event.target.value)}
          rows={3}
        />
      </label>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex gap-2">
        <Button variant="destructive" disabled={saving} onClick={handleTerminateSale}>
          {saving ? "…" : locale === "zh" ? "确认终止" : "Confirmer la résiliation"}
        </Button>
        <Button variant="outline" disabled={saving} onClick={onCancel}>
          {locale === "zh" ? "取消" : "Annuler"}
        </Button>
      </div>
    </div>
  );
}
