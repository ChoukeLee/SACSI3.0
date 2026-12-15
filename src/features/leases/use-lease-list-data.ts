import { useMemo } from "react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { nativeLease, leaseRentLabel } from "@/lib/native-money";
import { formatPropertyXof, propertyLeaseRentLabel } from "@/lib/property-money";
import type { LeaseContractRow, CustomerRow, ReceivableRow } from "@/types/database";
import { type LeaseBuilding } from "./project-scope";
import {
  buildContractReceivableSummaries,
  formatContractXof,
  EMPTY_CONTRACT_RECEIVABLE_SUMMARY,
  matchesContractSearch,
  type ContractTableRow,
} from "@/features/contracts/contract-list-model";
import { computeFinanceMetrics } from "@/features/finance/metrics";
import type { useContractWorkspace } from "@/features/contracts/use-workspace";
import {
  type LeaseUnitRow,
  buildLeaseAttention,
  indexLeaseBills,
  getLeaseDataFlags,
  isContractEndConfirmed,
  isManagedLeaseUnit,
} from "./lease-list-model";

interface ListInputs {
  contracts: LeaseContractRow[];
  customers: CustomerRow[];
  buildings: LeaseBuilding[];
  units: LeaseUnitRow[];
  scopeBuildingIds: ReadonlySet<string>;
  statusFilter: string;
  workspace: ReturnType<typeof useContractWorkspace>;
  receivables: ReceivableRow[];
  locale: Locale;
  workArea: "sacsi" | "cimac";
  todayStr: string;
  search: string;
  contractView: "table" | "rooms";
}

