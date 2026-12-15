import { useState } from "react";
import { cn } from "@/lib/utils";
import { nativeLease } from "@/lib/native-money";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import type { LeaseContractRow, UnitRow, CustomerRow } from "@/types/database";
import type { CurrencyCode } from "@/types/domain";
import type { recordLeaseFinancialEntry } from "./actions";
import {
  buildLeaseFinancialReferencePrefix,
  getLeaseFinancialConfig,
  LEASE_FINANCIAL_BUSINESS_CONFIG,
  LEASE_FINANCIAL_BUSINESS_TYPES,
  type LeaseFinancialBusinessType,
} from "./lease-financial-entry-types";
import { type LeaseBuilding } from "./project-scope";
import { type LeaseFormProps, PanelShell, inputClass, labelClass } from "./lease-operation-shell";

export type LeaseJournalEntry = Omit<
  Parameters<typeof recordLeaseFinancialEntry>[0],
  "contractId" | "requestId"
>;
type Props = LeaseFormProps<LeaseJournalEntry> & {
  selected: LeaseContractRow;
  selectedUnit?: UnitRow | null;
  selectedCustomer?: CustomerRow | null;
  buildingMap: ReadonlyMap<string, LeaseBuilding>;
  formatXof: (amount: number) => string;
};
export function LeaseFinanceEntryPanel({
  selected,
  selectedUnit,
  selectedCustomer,
  buildingMap,
  formatXof,
  locale,
  saving,
  error,
  setError,
  closeOperation,
  submit,
}: Props) {
  const [financeType, setFinanceType] = useState<LeaseFinancialBusinessType>("deposit_income");
  const [financeDate, setFinanceDate] = useState(new Date().toISOString().slice(0, 10));
  const [financeAmountWan, setFinanceAmountWan] = useState(0);
  const [financeCurrency, setFinanceCurrency] = useState<CurrencyCode>("XOF");
  const [financeExchangeRate, setFinanceExchangeRate] = useState(1);
  const [financeExternalReceiptNo, setFinanceExternalReceiptNo] = useState("");
  const [financePaidThrough, setFinancePaidThrough] = useState("");
  const [financeMethod, setFinanceMethod] = useState<
    "cash" | "check" | "bank_transfer" | "offset" | "other"
  >("other");
  const [financeNotes, setFinanceNotes] = useState("");
  const handleFinanceEntry = async () => {
    if (financeAmountWan <= 0) {
      setError(locale === "zh" ? "请输入大于0的金额" : "Saisissez un montant supérieur à 0");
      return;
    }
    if (getLeaseFinancialConfig(financeType).requiresPaidThrough && !financePaidThrough) {
      setError(locale === "zh" ? "租金收入必须填写已缴至日期" : "La date payée au est obligatoire");
      return;
    }
    await submit({
      businessType: financeType,
      paymentDate: financeDate,
      amount: financeCurrency === "XOF" ? Math.round(financeAmountWan * 10000) : financeAmountWan,
      currency: financeCurrency,
      exchangeRateToXof:
        selected && nativeLease(selected) && financeType === "rent_income"
          ? null
          : financeCurrency === "XOF"
            ? 1
            : financeExchangeRate,
      paidThroughDate: financePaidThrough || undefined,
      paymentMethod: financeMethod,
      externalReceiptNo: financeExternalReceiptNo || undefined,
      notes: financeNotes || undefined,
    });
  };
  return (
    <PanelShell
      onClose={closeOperation}
      title={locale === "zh" ? "新增长租财务记录" : "Nouvelle écriture financière"}
      badge={<Badge variant="secondary">{selectedUnit?.unit_no ?? "-"}</Badge>}
    >
      <fieldset disabled={saving} className="space-y-4">
        <div className="rounded-xl border bg-muted/35 p-3 text-sm">
          <p className="font-semibold">{selected.contract_no}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {selectedUnit?.unit_no ?? "-"} · {selectedCustomer?.name ?? "-"}
          </p>
        </div>
        <div>
          <label className={labelClass}>
            {locale === "zh" ? "业务类型" : "Type d'opération"} *
          </label>
          <select
            value={financeType}
            onChange={(event) => {
              const type = event.target.value as LeaseFinancialBusinessType;
              setFinanceType(type);
              setFinanceCurrency(
                type === "rent_income" ? (selected.rent_currency ?? "XOF") : "XOF",
              );
            }}
            className={inputClass}
          >
            {LEASE_FINANCIAL_BUSINESS_TYPES.filter(
              (type) => type !== "rent_income" && type !== "property_fee_income",
            ).map((type) => {
              const config = LEASE_FINANCIAL_BUSINESS_CONFIG[type];
              return (
                <option key={type} value={type}>
                  {locale === "zh" ? config.labelZh : config.labelFr}
                </option>
              );
            })}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelClass}>{locale === "zh" ? "业务日期" : "Date"} *</label>
            <DateInput value={financeDate} onChangeValue={setFinanceDate} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>
              {financeCurrency === "XOF"
                ? locale === "zh"
                  ? "金额（万 FCFA）"
                  : "Montant (10k FCFA)"
                : `${locale === "zh" ? "原币金额" : "Montant d'origine"} (${financeCurrency})`}{" "}
              *
            </label>
            <input
              type="number"
              min={0}
              step="0.01"
              value={financeAmountWan || ""}
              onChange={(event) => setFinanceAmountWan(Number(event.target.value))}
              className={inputClass}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelClass}>
              {locale === "zh" ? "原始币种" : "Devise d'origine"} *
            </label>
            <select
              value={financeCurrency}
              disabled={nativeLease(selected) && financeType === "rent_income"}
              onChange={(event) => {
                const currency = event.target.value as CurrencyCode;
                setFinanceCurrency(currency);
                setFinanceExchangeRate(currency === "XOF" ? 1 : 0);
              }}
              className={inputClass}
            >
              <option value="XOF">XOF / FCFA</option>
              <option value="CNY">CNY / RMB</option>
              <option value="USD">USD</option>
            </select>
          </div>
          <div>
            <label className={labelClass}>
              {selected && nativeLease(selected) && financeType === "rent_income"
                ? locale === "zh"
                  ? "原币结算，不折算XOF"
                  : "Devise contractuelle, sans conversion XOF"
                : locale === "zh"
                  ? `历史汇率（1 ${financeCurrency} = XOF）`
                  : `Taux historique (1 ${financeCurrency} = XOF)`}{" "}
              *
            </label>
            <input
              type="number"
              min={financeCurrency === "XOF" ? 1 : 0.000001}
              step="0.000001"
              value={
                nativeLease(selected) && financeType === "rent_income"
                  ? ""
                  : financeCurrency === "XOF"
                    ? 1
                    : financeExchangeRate || ""
              }
              disabled={
                financeCurrency === "XOF" ||
                (nativeLease(selected) && financeType === "rent_income")
              }
              onChange={(event) => setFinanceExchangeRate(Number(event.target.value))}
              className={cn(inputClass, financeCurrency === "XOF" && "bg-muted/50")}
            />
          </div>
        </div>
        {!nativeLease(selected) &&
          financeCurrency !== "XOF" &&
          financeAmountWan > 0 &&
          financeExchangeRate > 0 && (
            <p className="rounded-lg bg-muted/50 px-3 py-2 text-xs text-muted-foreground">
              {locale === "zh" ? "折合入账" : "Équivalent comptable"}：
              {formatXof(financeAmountWan * financeExchangeRate)}
            </p>
          )}
        {getLeaseFinancialConfig(financeType).requiresPaidThrough && (
          <div>
            <label className={labelClass}>
              {locale === "zh" ? "租金已缴至" : "Loyer payé au"} *
            </label>
            <DateInput
              value={financePaidThrough}
              onChangeValue={setFinancePaidThrough}
              className={inputClass}
            />
          </div>
        )}
        <div>
          <label className={labelClass}>{locale === "zh" ? "收付方式" : "Mode de paiement"}</label>
          <select
            value={financeMethod}
            onChange={(event) => setFinanceMethod(event.target.value as typeof financeMethod)}
            className={inputClass}
          >
            <option value="other">{locale === "zh" ? "其他/待补" : "Autre / à compléter"}</option>
            <option value="check">{locale === "zh" ? "支票" : "Chèque"}</option>
            <option value="cash">{locale === "zh" ? "现金" : "Espèces"}</option>
            <option value="bank_transfer">{locale === "zh" ? "银行转账" : "Virement"}</option>
            <option value="offset">{locale === "zh" ? "抵扣/转款" : "Compensation"}</option>
          </select>
        </div>
        <div>
          <label className={labelClass}>
            {locale === "zh" ? "自动业务编号" : "Référence automatique"}
          </label>
          <input
            type="text"
            readOnly
            value={`${buildLeaseFinancialReferencePrefix(
              selectedUnit ? (buildingMap.get(selectedUnit.building_id)?.code ?? "SACSI") : "SACSI",
              selectedUnit?.unit_no ?? "UNIT",
              selected.contract_no,
              financeType,
              financeDate,
            )}${locale === "zh" ? "-自动顺序" : "-auto"}`}
            className={cn(inputClass, "bg-muted/50 text-xs text-muted-foreground")}
          />
        </div>
        <div>
          <label className={labelClass}>
            {locale === "zh"
              ? "原始收据/银行凭证号（可选）"
              : "N° reçu / banque d'origine (facultatif)"}
          </label>
          <input
            type="text"
            value={financeExternalReceiptNo}
            onChange={(event) => setFinanceExternalReceiptNo(event.target.value)}
            placeholder={
              locale === "zh"
                ? "仅作为凭证保存，不参与系统编号"
                : "Conservé comme justificatif uniquement"
            }
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass}>{locale === "zh" ? "备注" : "Note"}</label>
          <textarea
            rows={3}
            value={financeNotes}
            onChange={(event) => setFinanceNotes(event.target.value)}
            placeholder={
              locale === "zh"
                ? "可填写对应月份、原始凭证或特殊说明"
                : "Période, justificatif ou remarque"
            }
            className={inputClass}
          />
        </div>
        <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3 text-xs leading-relaxed text-blue-800">
          {locale === "zh"
            ? "此入口仅处理押金及其他收支。租金和物业费请使用独立实际收款工作台，逐笔选择账单核销；不会按旧的先到期顺序自动分配。押金仍核对实收状态，支出不计入收入。"
            : "Cette saisie concerne les dépôts et autres recettes ou dépenses. Pour les loyers et charges, utilisez l’atelier d’encaissement et choisissez les créances à rapprocher, sans affectation automatique par ancienneté. Les dépenses ne sont pas des revenus."}
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button className="w-full" onClick={handleFinanceEntry} disabled={saving}>
          {saving ? "..." : locale === "zh" ? "确认保存财务记录" : "Enregistrer"}
        </Button>
      </fieldset>
    </PanelShell>
  );
}
