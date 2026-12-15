import { nativeLease } from "@/lib/native-money";
import type { LeaseContractRow, UnitRow, CustomerRow, ReceivableRow } from "@/types/database";
import {
  addOneIsoDay,
  resolveLeaseAttention,
  summarizeLeaseReceivables,
} from "./lease-receivable-summary";
import { type LeaseBuilding } from "./project-scope";
import { resolveApartmentPaidThroughReminder } from "./lease-room-overview-model";
import type { WorkspaceData } from "@/features/contracts/workspace-model";

interface UnitBusinessFlag {
  business_type: "daily_rental" | "long_lease" | "sale";
  is_enabled: boolean;
  default_price_xof: number | null;
}

export type LeaseUnitRow = UnitRow & {
  unit_business_flags?: UnitBusinessFlag[];
};

export type AttentionTab = "overdue" | "upcoming" | "coverage";
export type LeaseStatFilter = "active" | "rent" | "dueSoon" | "currentDue" | "overdue";
export function isManagedLeaseUnit(unit: LeaseUnitRow) {
  return (
    unit.status === "sold" &&
    unit.unit_business_flags?.some((flag) => flag.business_type === "long_lease" && flag.is_enabled)
  );
}

export function getLeaseDataFlags(contract: LeaseContractRow, customer?: CustomerRow | null) {
  return {
    needsData:
      (nativeLease(contract)
        ? Number(contract.monthly_rent_amount) <= 0
        : Number(contract.monthly_rent_xof) <= 0) ||
      Number(contract.deposit_amount_xof) <= 0 ||
      !contract.start_date ||
      !contract.expected_end_date ||
      contract.expected_end_date >= "2099-01-01" ||
      customer?.name.includes("资料待补") ||
      customer?.name.includes("待补充") ||
      customer?.notes?.includes("legacy_placeholder=true"),
  };
}

export function isContractEndConfirmed(contract: LeaseContractRow) {
  return !!contract.expected_end_date && contract.expected_end_confirmed !== false;
}

/** Only managed lease bills belong in attention and floor balances. Index once per read. */
export function indexLeaseBills(receivables: ReceivableRow[]) {
  const byContract = new Map<string, ReceivableRow[]>();
  for (const row of receivables) {
    if (
      row.source_type !== "lease_contract" ||
      !row.source_id ||
      row.status === "cancelled" ||
      row.management_status === "historical_pending" ||
      row.management_status === "excluded"
    )
      continue;
    const group = byContract.get(row.source_id);
    if (group) group.push(row);
    else byContract.set(row.source_id, [row]);
  }
  return byContract;
}

export function buildLeaseAttention({
  filteredByBuilding,
  unitMap,
  customerMap,
  buildingMap,
  bills,
  today,
  projections,
  remote,
}: {
  filteredByBuilding: LeaseContractRow[];
  unitMap: ReadonlyMap<string, LeaseUnitRow>;
  customerMap: ReadonlyMap<string, CustomerRow>;
  buildingMap: ReadonlyMap<string, LeaseBuilding>;
  bills: ReturnType<typeof indexLeaseBills>;
  today: string;
  projections?: Pick<WorkspaceData, "summaries" | "attentionDue">;
  remote: boolean;
}) {
  const activeCounts = new Map<string, number>();
  for (const contract of filteredByBuilding)
    if (contract.status === "active")
      activeCounts.set(contract.unit_id, (activeCounts.get(contract.unit_id) ?? 0) + 1);
  const rows = filteredByBuilding.flatMap((contract) => {
    if (contract.status !== "active") return [];
    const unit = unitMap.get(contract.unit_id);
    const customer = customerMap.get(contract.customer_id);
    if (!unit) return [];
    const related = bills.get(contract.id) ?? [];
    const summary = summarizeLeaseReceivables(related, today);
    const projected = projections?.summaries[contract.id];
    const outstanding = projected?.outstanding ?? summary.outstanding;
    const nextDue = remote
      ? (projections?.attentionDue[contract.id] ?? null)
      : summary.earliestOutstandingDue;
    const overdue = projected?.overdue ?? summary.overdue;
    let billAttention = resolveLeaseAttention({
      today,
      paidThroughDate: contract.paid_through_date ?? null,
      outstanding,
      overdue,
      nextDue,
    });
    const reminder =
      activeCounts.get(unit.id) === 1
        ? resolveApartmentPaidThroughReminder(contract, unit, today)
        : null;
    if (
      !billAttention &&
      reminder &&
      outstanding > 0 &&
      overdue === 0 &&
      nextDue &&
      nextDue === addOneIsoDay(reminder.dueDate)
    )
      billAttention = {
        kind: "upcoming",
        dueDate: nextDue,
        days: (Date.parse(`${nextDue}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000,
        amount: outstanding,
        amountIsEstimated: false,
      };
    const coverageOnly =
      reminder && (!billAttention || (billAttention.kind === "coverage" && outstanding === 0));
    const attention = coverageOnly
      ? { ...reminder, kind: "upcoming" as const, days: reminder.days ?? 0 }
      : billAttention;
    if (!attention) return [];
    const building = buildingMap.get(unit.building_id);
    return [
      {
        contract,
        unit,
        customer,
        buildingName: building?.display_name || building?.code || "-",
        ...attention,
        basis: coverageOnly ? reminder.basis : undefined,
        rentReminder:
          reminder && attention.kind === "upcoming"
            ? { paidThrough: reminder.dueDate, days: reminder.days! }
            : undefined,
        paidThrough: contract.paid_through_date,
      },
    ];
  });
  return {
    overdue: rows
      .filter((row) => row.kind === "overdue")
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    upcoming: rows
      .filter((row) => row.kind === "upcoming")
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
    coverage: rows
      .filter((row) => row.kind === "coverage")
      .sort((a, b) => a.dueDate.localeCompare(b.dueDate)),
  };
}