export function useLeaseListData({
  contracts,
  customers,
  buildings,
  units,
  scopeBuildingIds,
  statusFilter,
  workspace,
  receivables,
  locale,
  workArea,
  todayStr,
  search,
  contractView,
}: ListInputs) {
  const t = dictionaries[locale].leases;
  const unitMap = useMemo(() => new Map(units.map((u) => [u.id, u])), [units]);
  const customerMap = useMemo(() => new Map(customers.map((c) => [c.id, c])), [customers]);
  const buildingMap = useMemo(() => new Map(buildings.map((b) => [b.id, b])), [buildings]);
  const filteredByBuilding = useMemo(
    () => contracts.filter((c) => scopeBuildingIds.has(unitMap.get(c.unit_id)?.building_id ?? "")),
    [contracts, scopeBuildingIds, unitMap],
  );
  const filteredByStatus = useMemo(
    () =>
      statusFilter === "current"
        ? filteredByBuilding.filter((c) => c.status !== "terminated")
        : statusFilter === "all"
          ? filteredByBuilding
          : filteredByBuilding.filter((c) => c.status === statusFilter),
    [filteredByBuilding, statusFilter],
  );

  const contractSummaryMap = useMemo(
    () =>
      new Map([
        ...Object.entries(workspace.data?.summaries ?? {}),
        ...buildContractReceivableSummaries(receivables, "lease_contract", todayStr),
      ]),
    [receivables, todayStr, workspace.data?.summaries],
  );
  const tableRows = useMemo<ContractTableRow[]>(() => {
    const formatXof = (amount: number) =>
      workArea === "cimac" ? formatContractXof(amount, locale) : formatPropertyXof(amount, locale);
    const formatRent = (contract: LeaseContractRow) =>
      workArea === "cimac"
        ? leaseRentLabel(contract, locale)
        : propertyLeaseRentLabel(contract, locale);
    const pageIds = workspace.enabled
      ? new Set(workspace.pageData?.contracts.map((row) => row.id))
      : null;
    return filteredByStatus
      .filter((contract) => !pageIds || pageIds.has(contract.id))
      .map((contract) => {
        const unit = unitMap.get(contract.unit_id);
        const customer = customerMap.get(contract.customer_id);
        const summary = contractSummaryMap.get(contract.id) ?? EMPTY_CONTRACT_RECEIVABLE_SUMMARY;
        const confirmedEnd = isContractEndConfirmed(contract);
        const longTerm = confirmedEnd && contract.expected_end_date >= "2099-01-01";
        return {
          id: contract.id,
          contractNo: contract.contract_no,
          building: buildingMap.get(unit?.building_id ?? "")?.display_name ?? "—",
          unit: unit?.unit_no ?? "—",
          customer: customer?.name ?? (locale === "zh" ? "客户待补" : "Client à compléter"),
          searchText: customer?.phone ?? "",
          periodStart: contract.start_date ?? "",
          periodLabel: `${contract.start_date ?? (locale === "zh" ? "待确认" : "À confirmer")} → ${!confirmedEnd ? (locale === "zh" ? "期限待确认" : "Fin à confirmer") : longTerm ? (locale === "zh" ? "长期" : "Long terme") : contract.expected_end_date}`,
          periodDetail: contract.paid_through_date
            ? `${locale === "zh" ? "已缴至" : "Payé au"} ${contract.paid_through_date}`
            : undefined,
          amountXof:
            Number(contract.monthly_rent_xof) > 0 ? Number(contract.monthly_rent_xof) : null,
          nativeAmountLabel: nativeLease(contract) ? formatRent(contract) : undefined,
          nativeBalanceLabel: nativeLease(contract)
            ? `${contract.rent_currency} · ${locale === "zh" ? "原币账务另列" : "voir le détail en devise"}`
            : undefined,
          amountDetail:
            workArea === "sacsi" && !nativeLease(contract)
              ? locale === "zh"
                ? "每月"
                : "par mois"
              : `${locale === "zh" ? "每月" : "par mois"} · ${contract.rent_currency ?? "XOF"}`,
          balanceXof: summary.count ? summary.outstanding : null,
          balanceDetail: summary.count
            ? summary.overdue > 0
              ? `${locale === "zh" ? "逾期" : "Retard"} ${formatXof(summary.overdue)}`
              : summary.nextDue
                ? `${locale === "zh" ? "下次到期" : "Échéance"} ${summary.nextDue}`
                : locale === "zh"
                  ? "已建应收已结清"
                  : "Créances soldées"
            : locale === "zh"
              ? "暂无已核应收"
              : "Aucune créance vérifiée",
          balanceOverdue: summary.overdue > 0,
          status: contract.status,
          statusLabel: t.contractStatus[contract.status as keyof typeof t.contractStatus],
          secondaryLabel:
            unit && isManagedLeaseUnit(unit)
              ? locale === "zh"
                ? "代管"
                : "Gestion déléguée"
              : undefined,
          needsReview: Boolean(getLeaseDataFlags(contract, customer).needsData),
        };
      });
  }, [
    filteredByStatus,
    unitMap,
    customerMap,
    contractSummaryMap,
    buildingMap,
    locale,
    t.contractStatus,
    workArea,
    workspace.enabled,
    workspace.pageData?.contracts,
  ]);
  const searchedTableRows = useMemo(
    () =>
      workspace.enabled ? tableRows : tableRows.filter((row) => matchesContractSearch(row, search)),
    [tableRows, search, workspace.enabled],
  );
  const filtered = useMemo(() => {
    const relevant =
      workspace.enabled && contractView === "rooms"
        ? (workspace.scopeData?.contracts ?? [])
        : searchedTableRows;
    const ids = new Set(relevant.map((row) => row.id));
    return filteredByStatus.filter((c) => ids.has(c.id));
  }, [filteredByStatus, workspace.enabled, contractView, workspace.scopeData, searchedTableRows]);

  const bills = useMemo(() => indexLeaseBills(receivables), [receivables]);
  const leaseAttention = useMemo(
    () =>
      buildLeaseAttention({
        filteredByBuilding,
        unitMap,
        customerMap,
        buildingMap,
        bills,
        today: todayStr,
        projections: workspace.data,
        remote: workspace.enabled,
      }),
    [
      filteredByBuilding,
      unitMap,
      customerMap,
      buildingMap,
      bills,
      todayStr,
      workspace.data,
      workspace.enabled,
    ],
  );
  const dashboardStats = useMemo(() => {
    if (workspace.enabled && workspace.pageData) return workspace.pageData.stats;
    const active = filteredByBuilding.filter((c) => c.status === "active");
    const scopeIds = new Set(filteredByBuilding.map((contract) => contract.id));
    const related = receivables.filter(
      (row) => row.source_type === "lease_contract" && row.source_id && scopeIds.has(row.source_id),
    );
    const metrics = computeFinanceMetrics(related, { asOfDate: todayStr });
    const unknownContracts = filteredByBuilding.filter(
      (contract) => !contractSummaryMap.has(contract.id),
    ).length;
    return {
      active: active.length,
      rent: active.reduce((sum, c) => sum + Number(c.monthly_rent_xof), 0),
      dueSoon: leaseAttention.upcoming.length,
      currentDue: metrics.outstanding,
      overdue: metrics.overdue,
      overdueContracts: filteredByBuilding.filter(
        (contract) => (contractSummaryMap.get(contract.id)?.overdue ?? 0) > 0,
      ).length,
      unknownContracts,
      unknownAll: filteredByBuilding.length > 0 && metrics.count === 0,
    };
  }, [
    filteredByBuilding,
    leaseAttention.upcoming.length,
    contractSummaryMap,
    receivables,
    todayStr,
    workspace.enabled,
    workspace.pageData,
  ]);
  const availableUnits = units.filter(
    (u) =>
      scopeBuildingIds.has(u.building_id) &&
      (u.status === "available" || isManagedLeaseUnit(u)) &&
      (!workspace.enabled ||
        (u.unit_business_flags ?? []).some(
          (flag) => flag.business_type === "long_lease" && flag.is_enabled,
        )),
  );
  return {
    customers: customerMap,
    units: unitMap,
    buildings: buildingMap,
    bills,
    filteredByBuilding,
    contractSummaryMap,
    searchedTableRows,
    filtered,
    leaseAttention,
    dashboardStats,
    availableUnits,
  };
}
export type LeaseListData = ReturnType<typeof useLeaseListData>;
