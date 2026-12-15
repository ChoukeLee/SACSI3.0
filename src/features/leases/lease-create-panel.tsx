import { useState, useMemo } from "react";
import { dictionaries } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import type { CustomerRow } from "@/types/database";
import type { ContractStatus } from "@/types/domain";
import type { createLeaseContract } from "./actions";
import { buildLeaseContractNumber } from "./lease-financial-entry-types";
import { type LeaseBuilding } from "./project-scope";
import { type LeaseFormProps, PanelShell, inputClass, labelClass } from "./lease-operation-shell";
import { isManagedLeaseUnit, type LeaseUnitRow } from "./lease-list-model";

export type LeaseCreation = Omit<Parameters<typeof createLeaseContract>[0], "requestId">;
export interface LeaseCreationSeed {
  unitId: string;
  customerId: string;
}
type Props = LeaseFormProps<LeaseCreation> & {
  seed: LeaseCreationSeed;
  availableUnits: LeaseUnitRow[];
  customers: CustomerRow[];
  buildingMap: ReadonlyMap<string, LeaseBuilding>;
  canRecordFinance: boolean;
  workArea: "sacsi" | "cimac";
};
const paymentCycles = ["monthly", "quarterly", "semiannual", "annual"];
export function LeaseCreatePanel({
  seed,
  availableUnits,
  customers,
  buildingMap,
  canRecordFinance,
  workArea,
  locale,
  saving,
  error,
  setError,
  closeOperation,
  submit,
}: Props) {
  const t = dictionaries[locale].leases;
  const [fUnitId, setFUnitId] = useState(seed.unitId);
  const [fCustomerId, setFCustomerId] = useState(seed.customerId);
  const [fStartDate, setFStartDate] = useState("");
  const [fEndDate, setFEndDate] = useState("");
  const [fCycle, setFCycle] = useState("monthly");
  const [fPayDay, setFPayDay] = useState(5);
  const [fPayDayConfirmed, setFPayDayConfirmed] = useState(false);
  const [fRent, setFRent] = useState(0);
  const [fDeposit, setFDeposit] = useState(0);
  const [fDepositReceived, setFDepositReceived] = useState(false);
  const [fFreeDays, setFFreeDays] = useState(0);
  const [fSigner, setFSigner] = useState("");
  const [fStatus, setFStatus] = useState<ContractStatus>("draft");
  const selectedNewUnit = useMemo(
    () => availableUnits.find((unit) => unit.id === fUnitId),
    [fUnitId, availableUnits],
  );
  const isNewSacsiApartment =
    workArea === "sacsi" &&
    !!selectedNewUnit &&
    buildingMap.get(selectedNewUnit.building_id)?.project?.code === "SACSI" &&
    (selectedNewUnit.asset_subtype === "apartment" ||
      (selectedNewUnit.asset_subtype == null && selectedNewUnit.kind === "apartment"));
  const generatedLeaseContractNo = useMemo(() => {
    if (!selectedNewUnit || !fStartDate) return "";
    const building = buildingMap.get(selectedNewUnit.building_id);
    return buildLeaseContractNumber(building?.code ?? "SACSI", selectedNewUnit.unit_no, fStartDate);
  }, [buildingMap, fStartDate, selectedNewUnit]);
  const handleCreate = async () => {
    if (!fUnitId || !fCustomerId || !fStartDate || !fEndDate) {
      setError(locale === "zh" ? "请填写必填字段" : "Champs obligatoires");
      return;
    }
    const payload = {
      unitId: fUnitId,
      customerId: fCustomerId,
      contractNo: generatedLeaseContractNo,
      startDate: fStartDate,
      expectedEndDate: fEndDate,
      paymentCycle: fCycle,
      paymentDay: fPayDay,
      ...(isNewSacsiApartment ? { paymentDayConfirmed: fPayDayConfirmed } : {}),
      monthlyRentXof: fRent,
      depositAmountXof: fDeposit,
      depositReceived: fDepositReceived,
      rentFreeDays: fFreeDays,
      signerName: fSigner || undefined,
      status: fStatus,
    };
    await submit(payload);
  };
  return (
    <PanelShell
      onClose={closeOperation}
      title={
        workArea === "sacsi"
          ? locale === "zh"
            ? "登记租赁"
            : "Enregistrer une location"
          : t.form.newContract
      }
    >
      <div className="space-y-4">
        <div>
          <label className={labelClass}>
            {locale === "zh" ? "合同编号（自动生成）" : "N° de contrat (automatique)"}
          </label>
          <input
            type="text"
            value={generatedLeaseContractNo}
            readOnly
            placeholder={
              locale === "zh" ? "选择房源和起租日期后生成" : "Choisissez le logement et la date"
            }
            className={cn(inputClass, "bg-muted/50 text-muted-foreground")}
          />
        </div>
        <div>
          <label className={labelClass}>{t.form.unit} *</label>
          <select
            value={fUnitId}
            onChange={(e) => {
              setFUnitId(e.target.value);
              setFPayDayConfirmed(false);
            }}
            className={inputClass}
          >
            <option value="">{t.form.noUnit}</option>
            {availableUnits.map((u) => (
              <option key={u.id} value={u.id}>
                {buildingMap.get(u.building_id)?.display_name} · {u.unit_no} ({u.floor_label})
                {isManagedLeaseUnit(u) ? (locale === "zh" ? " · 已售代管" : " · Gestion") : ""}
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
                  {cc.name} {cc.phone ? `(${cc.phone})` : ""}
                </option>
              ))}
          </select>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelClass}>{t.form.startDate}</label>
            <DateInput value={fStartDate} onChangeValue={setFStartDate} className={inputClass} />
          </div>
          <div>
            <label className={labelClass}>{t.form.expectedEndDate}</label>
            <DateInput value={fEndDate} onChangeValue={setFEndDate} className={inputClass} />
          </div>
        </div>
        {isNewSacsiApartment && (
          <div className="space-y-1.5">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                checked={fPayDayConfirmed}
                onChange={(e) => setFPayDayConfirmed(e.target.checked)}
                className="h-4 w-4 rounded border"
              />
              {locale === "zh"
                ? "已明确约定每月固定付款日"
                : "Un jour de paiement mensuel fixe est expressément convenu"}
            </label>
            <p className="text-xs text-muted-foreground">
              {locale === "zh"
                ? "未约定固定付款日时，下期租金在已缴至次日到期。"
                : "Sans jour fixe convenu, le prochain loyer est dû le lendemain de la période payée."}
            </p>
          </div>
        )}
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={labelClass}>{t.form.paymentCycle}</label>
            <select
              value={fCycle}
              onChange={(e) => setFCycle(e.target.value)}
              className={inputClass}
            >
              {paymentCycles.map((pc) => (
                <option key={pc} value={pc}>
                  {t.paymentCycle[pc as keyof typeof t.paymentCycle]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelClass}>
              {isNewSacsiApartment && fPayDayConfirmed
                ? locale === "zh"
                  ? "约定付款日（每月）"
                  : "Jour convenu (chaque mois)"
                : t.form.paymentDay}
            </label>
            {isNewSacsiApartment && !fPayDayConfirmed ? (
              <p className="py-2 text-sm text-muted-foreground">
                {locale === "zh" ? "已缴至次日" : "Lendemain de la période payée"}
              </p>
            ) : (
              <input
                type="number"
                min={1}
                max={31}
                value={fPayDay}
                onChange={(e) => setFPayDay(Number(e.target.value))}
                className={inputClass}
              />
            )}
          </div>
          <div>
            <label className={labelClass}>{t.form.monthlyRent}</label>
            <input
              type="number"
              value={fRent}
              onChange={(e) => setFRent(Number(e.target.value))}
              className={inputClass}
            />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelClass}>{t.form.deposit}</label>
            <input
              type="number"
              value={fDeposit}
              onChange={(e) => setFDeposit(Number(e.target.value))}
              className={inputClass}
            />
          </div>
          <div>
            <label className={labelClass}>{t.form.rentFreeDays}</label>
            <input
              type="number"
              value={fFreeDays}
              onChange={(e) => setFFreeDays(Number(e.target.value))}
              className={inputClass}
            />
          </div>
        </div>
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={fDepositReceived}
            disabled={!canRecordFinance}
            onChange={(e) => setFDepositReceived(e.target.checked)}
            className="h-4 w-4 rounded border"
          />
          {t.form.depositReceived}
          {!canRecordFinance &&
            (locale === "zh" ? "（请由财务账号登记实收）" : " (à enregistrer par la finance)")}
        </label>
        <div>
          <label className={labelClass}>{t.form.signerName}</label>
          <input
            type="text"
            value={fSigner}
            onChange={(e) => setFSigner(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass}>{t.form.statusLabel}</label>
          <select
            value={fStatus}
            onChange={(e) => setFStatus(e.target.value as ContractStatus)}
            className={inputClass}
          >
            <option value="draft">{t.contractStatus.draft}</option>
            <option value="active">{t.contractStatus.active}</option>
          </select>
        </div>
        {error && <p className="text-sm text-red-600">{error}</p>}
        <Button className="w-full" onClick={handleCreate} disabled={saving}>
          {saving ? "..." : t.form.newContract}
        </Button>
      </div>
    </PanelShell>
  );
}
