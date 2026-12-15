import { useMemo } from "react";
import { apartmentRentReminderLabel } from "./lease-display-model";
import { CalendarClock, Phone, ChevronRight } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { SegmentedControl } from "@/components/ui/operational";
import { EMPTY_CONTRACT_RECEIVABLE_SUMMARY } from "@/features/contracts/contract-list-model";
import { PanelShell } from "./lease-operation-shell";
import type { LeaseListData } from "./use-lease-list-data";
import type { LeaseStatFilter, AttentionTab } from "./lease-list-model";

type PanelProps = {
  data: LeaseListData;
  locale: Locale;
  formatXof: (value: number) => string;
  openDetail: (id: string) => void;
  onClose: () => void;
};

export function LeaseInsightPanel({
  data,
  locale,
  formatXof,
  openDetail,
  onClose,
  statFilter,
}: PanelProps & { statFilter: LeaseStatFilter }) {
  const {
    units: unitMap,
    customers: customerMap,
    buildings: buildingMap,
    contractSummaryMap,
    leaseAttention,
    filteredByBuilding,
  } = data;
  const leaseInsightContracts = useMemo(() => {
    return filteredByBuilding
      .map((contract) => {
        const unit = unitMap.get(contract.unit_id);
        const customer = customerMap.get(contract.customer_id);
        const summary = contractSummaryMap.get(contract.id) ?? EMPTY_CONTRACT_RECEIVABLE_SUMMARY;
        return {
          contract,
          unit,
          customer,
          summary,
        };
      })
      .filter((row) => row.unit)
      .sort((a, b) =>
        (a.unit?.unit_no ?? "").localeCompare(b.unit?.unit_no ?? "", undefined, { numeric: true }),
      );
  }, [customerMap, filteredByBuilding, contractSummaryMap, unitMap]);

  const currentDueRows = leaseInsightContracts
    .filter((row) => row.summary.outstanding > 0)
    .map((row) => ({
      ...row,
      buildingName: buildingMap.get(row.unit?.building_id ?? "")?.display_name ?? "—",
      dueDate: row.summary.nextDue,
      amount: row.summary.outstanding,
    }));
  const managedOverdueRows = leaseAttention.overdue.filter((row) => !row.amountIsEstimated);
  const titleMap: Record<LeaseStatFilter, string> = {
    active: locale === "zh" ? "生效合同明细" : "Contrats actifs",
    rent: locale === "zh" ? "月租规模明细" : "Détail des loyers",
    dueSoon: locale === "zh" ? "15天内到期跟进" : "Suivi des échéances sous 15 jours",
    currentDue: locale === "zh" ? "已建应收未收" : "Créances restantes",
    overdue: locale === "zh" ? "逾期明细" : "Détail des retards",
  };
  const activeRows = leaseInsightContracts.filter((row) => row.contract.status === "active");
  const rentRows = [...activeRows].sort(
    (a, b) => Number(b.contract.monthly_rent_xof) - Number(a.contract.monthly_rent_xof),
  );
  const noticeRows = statFilter === "dueSoon" ? leaseAttention.upcoming : managedOverdueRows;

  if (statFilter === "dueSoon" || statFilter === "overdue") {
    return (
      <PanelShell
        onClose={onClose}
        title={titleMap[statFilter]}
        badge={
          <Badge variant={statFilter === "overdue" ? "destructive" : "warning"}>
            {noticeRows.length}
          </Badge>
        }
      >
        <div className="space-y-4">
          <div
            className={cn(
              "rounded-xl border p-3",
              statFilter === "overdue"
                ? "border-red-200 bg-red-50/50"
                : "border-amber-200 bg-amber-50/50",
            )}
          >
            <p className="text-xs text-muted-foreground">
              {statFilter === "dueSoon"
                ? locale === "zh"
                  ? "相关合同未结总额（含未来期，不等于本期应缴）"
                  : "Soldes totaux des contrats, échéances futures incluses — pas le montant de la prochaine échéance"
                : locale === "zh"
                  ? "已核实逾期余额合计"
                  : "Total des soldes échus vérifiés"}
            </p>
            <p
              className={cn(
                "mt-1 text-xl font-semibold tabular-nums",
                statFilter === "overdue" ? "text-red-700" : "text-amber-700",
              )}
            >
              {noticeRows.length > 0 && noticeRows.every((row) => row.amount === null)
                ? locale === "zh"
                  ? "下期账单待核"
                  : "Prochaine facture à vérifier"
                : formatXof(noticeRows.reduce((sum, row) => sum + (row.amount ?? 0), 0))}
            </p>
          </div>
          {noticeRows.length === 0 ? (
            <EmptyState
              title={locale === "zh" ? "当前没有需要跟进的合同" : "Aucun contrat à suivre"}
            />
          ) : (
            <div className="space-y-2.5">
              {noticeRows.map((row) => (
                <div
                  key={row.contract.id}
                  className={cn(
                    "rounded-xl border p-3.5",
                    row.kind === "overdue"
                      ? "border-red-200 bg-red-50/40"
                      : "border-amber-200 bg-amber-50/40",
                  )}
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-sm font-semibold">
                          {row.buildingName} · {row.unit.unit_no}
                        </span>
                        <Badge
                          variant={row.kind === "overdue" ? "destructive" : "outline"}
                          className={cn(
                            "h-5 px-2 text-[10px]",
                            row.kind === "upcoming" && "border-blue-200 bg-blue-50 text-blue-700",
                          )}
                        >
                          {apartmentRentReminderLabel(row, locale === "zh") ??
                            (row.kind === "overdue"
                              ? row.amountIsEstimated
                                ? locale === "zh"
                                  ? "合同累计"
                                  : "Calcul contrat"
                                : `${locale === "zh" ? "逾期" : "Retard"} ${Math.abs(row.days)}${locale === "zh" ? "天" : "j"}`
                              : `${row.days}${locale === "zh" ? "天后应缴" : "j"}`)}
                        </Badge>
                      </div>
                      <p className="mt-1 truncate text-[13px] font-medium text-foreground">
                        {row.customer?.name ??
                          (locale === "zh" ? "客户待补" : "Client à compléter")}
                      </p>
                    </div>
                    <p
                      className={cn(
                        "shrink-0 text-sm font-semibold tabular-nums",
                        row.kind === "overdue" ? "text-red-700" : "text-amber-700",
                      )}
                    >
                      {row.basis === "paid_through"
                        ? locale === "zh"
                          ? "下期账单待核"
                          : "Prochaine facture à vérifier"
                        : formatXof(row.amount ?? 0)}
                    </p>
                  </div>
                  <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                    <span className="flex items-center gap-1.5">
                      <CalendarClock className="h-3.5 w-3.5" />
                      {row.basis === "paid_through"
                        ? locale === "zh"
                          ? "缴租到期日"
                          : "Fin de couverture"
                        : locale === "zh"
                          ? "应缴日"
                          : "Échéance"}{" "}
                      {row.dueDate}
                    </span>
                    <span className="text-right">
                      {row.basis === "paid_through"
                        ? locale === "zh"
                          ? "按已交至日期提醒"
                          : "Rappel de couverture enregistrée"
                        : row.kind === "upcoming"
                          ? locale === "zh"
                            ? "本合同未结总额（含未来期）"
                            : "Solde total du contrat, échéances futures incluses"
                          : locale === "zh"
                            ? "已核实逾期余额"
                            : "Solde échu vérifié"}
                    </span>
                    <span>
                      {locale === "zh" ? "登记覆盖至" : "Couverture enregistrée"}{" "}
                      {row.paidThrough ?? (locale === "zh" ? "待补" : "À compléter")}
                    </span>
                    <span className="flex items-center justify-end gap-1.5">
                      <Phone className="h-3.5 w-3.5" />
                      {row.customer?.phone ||
                        (locale === "zh" ? "电话待补" : "Téléphone à compléter")}
                    </span>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-3 w-full"
                    onClick={() => openDetail(row.contract.id)}
                  >
                    {row.basis === "paid_through"
                      ? locale === "zh"
                        ? "查看合同并核对下期账单"
                        : "Voir et vérifier la prochaine facture"
                      : locale === "zh"
                        ? "查看合同并收款"
                        : "Voir et encaisser"}
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </PanelShell>
    );
  }

  if (statFilter === "currentDue") {
    return (
      <PanelShell
        onClose={onClose}
        title={titleMap[statFilter]}
        badge={<Badge variant="secondary">{currentDueRows.length}</Badge>}
      >
        <div className="space-y-4">
          <div className="rounded-xl border border-purple-200 bg-purple-50/40 p-3">
            <p className="text-xs text-muted-foreground">
              {locale === "zh"
                ? "已建、已核应收未收合计（含未来期）"
                : "Créances vérifiées restantes, échéances futures incluses"}
            </p>
            <p className="mt-1 text-xl font-semibold tabular-nums text-purple-700">
              {formatXof(currentDueRows.reduce((sum, row) => sum + row.amount, 0))}
            </p>
          </div>
          {currentDueRows.length === 0 ? (
            <EmptyState
              title={locale === "zh" ? "当前没有累计未收款" : "Aucun montant cumulé dû"}
            />
          ) : (
            <div className="space-y-2.5">
              {currentDueRows.map((row) => (
                <div
                  key={row.contract.id}
                  className="rounded-xl border border-border bg-card p-3.5"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="text-sm font-semibold">
                        {row.buildingName} · {row.unit?.unit_no} ·{" "}
                        {row.customer?.name ??
                          (locale === "zh" ? "客户待补" : "Client à compléter")}
                      </p>
                      <p className="mt-1 text-xs text-muted-foreground">
                        {locale === "zh" ? "首笔未结应收到期日" : "Première créance ouverte"}{" "}
                        {row.dueDate}
                      </p>
                    </div>
                    <p className="shrink-0 text-sm font-semibold tabular-nums text-purple-700">
                      {formatXof(row.amount)}
                    </p>
                  </div>
                  <Button
                    size="sm"
                    variant="outline"
                    className="mt-3 w-full"
                    onClick={() => openDetail(row.contract.id)}
                  >
                    {locale === "zh" ? "查看合同并收款" : "Voir et encaisser"}
                    <ChevronRight className="h-3.5 w-3.5" />
                  </Button>
                </div>
              ))}
            </div>
          )}
        </div>
      </PanelShell>
    );
  }

  const contractRows = statFilter === "rent" ? rentRows : activeRows;
  return (
    <PanelShell
      onClose={onClose}
      title={titleMap[statFilter]}
      badge={<Badge variant="success">{contractRows.length}</Badge>}
    >
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-2">
          <div className="rounded-xl border border-border bg-muted/35 p-3">
            <p className="text-xs text-muted-foreground">
              {locale === "zh" ? "合同数" : "Contrats"}
            </p>
            <p className="mt-1 text-lg font-semibold tabular-nums">{contractRows.length}</p>
          </div>
          <div className="rounded-xl border border-border bg-muted/35 p-3">
            <p className="text-xs text-muted-foreground">
              {locale === "zh" ? "折合月租合计" : "Loyer total converti"}
            </p>
            <p className="mt-1 text-lg font-semibold tabular-nums">
              {formatXof(
                contractRows.reduce((sum, row) => sum + Number(row.contract.monthly_rent_xof), 0),
              )}
            </p>
          </div>
        </div>
        {contractRows.length === 0 ? (
          <EmptyState title={locale === "zh" ? "当前没有合同" : "Aucun contrat"} />
        ) : (
          <div className="space-y-2.5">
            {contractRows.map((row) => (
              <div key={row.contract.id} className="rounded-xl border border-border bg-card p-3.5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <p className="text-sm font-semibold">
                      {row.unit?.unit_no ?? "-"} ·{" "}
                      {row.customer?.name ?? (locale === "zh" ? "客户待补" : "Client à compléter")}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      {locale === "zh" ? "已缴至" : "Payé au"}{" "}
                      {row.contract.paid_through_date ?? (locale === "zh" ? "待补" : "À compléter")}
                    </p>
                  </div>
                  <div className="shrink-0 text-right tabular-nums">
                    <p className="text-sm font-semibold">
                      {formatXof(Number(row.contract.monthly_rent_xof))}
                    </p>
                  </div>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-2 text-xs text-muted-foreground">
                  <span>
                    {locale === "zh" ? "起租" : "Début"}{" "}
                    {row.contract.start_date ?? (locale === "zh" ? "待确认" : "À confirmer")}
                  </span>
                  <span className="text-right">
                    {locale === "zh" ? "应收" : "Dû"} {formatXof(row.summary.outstanding)}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3 w-full"
                  onClick={() => openDetail(row.contract.id)}
                >
                  {locale === "zh" ? "查看合同" : "Voir le contrat"}
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </PanelShell>
  );
}
export function LeaseAttentionPanel({
  data,
  locale,
  formatXof,
  openDetail,
  onClose,
  attentionTab,
  setAttentionTab,
}: PanelProps & { attentionTab: AttentionTab; setAttentionTab: (tab: AttentionTab) => void }) {
  const { leaseAttention } = data;
  const attentionRows = leaseAttention[attentionTab];
  return (
    <PanelShell
      onClose={onClose}
      title={locale === "zh" ? "长租收费提醒" : "Rappels de loyer"}
      badge={
        <Badge variant={attentionTab === "overdue" ? "destructive" : "warning"}>
          {attentionRows.length}
        </Badge>
      }
    >
      <div className="space-y-4">
        <SegmentedControl
          value={attentionTab}
          onChange={(value) => setAttentionTab(value as AttentionTab)}
          ariaLabel={locale === "zh" ? "收费提醒类型" : "Type de rappel"}
          items={[
            {
              value: "overdue",
              label: `${locale === "zh" ? "已逾期" : "En retard"} ${leaseAttention.overdue.length}`,
            },
            {
              value: "upcoming",
              label: `${locale === "zh" ? "15天内应缴" : "Sous 15 jours"} ${leaseAttention.upcoming.length}`,
            },
            {
              value: "coverage",
              label: `${locale === "zh" ? "覆盖待确认" : "Couverture à vérifier"} ${leaseAttention.coverage.length}`,
            },
          ]}
        />
        <p className="text-xs leading-relaxed text-muted-foreground">
          {locale === "zh"
            ? "公寓按已交至日期提前15天提醒，尚未出账也会提示。下一期默认次日应缴，有明确约定的按约定。"
            : "Les appartements sont signalés 15 jours avant la fin de couverture, même sans facture. Par défaut, le prochain loyer est dû le lendemain ; une échéance expressément convenue reste applicable."}
        </p>
        {attentionRows.length === 0 ? (
          <EmptyState
            title={locale === "zh" ? "当前没有需要跟进的合同" : "Aucun contrat à suivre"}
          />
        ) : (
          <div className="space-y-2.5">
            {attentionRows.map((row) => (
              <div
                key={row.contract.id}
                className={cn(
                  "rounded-xl border p-3.5",
                  row.kind === "overdue"
                    ? "border-red-200 bg-red-50/40"
                    : "border-amber-200 bg-amber-50/40",
                )}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold">
                        {row.buildingName} · {row.unit.unit_no}
                      </span>
                      <Badge
                        variant={
                          row.kind === "overdue"
                            ? "destructive"
                            : row.kind === "upcoming"
                              ? "outline"
                              : "warning"
                        }
                        className={cn(
                          "h-5 px-2 text-[10px]",
                          row.kind === "upcoming" && "border-blue-200 bg-blue-50 text-blue-700",
                        )}
                      >
                        {apartmentRentReminderLabel(row, locale === "zh") ??
                          (row.kind === "coverage"
                            ? locale === "zh"
                              ? "覆盖待确认 · 非欠款判定"
                              : "Couverture à vérifier · dette non présumée"
                            : row.kind === "overdue"
                              ? `${locale === "zh" ? "逾期" : "Retard"} ${Math.abs(row.days)}${locale === "zh" ? "天" : "j"}`
                              : `${row.days}${locale === "zh" ? "天后应缴" : "j"}`)}
                      </Badge>
                    </div>
                    <p className="mt-1 truncate text-[13px] font-medium text-foreground">
                      {row.customer?.name ?? (locale === "zh" ? "客户待补" : "Client à compléter")}
                    </p>
                  </div>
                  <p
                    className={cn(
                      "shrink-0 text-sm font-semibold tabular-nums",
                      row.kind === "overdue" ? "text-red-700" : "text-amber-700",
                    )}
                  >
                    {row.basis === "paid_through"
                      ? locale === "zh"
                        ? "下期账单待核"
                        : "Prochaine facture à vérifier"
                      : row.amount === null
                        ? locale === "zh"
                          ? "金额不推算"
                          : "Aucun montant présumé"
                        : formatXof(row.amount)}
                  </p>
                </div>
                <div className="mt-3 grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs text-muted-foreground">
                  <span className="flex items-center gap-1.5">
                    <CalendarClock className="h-3.5 w-3.5" />
                    {row.basis === "paid_through"
                      ? locale === "zh"
                        ? "缴租到期日"
                        : "Fin de couverture"
                      : row.kind === "coverage"
                        ? locale === "zh"
                          ? "登记覆盖至"
                          : "Couverture enregistrée"
                        : locale === "zh"
                          ? "应缴日"
                          : "Échéance"}{" "}
                    {row.kind === "coverage"
                      ? row.paidThrough || (locale === "zh" ? "待确认" : "À vérifier")
                      : row.dueDate}
                  </span>
                  <span className="text-right">
                    {row.basis === "paid_through"
                      ? locale === "zh"
                        ? "按已交至日期提醒"
                        : "Rappel de couverture enregistrée"
                      : row.kind === "coverage"
                        ? locale === "zh"
                          ? "核对服务账期与收款关联"
                          : "Vérifier les périodes et paiements"
                        : row.kind === "upcoming"
                          ? locale === "zh"
                            ? "本合同未结总额（含未来期）"
                            : "Solde total du contrat, échéances futures incluses"
                          : locale === "zh"
                            ? "已核实逾期余额"
                            : "Solde échu vérifié"}
                  </span>
                  <span>
                    {locale === "zh" ? "登记覆盖至" : "Couverture enregistrée"}{" "}
                    {row.paidThrough ?? (locale === "zh" ? "待补" : "À compléter")}
                  </span>
                  <span className="flex items-center justify-end gap-1.5">
                    <Phone className="h-3.5 w-3.5" />
                    {row.customer?.phone ||
                      (locale === "zh" ? "电话待补" : "Téléphone à compléter")}
                  </span>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  className="mt-3 w-full"
                  onClick={() => openDetail(row.contract.id)}
                >
                  {row.basis === "paid_through"
                    ? locale === "zh"
                      ? "查看合同并核对下期账单"
                      : "Voir et vérifier la prochaine facture"
                    : row.kind === "coverage"
                      ? locale === "zh"
                        ? "查看合同并核对覆盖"
                        : "Voir et vérifier la couverture"
                      : locale === "zh"
                        ? "查看合同并收款"
                        : "Voir et encaisser"}
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>
    </PanelShell>
  );
}
