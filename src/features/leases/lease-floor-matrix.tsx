import { useMemo } from "react";
import { FileText, DollarSign, Eye } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { cn, normalizeFloorLabel, floorSortValue } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { RoomCard } from "@/components/room-card";
import { RoomBoard } from "@/components/room-board";
import { EmptyState } from "@/components/empty-state";
import type { LeaseContractRow } from "@/types/database";
import { contractStatusVariant as statusVariant } from "@/lib/status-styles";
import { resolveLeaseOverdue } from "./lease-receivable-summary";
import { ALL_BUILDINGS } from "./project-scope";
import { EMPTY_CONTRACT_RECEIVABLE_SUMMARY } from "@/features/contracts/contract-list-model";
import type { WorkspaceData } from "@/features/contracts/workspace-model";
import { isContractEndConfirmed, isManagedLeaseUnit, getLeaseDataFlags } from "./lease-list-model";
import type { LeaseListData } from "./use-lease-list-data";

export function LeaseFloorMatrix({
  data,
  activeBuildingId,
  remote,
  accruals,
  todayStr,
  locale,
  openDetail,
  printById,
  formatXof,
}: {
  data: LeaseListData;
  activeBuildingId: string;
  remote: boolean;
  accruals?: WorkspaceData["accruals"];
  todayStr: string;
  locale: Locale;
  openDetail: (id: string, section?: "overview" | "finance") => void;
  printById: (id: string) => void;
  formatXof: (value: number) => string;
}) {
  const {
    units: unitMap,
    customers: customerMap,
    buildings: buildingMap,
    filtered,
    bills,
    contractSummaryMap,
  } = data;
  const t = dictionaries[locale].leases;
  const groupedContracts = useMemo(() => {
    const grouped = new Map<string, LeaseContractRow[]>();
    for (const contract of filtered) {
      const unit = unitMap.get(contract.unit_id);
      const floor = normalizeFloorLabel(unit?.floor_label ?? null, unit?.unit_no ?? "");
      const key = `${unit?.building_id ?? ""}|${floor}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key)!.push(contract);
    }
    return Array.from(grouped.entries())
      .sort(([a], [b]) => {
        const [ab, af] = a.split("|");
        const [bb, bf] = b.split("|");
        return (
          (buildingMap.get(ab)?.code ?? "").localeCompare(
            buildingMap.get(bb)?.code ?? "",
            undefined,
            { numeric: true },
          ) || floorSortValue(af) - floorSortValue(bf)
        );
      })
      .map(
        ([floor, floorContracts]) =>
          [
            activeBuildingId === ALL_BUILDINGS
              ? `${buildingMap.get(floor.split("|")[0])?.display_name ?? ""} · ${floor.split("|")[1]}`
              : floor.split("|")[1],
            [...floorContracts].sort((a, b) => {
              const aUnit = unitMap.get(a.unit_id)?.unit_no ?? "";
              const bUnit = unitMap.get(b.unit_id)?.unit_no ?? "";
              return aUnit.localeCompare(bUnit, undefined, { numeric: true });
            }),
          ] as [string, LeaseContractRow[]],
      );
  }, [filtered, unitMap, buildingMap, activeBuildingId]);

  const getContractReceivableSummary = (contractId: string) => {
    return contractSummaryMap.get(contractId) ?? EMPTY_CONTRACT_RECEIVABLE_SUMMARY;
  };
  return groupedContracts.length === 0 ? (
    <EmptyState title={t.empty} />
  ) : (
    groupedContracts.map(([floor, floorContracts]) => (
      <RoomBoard
        key={floor}
        header={
          <>
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full bg-primary" />
              <h3 className="text-sm font-semibold">{floor}</h3>
            </div>
            <span className="text-[12px] font-medium text-[#5D7186]">
              {floorContracts.length} {locale === "fr" ? "contrats" : "份合同"}
            </span>
          </>
        }
      >
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 xl:grid-cols-6">
          {floorContracts.map((contract) => {
            const unit = unitMap.get(contract.unit_id);
            const customer = customerMap.get(contract.customer_id);
            const summary = getContractReceivableSummary(contract.id);
            const relatedReceivables = bills.get(contract.id) ?? [];
            const accruedRent = remote
              ? (accruals?.[contract.id] ?? null)
              : contract.status === "active"
                ? resolveLeaseOverdue({
                    receivables: relatedReceivables,
                    today: todayStr,
                    paidThroughDate: contract.paid_through_date ?? null,
                    monthlyRentXof: Number(contract.monthly_rent_xof),
                    contractStatus: contract.status,
                    actualEndDate: contract.actual_end_date ?? null,
                  })
                : null;
            const displayedOutstanding = accruedRent?.amount ?? summary.outstanding;
            const endConfirmed = isContractEndConfirmed(contract);
            const daysLeft = endConfirmed
              ? Math.floor((new Date(contract.expected_end_date).getTime() - Date.now()) / 86400000)
              : null;
            const isLongTerm = endConfirmed && contract.expected_end_date >= "2099-01-01";
            const rent = Number(contract.monthly_rent_xof);
            const isManaged = unit ? isManagedLeaseUnit(unit) : false;
            const dataFlags = getLeaseDataFlags(contract, customer);
            const paidThrough = contract.paid_through_date;
            const staleCoverage = !!paidThrough && paidThrough < todayStr;
            const paidPeriodStartsBeforeCutoff =
              paidThrough && contract.start_date ? contract.start_date <= paidThrough : false;
            const hasOverdueRent = accruedRent !== null || summary.overdue > 0;
            const nextRentIsFuture =
              !hasOverdueRent && !!summary.nextDue && summary.nextDue >= todayStr;
            return (
              <RoomCard
                key={contract.id}
                roomNo={unit?.unit_no ?? "-"}
                status={isManaged ? "managed" : "leased"}
                locale={locale}
                onClick={() => openDetail(contract.id)}
              >
                {/* Customer and tags */}
                <div className="flex min-h-[62px] flex-col justify-start gap-2">
                  <p
                    className="text-[13px] font-semibold leading-snug line-clamp-2 break-words"
                    title={customer?.name ?? (locale === "zh" ? "无客户" : "Sans client")}
                  >
                    {customer?.name ?? "—"}
                  </p>
                  <div className="flex min-h-5 flex-wrap items-center gap-1.5">
                    {isManaged && (
                      <Badge
                        variant="success"
                        className="h-5 bg-white/70 px-2 text-[10px] text-[#217365]"
                      >
                        {locale === "zh" ? "代管" : "Gestion"}
                      </Badge>
                    )}
                    {dataFlags.needsData && (
                      <Badge variant="warning" className="h-5 px-2 text-[10px]">
                        {locale === "zh" ? "资料待补" : "A compléter"}
                      </Badge>
                    )}
                    <Badge
                      variant={statusVariant[contract.status]}
                      className="h-5 px-2 text-[10px]"
                    >
                      {t.contractStatus[contract.status as keyof typeof t.contractStatus]}
                    </Badge>
                  </div>
                </div>
                {/* Rent + expiry */}
                <div className="min-h-[50px] text-[11px] leading-relaxed text-[#5D7186]">
                  <p className="tabular-nums">
                    {rent > 0
                      ? formatXof(rent)
                      : locale === "zh"
                        ? "租金未录入"
                        : "Loyer non saisi"}
                  </p>
                  {paidThrough ? (
                    <p
                      className={cn(
                        "tabular-nums font-medium",
                        staleCoverage ? "text-amber-700" : "text-emerald-700",
                      )}
                    >
                      {paidPeriodStartsBeforeCutoff ? (
                        <>
                          {locale === "zh" ? "登记覆盖期" : "Période enregistrée"}{" "}
                          {contract.start_date} → {paidThrough}
                        </>
                      ) : (
                        <>
                          {locale === "zh" ? "登记覆盖至" : "Couverture enregistrée"} {paidThrough}
                        </>
                      )}
                      {staleCoverage ? (
                        <span className="ml-1 font-normal">
                          {locale === "zh"
                            ? "· 覆盖待确认，非欠款判定"
                            : "· À vérifier, dette non présumée"}
                        </span>
                      ) : null}
                    </p>
                  ) : (
                    <p className="tabular-nums">
                      {contract.start_date ?? (locale === "zh" ? "待确认" : "À confirmer")} →{" "}
                      {!endConfirmed
                        ? locale === "zh"
                          ? "缴租截至日待补"
                          : "Paiement à compléter"
                        : isLongTerm
                          ? locale === "zh"
                            ? "长期有效"
                            : "Long terme"
                          : contract.expected_end_date}
                      {endConfirmed &&
                        !isLongTerm &&
                        daysLeft !== null &&
                        daysLeft >= 0 &&
                        daysLeft <= 30 && (
                          <span className="ml-1 text-amber-600 font-medium">({daysLeft}j)</span>
                        )}
                    </p>
                  )}
                </div>
                {/* Outstanding alert */}
                {displayedOutstanding > 0 && (
                  <p
                    className={cn(
                      "text-[11px] font-medium leading-tight",
                      hasOverdueRent ? "text-red-600" : "text-[#5D7186]",
                    )}
                  >
                    {hasOverdueRent
                      ? accruedRent?.source === "contract"
                        ? locale === "zh"
                          ? "合同估算待核"
                          : "Estimation à vérifier"
                        : locale === "zh"
                          ? "逾期未收"
                          : "Impayé"
                      : nextRentIsFuture
                        ? locale === "zh"
                          ? "下期应收"
                          : "Prochaine échéance"
                        : locale === "zh"
                          ? "待收"
                          : "Dû"}
                    : {formatXof(displayedOutstanding)}
                    {nextRentIsFuture ? ` · ${summary.nextDue}` : ""}
                  </p>
                )}
                {/* Action buttons */}
                <div className="mt-auto flex justify-center gap-5 border-t border-[rgba(23,50,77,0.06)] pt-3">
                  <ActionBtn
                    icon={Eye}
                    label={locale === "zh" ? "查看详情" : "Voir les détails"}
                    onClick={() => openDetail(contract.id)}
                  />
                  <ActionBtn
                    icon={DollarSign}
                    label={locale === "zh" ? "查看财务" : "Voir les finances"}
                    onClick={() => openDetail(contract.id, "finance")}
                  />
                  <ActionBtn
                    icon={FileText}
                    label={locale === "zh" ? "合同/打印" : "Contrat / imprimer"}
                    onClick={() => printById(contract.id)}
                  />
                </div>
              </RoomCard>
            );
          })}
        </div>
      </RoomBoard>
    ))
  );
}
function ActionBtn({
  icon: Icon,
  label,
  onClick,
}: {
  icon: typeof Eye;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
      className="inline-flex h-8 w-8 items-center justify-center rounded-md border border-[rgba(23,50,77,0.10)] bg-white/80 text-[#27506F] shadow-[0_1px_2px_rgba(25,58,92,0.04)] transition-colors hover:bg-white"
      aria-label={label}
      title={label}
    >
      <Icon className="h-[14px] w-[14px]" strokeWidth={1.5} />
    </button>
  );
}
