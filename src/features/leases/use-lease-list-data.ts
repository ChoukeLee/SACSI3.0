import { useMemo } from "react";
import type { ReceivableRow } from "@/types/database";
import type { LeaseBuilding } from "./project-scope";
import { buildContractReceivableSummaries } from "@/features/contracts/contract-list-model";
import type { useContractWorkspace } from "@/features/contracts/use-workspace";
import { type LeaseUnitRow, isManagedLeaseUnit } from "./lease-list-model";
interface ListInputs {
  buildings: LeaseBuilding[];
  units: LeaseUnitRow[];
  scopeBuildingIds: ReadonlySet<string>;
  workspace: ReturnType<typeof useContractWorkspace>;
  receivables: ReceivableRow[];
  todayStr: string;
}
export function useLeaseListData({
  buildings,
  units,
  scopeBuildingIds,
  workspace,
  receivables,
  todayStr,
}: ListInputs) {
  const buildingMap = useMemo(() => new Map(buildings.map((b) => [b.id, b])), [buildings]);
  const contractSummaryMap = useMemo(
    () =>
      new Map([
        ...Object.entries(workspace.data?.summaries ?? {}),
        ...buildContractReceivableSummaries(receivables, "lease_contract", todayStr),
      ]),
    [receivables, todayStr, workspace.data?.summaries],
  );

  const availableUnits = units.filter(
    (u) =>
      scopeBuildingIds.has(u.building_id) &&
      (u.status === "available" || isManagedLeaseUnit(u)) &&
      (!workspace.enabled ||
        (u.unit_business_flags ?? []).some(
          (flag) => flag.business_type === "long_lease" && flag.is_enabled,
        )),
  );

  return { buildings: buildingMap, contractSummaryMap, availableUnits };
}
