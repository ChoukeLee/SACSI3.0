import { useState, useMemo } from "react";
import { dictionaries } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import type { UnitRow, CustomerRow } from "@/types/database";
import { buildSaleContractNumber } from "@/lib/contract-number";
import { type SaleCreateInput, type SaleFormProps, sellableUnitsInScope } from "./sale-form-model";
import { inputClass } from "./sale-form-fields";

export function SaleCreateForm({
  units,
  customers,
  buildings,
  scopeBuildingIds,
  activeBuildingId,
  locale,
  error,
  saving,
  onSubmit,
}: Omit<SaleFormProps, "onCancel"> & {
  units: UnitRow[];
  customers: CustomerRow[];
  buildings: { id: string; code: string }[];
  scopeBuildingIds: ReadonlySet<string>;
  activeBuildingId: string;
  onSubmit: (draft: SaleCreateInput) => Promise<void>;
}) {
  const t = dictionaries[locale].sales;
  const [fUnitId, setFUnitId] = useState("");
  const [fCustomerId, setFCustomerId] = useState("");
  const [fSignedDate, setFSignedDate] = useState(new Date().toISOString().slice(0, 10));
  const [fTotalAmount, setFTotalAmount] = useState(0);
  const [fPlanType, setFPlanType] = useState("lump_sum");
  const [fNumInstallments, setFNumInstallments] = useState(3);
  const [fAgency, setFAgency] = useState("");
  const [fAgent, setFAgent] = useState("");
  const [fCommission, setFCommission] = useState(0);
  const [fCommissionPaid, setFCommissionPaid] = useState(false);
  const sellableUnits = useMemo(
    () => sellableUnitsInScope(units, scopeBuildingIds, activeBuildingId),
    [units, scopeBuildingIds, activeBuildingId],
  );
  const selectedNewUnit = sellableUnits.find((unit) => unit.id === fUnitId);
  const generatedSaleContractNo = useMemo(() => {
    if (!selectedNewUnit || !fSignedDate) return "";
    const building = buildings.find((item) => item.id === selectedNewUnit.building_id);
    return buildSaleContractNumber(building?.code ?? "SACSI", selectedNewUnit.unit_no, fSignedDate);
  }, [buildings, fSignedDate, selectedNewUnit]);
  const labelClass = "block text-xs font-semibold text-muted-foreground mb-1";
  const handleCreate = () =>
    onSubmit({
      unitId: selectedNewUnit?.id ?? "",
      customerId: fCustomerId,
      contractNo: generatedSaleContractNo,
      signedDate: fSignedDate,
      totalAmountXof: fTotalAmount,
      paymentPlanType: fPlanType,
      numInstallments: fPlanType === "fixed_installment" ? fNumInstallments : undefined,
      agencyCompany: fAgency || undefined,
      agentName: fAgent || undefined,
      agencyCommissionXof: fCommission,
      agencyCommissionPaid: fCommissionPaid,
    });
  return (
    <div className="space-y-4">
      <div>
        <label className={labelClass}>
          {locale === "zh" ? "合同编号（自动生成）" : "N° de contrat (automatique)"}
        </label>
        <input
          type="text"
          value={generatedSaleContractNo}
          readOnly
          placeholder={locale === "zh" ? "选择房源后生成" : "Choisissez le logement"}
          className={cn(inputClass, "bg-muted/50 text-muted-foreground")}
        />
      </div>
      <div>
        <label className={labelClass}>{t.form.unit} *</label>
        <select value={fUnitId} onChange={(e) => setFUnitId(e.target.value)} className={inputClass}>
          <option value="">{t.form.noUnit}</option>
          {sellableUnits.map((u) => (
            <option key={u.id} value={u.id}>
              {u.unit_no} ({u.floor_label})
            </option>
          ))}
        </select>
      </div>
      <div>
        <label className={labelClass}>{t.form.customer} *</label>
        <select
          value={fCustomerId}
          onChange={(e) => setFCustomerId(e.target.value)}
          className={inputClass}
        >
          <option value="">{t.form.noCustomer}</option>
          {customers
            .filter((cc) => !cc.is_blacklisted)
            .map((cc) => (
              <option key={cc.id} value={cc.id}>
                {cc.name}
              </option>
            ))}
        </select>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>{t.form.signedDate}</label>
          <DateInput value={fSignedDate} onChangeValue={setFSignedDate} className={inputClass} />
        </div>
        <div>
          <label className={labelClass}>{t.form.totalAmount} *</label>
          <input
            type="number"
            value={fTotalAmount}
            onChange={(e) => setFTotalAmount(Number(e.target.value))}
            className={inputClass}
          />
        </div>
      </div>
      <div>
        <label className={labelClass}>{locale === "zh" ? "付款计划" : "Plan"}</label>
        <select
          value={fPlanType}
          onChange={(e) => setFPlanType(e.target.value)}
          className={inputClass}
        >
          <option value="lump_sum">{t.paymentPlan.lump_sum}</option>
          <option value="fixed_installment">{t.paymentPlan.fixed_installment}</option>
          <option value="flexible_installment">{t.paymentPlan.flexible_installment}</option>
        </select>
      </div>
      {fPlanType === "fixed_installment" && (
        <div>
          <label className={labelClass}>{locale === "zh" ? "分期数" : "Nb echeances"}</label>
          <input
            type="number"
            min={2}
            max={24}
            value={fNumInstallments}
            onChange={(e) => setFNumInstallments(Number(e.target.value))}
            className={inputClass}
          />
        </div>
      )}
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>{locale === "zh" ? "中介公司" : "Agence"}</label>
          <input
            type="text"
            value={fAgency}
            onChange={(e) => setFAgency(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass}>{locale === "zh" ? "中介" : "Agent"}</label>
          <input
            type="text"
            value={fAgent}
            onChange={(e) => setFAgent(e.target.value)}
            className={inputClass}
          />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>{locale === "zh" ? "佣金" : "Commission"}</label>
          <input
            type="number"
            value={fCommission}
            onChange={(e) => setFCommission(Number(e.target.value))}
            className={inputClass}
          />
        </div>
        <label className="flex items-center gap-2 text-sm pt-6">
          <input
            type="checkbox"
            checked={fCommissionPaid}
            onChange={(e) => setFCommissionPaid(e.target.checked)}
          />
          {locale === "zh" ? "佣金已付" : "Com. payee"}
        </label>
      </div>
      {error && <p className="text-sm text-red-600">{error}</p>}
      <Button className="w-full" onClick={handleCreate} disabled={saving}>
        {saving ? "..." : t.form.newContract}
      </Button>
    </div>
  );
}
