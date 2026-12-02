"use client";
import Link from "next/link";
import { leaseRentLabel, nativeLease } from "@/lib/native-money";
import {
  paymentBelongsToContract,
  readCimacContractAllocation,
} from "@/features/contracts/cimac-contract-allocation";
import { formatMoney, paymentDisplay } from "@/lib/currency";
import { NativeLeaseFinance } from "./native-lease-finance";
import { getOriginalMonthlyRent, getRecordedOriginalPayment } from "./lease-display-model";
import { getLeaseFinancialConfigBySourceType } from "./lease-financial-entry-types";
import { LeaseRentalInspector } from "./lease-rental-inspector";

import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowUpRight, Building2, CalendarDays, FileText, Printer, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  buildContractReceivableSummaries,
  formatContractXof,
  type ContractReceivableSummary,
} from "@/features/contracts/contract-list-model";
import {
  classifyContractCashPayment,
  summarizeContractCash,
} from "@/features/contracts/contract-cash-model";
import type { WorkspaceUnit } from "@/features/contracts/workspace-model";
import { addIsoDays } from "@/features/finance/metrics";
import { dictionaries, type Locale } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import type {
  CustomerRow,
  LeaseContractRow,
  LedgerEntryRow,
  PaymentRow,
  ReceivableRow,
} from "@/types/database";

export interface LeaseWorkbenchInspectorProps {
  workArea?: "sacsi" | "cimac";
  projectCode?: string;
  /** SACSI is already framed and closable by its parent drawer. */
  embedded?: boolean;
  contract: LeaseContractRow | null;
  unit?: WorkspaceUnit | null;
  customer?: CustomerRow | null;
  buildingLabel?: string;
  summary?: ContractReceivableSummary | null;
  payments: PaymentRow[];
  receiptLedger?: LedgerEntryRow[];
  receivables: ReceivableRow[];
  locale: Locale;
  today: string;
  /** Detail reads must complete before payment / receivable figures are displayed. */
  loading?: boolean;
  /** A failed read must never leave a prior contract's data or actions available. */
  error?: boolean;
  initialSection?: "overview" | "finance";
  /** Permission-filtered, focused operations supplied by the business controller. */
  actions?: ReactNode;
  financeTools?: ReactNode;
  operationError?: string;
  busy?: boolean;
  onPrint: () => void;
  onClose?: () => void;
  /** Supplied only to roles permitted to collect, for this exact active contract. */
  collectionHref?: string | null;
  /** Same-room records supplied by the scope-checked controller, SACSI only. */
  historyContent?: ReactNode;
}

type InspectorTab = "contract" | "finance" | "records";

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1.5fr)] gap-3 py-2.5 text-[13px]">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="break-words text-right font-medium tabular-nums">{children}</dd>
    </div>
  );
}

/** The single contract detail surface; operations open only their relevant form. */
export function LeaseWorkbenchInspector(props: LeaseWorkbenchInspectorProps) {
  if ((props.workArea ?? "sacsi") === "sacsi")
    return (
      <LeaseRentalInspector
        key={`${props.contract?.id ?? "empty"}/${props.initialSection ?? "overview"}`}
        {...props}
      />
    );
  return (
    <InspectorContent
      key={`${props.contract?.id ?? "empty"}/${props.initialSection ?? "overview"}`}
      {...props}
    />
  );
}

function InspectorContent({
  workArea = "sacsi",
  projectCode,
  embedded = false,
  contract,
  unit,
  customer,
  buildingLabel,
  summary,
  payments,
  receivables,
  locale,
  today,
  loading = false,
  error = false,
  initialSection = "overview",
  actions,
  financeTools,
  operationError,
  busy = false,
  onPrint,
  onClose,
  collectionHref,
}: LeaseWorkbenchInspectorProps) {
  const [tab, setTab] = useState<InspectorTab>(
    initialSection === "finance" ? "finance" : "contract",
  );
  const id = useId();
  const zh = locale === "zh";
  const text = (chinese: string, french: string) => (zh ? chinese : french);
  const rentalRecord = workArea === "sacsi";
  const embeddedRental = rentalRecord && embedded;
  const previewLabel = rentalRecord
    ? text("租赁资料", "Dossier de location")
    : text("合同预览", "Aperçu du contrat");
  const money = (value: number | null | undefined) => formatContractXof(value, locale);
  const tabs: { id: InspectorTab; label: string }[] = rentalRecord
    ? [
        { id: "contract", label: text("概况", "Aperçu") },
        { id: "finance", label: text("收支明细", "Encaissements et dépenses") },
      ]
    : [
        { id: "contract", label: text("合同", "Contrat") },
        { id: "finance", label: text("账务", "Finances") },
        { id: "records", label: text("记录", "Écritures") },
      ];

  function moveTab(event: KeyboardEvent<HTMLButtonElement>, current: InspectorTab) {
    const position = tabs.findIndex((item) => item.id === current);
    let next = position;
    if (event.key === "ArrowRight") next = (position + 1) % tabs.length;
    else if (event.key === "ArrowLeft") next = (position + tabs.length - 1) % tabs.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = tabs.length - 1;
    else return;
    event.preventDefault();
    setTab(tabs[next].id);
    event.currentTarget.parentElement
      ?.querySelectorAll<HTMLButtonElement>("[role=tab]")
      [next]?.focus();
  }

  if (!contract || error || loading) {
    return (
      <aside
        aria-label={previewLabel}
        aria-busy={loading}
        className={cn(
          "min-w-0 bg-card p-6",
          !embeddedRental && "rounded-2xl border border-border/75",
        )}
      >
        <div className="flex min-h-64 flex-col items-center justify-center text-center">
          <div className="mb-4 rounded-2xl bg-blue-50 p-3 text-blue-600 dark:bg-blue-950/50 dark:text-blue-300">
            <FileText className="size-6" aria-hidden="true" />
          </div>
          <h2
            className="text-sm font-semibold"
            role={error ? "alert" : loading ? "status" : undefined}
          >
            {error
              ? rentalRecord
                ? text("租赁资料暂时无法读取", "Dossier momentanément indisponible")
                : text("合同暂时无法核验", "Contrat momentanément indisponible")
              : loading
                ? rentalRecord
                  ? text("正在读取租赁资料…", "Chargement de la location…")
                  : text("正在读取合同…", "Chargement du contrat…")
                : rentalRecord
                  ? text("选择房间，查看租赁与收支", "Choisissez un lot")
                  : text("选一份合同，展开工作", "Choisissez un contrat")}
          </h2>
          <p className="mt-2 max-w-64 text-xs leading-6 text-muted-foreground">
            {error
              ? text(
                  "未展示上一条记录与旧金额，请重新选择或稍后重试。",
                  "Aucun ancien dossier ou montant n’est affiché. Sélectionnez à nouveau le dossier ou réessayez.",
                )
              : loading
                ? text(
                    "核对租期与实时账务后再显示预览。",
                    "Vérification de la location et des écritures avant affichage.",
                  )
                : rentalRecord
                  ? text(
                      "查看已登记的租客、租金、交租日期和收付款，纸质合同资料可以后补。",
                      "Consultez l’occupant, le loyer, les dates et les écritures enregistrées. Le bail papier peut être ajouté plus tard.",
                    )
                  : text(
                      "选择一份合同，在这里查看完整资料、核对账务并直接办理。",
                      "Sélectionnez un contrat pour consulter son dossier, ses écritures et les opérations disponibles ici.",
                    )}
          </p>
        </div>
        {rentalRecord && operationError ? (
          <p role="alert" className="mt-3 text-sm text-red-700">
            {operationError}
          </p>
        ) : null}
      </aside>
    );
  }

  const isSacsiApartment =
    rentalRecord &&
    projectCode === "SACSI" &&
    (unit?.asset_subtype === "apartment" ||
      (unit?.asset_subtype == null && unit?.kind === "apartment"));
  const paymentDayLabel = text("约定付款日", "Jour de règlement");
  const paymentDayValue =
    isSacsiApartment && contract.payment_day_confirmed !== true
      ? text("按已交至次日", "Le lendemain de la période payée")
      : contract.payment_day
        ? contract.payment_day + text(" 号", " du mois")
        : text("待确认", "À confirmer");
  const contractPayments = payments.filter((payment) =>
    paymentBelongsToContract(payment, contract.id),
  );
  const contractReceivables = receivables.filter(
    (row) => row.source_type === "lease_contract" && row.source_id === contract.id,
  );
  const financialSummary =
    summary ??
    buildContractReceivableSummaries(contractReceivables, "lease_contract", today).get(contract.id);
  const receivablesKnown = !loading && !!financialSummary && financialSummary.count > 0;
  const cash = summarizeContractCash(contractPayments);
  const cashLines = contractPayments.map(classifyContractCashPayment);
  const hasIncome = cashLines.some((line) => line.kind === "income");
  const hasExpense = cashLines.some((line) => line.kind === "expense");
  const hasDepositIn = cashLines.some((line) => line.kind === "deposit_in");
  const hasDepositOut = cashLines.some((line) => line.kind === "deposit_out");
  const depositNeedsReview =
    contract.deposit_received !== hasDepositIn ||
    cash.depositOut > cash.depositIn ||
    contractPayments.some(
      (payment) =>
        payment.source_type.startsWith("lease_deposit") &&
        classifyContractCashPayment(payment).kind === "excluded",
    );
  const endKnown = !!contract.expected_end_date && contract.expected_end_confirmed !== false;
  const historicalRental =
    rentalRecord &&
    (contract.status === "terminated" ||
      contract.status === "expired" ||
      (!!contract.actual_end_date && contract.actual_end_date <= today));
  const endLabel = !endKnown
    ? text("待确认", "À confirmer")
    : contract.expected_end_date >= "2099-01-01"
      ? text("长期", "Long terme")
      : contract.expected_end_date;
  const contractStatus = dictionaries[locale].leases.contractStatus;
  const cycleLabels = dictionaries[locale].leases.paymentCycle;
  const status =
    contractStatus[contract.status as keyof typeof contractStatus] ?? text("待核对", "À vérifier");
  const cycle =
    cycleLabels[contract.payment_cycle as keyof typeof cycleLabels] ??
    text("待确认", "À confirmer");
  const originalMonthlyRent = getOriginalMonthlyRent(contract, contractPayments);
  const orderedPayments = [...contractPayments].sort(
    (left, right) =>
      right.payment_date.localeCompare(left.payment_date) ||
      (right.created_at ?? "").localeCompare(left.created_at ?? "") ||
      right.id.localeCompare(left.id),
  );
  const categories = dictionaries[locale].finance.categories;
  const noCash = text("暂无已核记录", "Aucune écriture vérifiée");
  const suggestion =
    receivablesKnown && financialSummary!.overdue > 0
      ? {
          title: text("核对逾期应收与实收", "Vérifier les impayés et les encaissements"),
          detail: text(
            "在账务与记录页核实收款凭证及应收核销，再按实际情况办理。",
            "Vérifiez les justificatifs et le rapprochement dans les onglets Finances et Écritures avant toute opération.",
          ),
        }
      : !rentalRecord && (contract.status === "draft" || !contract.start_date || !endKnown)
        ? {
            title: text("核实合同资料", "Vérifier les informations du contrat"),
            detail: text(
              "先核对客户、合同日期与约定，再办理相应操作。",
              "Confirmez le client, les dates et les conditions avant toute opération.",
            ),
          }
        : contract.status === "active" &&
            endKnown &&
            contract.expected_end_date < "2099-01-01" &&
            contract.expected_end_date <= addIsoDays(today, 30)
          ? {
              title: text("确认续租 / 退租安排", "Confirmer la suite du bail"),
              detail: text(
                "合同已到期或将在 30 天内到期，不代表已经退租；请先确认客户安排。",
                "Le bail est échu ou arrive à échéance sous 30 jours. Cela ne confirme pas une sortie ; vérifiez les dispositions avec le client.",
              ),
            }
          : {
              title: rentalRecord
                ? text("查看租赁与收支", "Consulter la location et les écritures")
                : text("查看合同与账务", "Consulter le contrat et les écritures"),
              detail: rentalRecord
                ? text(
                    "按已登记资料查看租客、租金和收付款。纸质合同可后补；付款安排或金额有疑问时再核对对应资料。",
                    "Consultez les informations et écritures enregistrées. Le bail papier peut être ajouté plus tard ; vérifiez séparément les échéances ou montants incertains.",
                  )
                : text(
                    "合同、账务和完整收支记录集中在这里；办理入口只显示当前身份有权执行的操作。",
                    "Contrat, finances et écritures complètes sont réunis ici. Seules les opérations autorisées sont proposées.",
                  ),
            };

  const collectionAction =
    contract.status === "active" && collectionHref ? (
      <Link
        href={collectionHref}
        aria-disabled={busy || undefined}
        tabIndex={busy ? -1 : undefined}
        onClick={(event) => {
          if (busy) event.preventDefault();
        }}
        className={cn(
          "flex min-h-11 w-full items-center justify-center gap-2 rounded-lg px-4 py-2.5 text-sm font-medium focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2",
          rentalRecord
            ? "border border-border hover:bg-muted"
            : "bg-blue-600 text-white hover:bg-blue-700 focus-visible:outline-blue-600",
        )}
      >
        {rentalRecord
          ? text("手工登记租金/物业费", "Saisir manuellement loyer / charges")
          : text("登记实际收款", "Enregistrer un encaissement")}
        <ArrowUpRight className="size-4" aria-hidden="true" />
      </Link>
    ) : null;
  const printAction = (
    <Button
      type="button"
      variant="ghost"
      className="min-h-10 w-full text-xs"
      onClick={onPrint}
      disabled={loading || busy}
    >
      <Printer aria-hidden="true" />
      {rentalRecord
        ? text("打印登记合同", "Imprimer le contrat enregistré")
        : text("合同 / 打印", "Contrat / Imprimer")}
    </Button>
  );
  const permittedActions = actions ? (
    <div className="grid gap-2" aria-label={text("合同办理", "Opérations du contrat")}>
      {actions}
    </div>
  ) : null;
  return (
    <aside
      aria-label={previewLabel}
      aria-busy={loading}
      className={cn(
        "min-w-0 overflow-hidden bg-card",
        !embeddedRental && "rounded-2xl border border-border/75",
      )}
    >
      <div className="border-b border-blue-100/80 bg-blue-50/65 px-5 pb-4 pt-5 dark:border-blue-900/50 dark:bg-blue-950/25">
        {!embeddedRental ? (
          <div className="mb-4 flex items-start justify-between gap-2">
            <span className="text-[11px] font-medium tracking-[0.1em] text-blue-600 dark:text-blue-300">
              {rentalRecord
                ? text("租赁资料", "DOSSIER DE LOCATION")
                : text("合同档案", "DOSSIER DU CONTRAT")}
            </span>
            {onClose ? (
              <Button
                variant="ghost"
                size="icon"
                className="-mr-2 -mt-2 size-8"
                aria-label={text("关闭预览", "Fermer l’aperçu")}
                onClick={onClose}
                disabled={busy}
              >
                <X aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        ) : null}
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            {embeddedRental ? (
              <>
                <h2 className="break-words text-lg font-semibold">
                  {customer?.name || text("租客待登记", "Locataire à compléter")}
                </h2>
                {customer?.phone ? (
                  <p className="mt-1 text-sm text-muted-foreground">{customer.phone}</p>
                ) : null}
              </>
            ) : (
              <>
                <h2 className="break-words text-xl font-semibold tracking-tight">
                  {unit?.unit_no ?? text("房源待核对", "Lot à vérifier")}
                </h2>
                <p className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Building2 className="size-3.5 shrink-0" aria-hidden="true" />
                  <span className="break-words">
                    {buildingLabel || text("楼栋待核对", "Immeuble à vérifier")}
                  </span>
                </p>
              </>
            )}
          </div>
          <span className="shrink-0 rounded-full border border-border/70 bg-card px-2.5 py-1 text-[11px] font-medium">
            {status}
          </span>
        </div>
        {!embeddedRental ? (
          <p className="mt-4 break-words text-sm font-medium">
            {customer?.name || text("客户资料待补充", "Client à compléter")}
          </p>
        ) : null}
        {rentalRecord && !embeddedRental && customer?.phone ? (
          <p className="mt-1 break-words text-xs text-muted-foreground">
            {text("联系电话：", "Téléphone : ")}
            {customer.phone}
          </p>
        ) : null}
        {!rentalRecord ? (
          <p className="mt-1 break-all text-xs text-muted-foreground">{contract.contract_no}</p>
        ) : null}
      </div>

      <div
        role="tablist"
        aria-label={
          rentalRecord
            ? text("租赁资料内容", "Détails de la location")
            : text("合同预览内容", "Détails de l’aperçu")
        }
        className={cn("grid border-b px-4", rentalRecord ? "grid-cols-2" : "grid-cols-3")}
      >
        {tabs.map((item) => (
          <button
            key={item.id}
            id={`${id}-tab-${item.id}`}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            aria-controls={`${id}-panel`}
            tabIndex={tab === item.id ? 0 : -1}
            onClick={() => setTab(item.id)}
            onKeyDown={(event) => moveTab(event, item.id)}
            className={cn(
              "min-h-11 border-b-2 px-2 text-xs font-medium outline-offset-[-3px] focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring",
              tab === item.id
                ? "border-blue-600 text-blue-700 dark:text-blue-300"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>

      <div
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-tab-${tab}`}
        className="min-h-72 px-5 py-4"
      >
        {rentalRecord && tab === "finance" && historicalRental ? (
          <p className="mb-3 text-xs text-muted-foreground">
            {text(
              "本页仅核对这次历史租赁的收支，不与后续租客合并。",
              "Ces écritures concernent uniquement cette ancienne location, séparément des locataires suivants.",
            )}
          </p>
        ) : null}
        {!rentalRecord || tab === "finance" ? (
          <NativeLeaseFinance
            contract={contract}
            payments={contractPayments}
            receivables={contractReceivables}
            locale={locale}
            today={today}
          />
        ) : null}
        {tab === "contract" ? (
          rentalRecord ? (
            <>
              <dl className="divide-y divide-border/60">
                <Fact label={text("月租金", "Loyer mensuel")}>
                  {leaseRentLabel(contract, locale)}
                  {originalMonthlyRent ? (
                    <p className="mt-1 text-xs font-normal text-muted-foreground">
                      {text("原币约 ", "Devise d’origine env. ")}
                      {formatMoney(
                        originalMonthlyRent.amount,
                        originalMonthlyRent.currency,
                        locale,
                      )}
                      /{text("月", "mois")}
                    </p>
                  ) : null}
                </Fact>
                <Fact label={text("租金已交至（登记）", "Loyer couvert jusqu’au (enregistré)")}>
                  {contract.paid_through_date || text("未登记", "Non renseigné")}
                </Fact>
                <Fact label={text("登记租期", "Période enregistrée")}>
                  {contract.start_date || text("起租待补", "Début à compléter")} → {endLabel}
                </Fact>
                {contract.actual_end_date ? (
                  <Fact label={text("实际结束", "Fin réelle")}>{contract.actual_end_date}</Fact>
                ) : null}
              </dl>
              <details className="mt-4 rounded-lg border border-border/70 px-3 py-2.5 text-sm">
                <summary className="cursor-pointer font-medium">
                  {text("租期与登记资料", "Période et informations enregistrées")}
                </summary>
                <dl className="mt-2 divide-y divide-border/60">
                  <Fact label={text("支付周期", "Règlement")}>{cycle}</Fact>
                  <Fact label={paymentDayLabel}>{paymentDayValue}</Fact>
                  <Fact label={text("登记押金", "Caution enregistrée")}>
                    {nativeLease(contract) && Number(contract.deposit_amount_xof) === 0
                      ? text("原币押金待核", "Caution en devise à vérifier")
                      : money(contract.deposit_amount_xof)}
                  </Fact>
                  <Fact label={text("押金登记状态", "Indicateur de caution")}>
                    {contract.deposit_received
                      ? text("标记已收，须核凭证", "Indiquée reçue, justificatif à vérifier")
                      : text("未标记实收", "Réception non indiquée")}
                  </Fact>
                  {contract.rent_free_days > 0 ? (
                    <Fact label={text("免租天数", "Jours de franchise")}>
                      {contract.rent_free_days}
                    </Fact>
                  ) : null}
                  <Fact label={text("记录编号", "Référence")}>
                    {contract.contract_no || text("未填写", "Non renseignée")}
                  </Fact>
                  <Fact label={text("签约人", "Signataire")}>
                    {contract.signer_name || text("未登记", "Non renseigné")}
                  </Fact>
                  <Fact label={text("合同附件", "Pièce jointe")}>
                    {contract.attachment_url
                      ? text("已有登记", "Référencée")
                      : text("未登记", "Non renseignée")}
                  </Fact>
                </dl>
                <p className="mt-3 text-xs leading-5 text-muted-foreground">
                  {text(
                    "登记已交至、押金标记不等于实收。租期到期不代表已搬离；未附纸质合同不影响查看已登记资料。",
                    "La couverture et l’indicateur de caution ne prouvent pas un encaissement. La fin prévue ne confirme pas un départ ; l’absence de bail papier ne masque pas les données enregistrées.",
                  )}
                </p>
              </details>
            </>
          ) : (
            <>
              <div className="flex items-center gap-2 text-xs font-semibold">
                <CalendarDays className="size-4 text-muted-foreground" aria-hidden="true" />
                {text("租约信息", "Conditions de location")}
              </div>
              <dl className="mt-2 divide-y divide-border/60">
                <Fact label={text("起租日期", "Début")}>
                  {contract.start_date || text("待确认", "À confirmer")}
                </Fact>
                <Fact label={text("预计到期", "Fin prévue")}>{endLabel}</Fact>
                {!rentalRecord && contract.expected_end_date >= "2099-01-01" ? (
                  <Fact label={text("原登记日期", "Date enregistrée")}>
                    {contract.expected_end_date}
                  </Fact>
                ) : null}
                {contract.actual_end_date ? (
                  <Fact label={text("实际结束", "Fin réelle")}>{contract.actual_end_date}</Fact>
                ) : null}
                <Fact label={text("月租金", "Loyer mensuel")}>
                  {leaseRentLabel(contract, locale)}
                  {originalMonthlyRent ? (
                    <p className="mt-1 text-xs font-normal text-muted-foreground">
                      {text("原币约 ", "Devise d’origine env. ")}
                      {formatMoney(
                        originalMonthlyRent.amount,
                        originalMonthlyRent.currency,
                        locale,
                      )}
                      /{text("月", "mois")}
                    </p>
                  ) : null}
                </Fact>
                <Fact label={text("支付周期", "Règlement")}>{cycle}</Fact>
                <Fact label={paymentDayLabel}>{paymentDayValue}</Fact>
                <Fact
                  label={
                    rentalRecord
                      ? text("租金已交至（登记）", "Loyer couvert jusqu’au (enregistré)")
                      : text("登记覆盖至", "Couverture enregistrée jusqu’au")
                  }
                >
                  {contract.paid_through_date || text("未登记", "Non renseigné")}
                </Fact>
                <Fact
                  label={
                    rentalRecord
                      ? text("登记押金", "Caution enregistrée")
                      : text("约定押金", "Caution contractuelle")
                  }
                >
                  {rentalRecord &&
                  nativeLease(contract) &&
                  Number(contract.deposit_amount_xof) === 0
                    ? text("原币押金待核", "Caution en devise à vérifier")
                    : money(contract.deposit_amount_xof)}
                </Fact>
                <Fact label={text("押金登记状态", "Indicateur de caution")}>
                  {contract.deposit_received
                    ? text("标记已收，须核凭证", "Indiquée reçue, justificatif à vérifier")
                    : text("未标记实收", "Réception non indiquée")}
                </Fact>
                {contract.rent_free_days > 0 ? (
                  <Fact label={text("免租天数", "Jours de franchise")}>
                    {contract.rent_free_days}
                  </Fact>
                ) : null}
                {!rentalRecord && contract.signer_name ? (
                  <Fact label={text("签约人", "Signataire")}>{contract.signer_name}</Fact>
                ) : null}
              </dl>
              <p className="mt-3 rounded-lg bg-muted/45 px-3 py-2.5 text-xs leading-5 text-muted-foreground">
                {text(
                  "合同到期不等于已退租；约定押金不等于实收或可退金额。登记覆盖日不等于当前欠款；实收核销与覆盖确认分别核对。",
                  "La fin prévue ne confirme pas une sortie. La caution prévue n’est ni un encaissement ni un montant remboursable. La couverture enregistrée ne prouve pas un impayé actuel ; encaissement et couverture sont distincts.",
                )}
              </p>
            </>
          )
        ) : null}
        {tab === "finance" ? (
          <>
            {!rentalRecord && financeTools ? (
              <div
                className="mb-4 flex flex-wrap gap-2"
                aria-label={text("账务办理", "Opérations financières")}
              >
                {financeTools}
              </div>
            ) : null}
            <div className="rounded-xl border border-border/75 bg-muted/20 p-3.5">
              <p className="text-xs text-muted-foreground">
                {text("已核应收 · 当前未收", "Créances vérifiées · Solde actuel")}
              </p>
              <p
                className={cn(
                  "mt-2 break-words text-xl font-semibold tabular-nums",
                  receivablesKnown && financialSummary!.outstanding > 0
                    ? "text-amber-700 dark:text-amber-300"
                    : "text-foreground",
                )}
              >
                {receivablesKnown ? money(financialSummary!.outstanding) : "—"}
              </p>
              <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                {receivablesKnown
                  ? text(
                      `已纳管 ${financialSummary!.count} 笔应收；不含待核历史。`,
                      `${financialSummary!.count} créances suivies, hors historique à vérifier.`,
                    )
                  : text(
                      "未有已核应收，不代表没有欠款。",
                      "Aucune créance vérifiée ne signifie pas aucune dette.",
                    )}
              </p>
            </div>
            <dl className="mt-2 divide-y divide-border/60">
              <Fact label={text("其中已逾期", "Dont en retard")}>
                {receivablesKnown ? money(financialSummary!.overdue) : "—"}
              </Fact>
              <Fact label={text("最早未结到期", "Première échéance ouverte")}>
                {receivablesKnown && financialSummary!.nextDue ? financialSummary!.nextDue : "—"}
              </Fact>
              <Fact label={text("应收已核销", "Créances rapprochées")}>
                {receivablesKnown ? money(financialSummary!.paid) : "—"}
              </Fact>
              <Fact label={text("已录经营收款", "Encaissements enregistrés")}>
                {hasIncome ? money(cash.income) : noCash}
              </Fact>
              <Fact label={text("已录经营支出", "Décaissements enregistrés")}>
                {hasExpense ? money(cash.expense) : noCash}
              </Fact>
              <Fact label={text("经营现金净额", "Flux de caisse net")}>
                {hasIncome || hasExpense ? money(cash.net) : noCash}
              </Fact>
            </dl>
            <p className="mt-2 text-xs leading-5 text-muted-foreground">
              {text(
                "应收核销与现金收款是不同口径；非现金抵扣不计入经营收款。",
                "Le rapprochement des créances est distinct des encaissements. Les compensations ne sont pas du cash.",
              )}
            </p>
            <div className="mt-4 border-t pt-3">
              <h3 className="text-xs font-semibold">
                {text("押金独立核对", "Caution · Suivi distinct")}
              </h3>
              <dl className="mt-1 divide-y divide-border/60">
                <Fact label={text("已录押金实收", "Caution encaissée")}>
                  {hasDepositIn ? money(cash.depositIn) : noCash}
                </Fact>
                <Fact label={text("已录押金实退", "Caution remboursée")}>
                  {hasDepositOut ? money(cash.depositOut) : noCash}
                </Fact>
              </dl>
              <p className="text-xs leading-5 text-muted-foreground">
                {text(
                  "不计入经营收入；可退金额需在退租结算中核实扣减与原始凭证。",
                  "Hors recettes d’exploitation. Le remboursement nécessite de vérifier les retenues et les justificatifs lors de la sortie.",
                )}
              </p>
              {depositNeedsReview ? (
                <p className="mt-2 text-xs leading-5 text-amber-700 dark:text-amber-300">
                  {text(
                    "押金标记与已录收退记录存在待核差异，请核对后办理。",
                    "Écart à vérifier entre l’indicateur de caution et les écritures enregistrées.",
                  )}
                </p>
              ) : null}
            </div>
            {cash.excludedCount > 0 || cash.nonCashCount > 0 ? (
              <p className="mt-3 rounded-lg bg-amber-50 px-3 py-2.5 text-xs leading-5 text-amber-800 dark:bg-amber-950/25 dark:text-amber-300">
                {text(
                  `${cash.excludedCount} 笔待核记录未计入现金汇总；${cash.nonCashCount} 笔非现金变动。`,
                  `${cash.excludedCount} écritures à vérifier exclues du cash ; ${cash.nonCashCount} mouvements hors caisse.`,
                )}
              </p>
            ) : null}
          </>
        ) : null}
        {tab === "records" || (rentalRecord && tab === "finance") ? (
          <>
            {rentalRecord ? (
              <h3 className="mb-2 mt-5 border-t pt-4 text-sm font-semibold">
                {text("收付款流水", "Écritures de paiement")}
              </h3>
            ) : null}
            <p className="mb-3 text-xs leading-5 text-muted-foreground">
              {rentalRecord
                ? text(
                    "以下为这次租赁的已登记收付款。",
                    "Paiements enregistrés pour cette location.",
                  )
                : text(
                    "本合同完整财务记录，不等于完整操作审计；操作身份以审计日志为准。",
                    "Toutes les écritures financières du contrat, pas un journal d’audit complet. L’identité de l’opérateur se vérifie dans l’audit.",
                  )}
            </p>
            {orderedPayments.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {text("暂无财务记录", "Aucune écriture financière")}
              </p>
            ) : (
              <ol className="divide-y divide-border/60">
                {orderedPayments.map((payment) => {
                  const allocation = readCimacContractAllocation(
                    payment,
                    contract.id,
                    contract.customer_id,
                  );
                  const line = classifyContractCashPayment(payment);
                  const original = getRecordedOriginalPayment(payment);
                  const display = paymentDisplay(payment, locale);
                  const config = getLeaseFinancialConfigBySourceType(payment.source_type);
                  const label = allocation
                    ? allocation.adjustmentKind === "refund"
                      ? text(
                          "客户总账 · 本合同实际退款",
                          "Compte client · remboursement réel de ce contrat",
                        )
                      : allocation.adjustmentKind === "reversal"
                        ? text(
                            "客户总账 · 本合同错误收款冲正（非现金）",
                            "Compte client · contrepassation d’erreur (hors caisse)",
                          )
                        : text("客户总账 · 本合同分配", "Compte client · part de ce contrat")
                    : config
                      ? text(config.labelZh, config.labelFr)
                      : payment.source_type === "lease_deposit_deduction"
                        ? text("押金扣款", "Retenue sur dépôt")
                        : payment.source_type === "lease_rent_refund"
                          ? text("租金退款", "Remboursement de loyer")
                          : (categories[payment.source_type as keyof typeof categories] ??
                            text("其他财务记录", "Autre écriture"));
                  const sign =
                    allocation?.adjustmentKind ||
                    line.kind === "expense" ||
                    line.kind === "deposit_out"
                      ? "−"
                      : line.kind === "income" || line.kind === "deposit_in"
                        ? "+"
                        : "";
                  return (
                    <li key={payment.id} className="py-3 first:pt-0">
                      <div className="flex items-start justify-between gap-3 text-xs">
                        <p className="min-w-0 break-words font-medium">{label}</p>
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {payment.payment_date}
                        </span>
                      </div>
                      <p className="mt-1.5 text-sm font-semibold tabular-nums">
                        {sign}
                        {allocation
                          ? money(Math.abs(Number(allocation.amount)))
                          : original
                            ? formatMoney(original.amount, original.currency, locale)
                            : display.primary}
                      </p>
                      {allocation ? (
                        <p className="mt-1 text-xs leading-5 text-muted-foreground">
                          {allocation.adjustmentKind
                            ? text(
                                allocation.adjustmentKind === "refund"
                                  ? "仅登记本合同已实际退回的份额，恢复相应应收，不自动免除合同义务。"
                                  : "仅纠正本合同原错误收款份额，恢复相应应收；非实际退款。",
                                allocation.adjustmentKind === "refund"
                                  ? "Seule la part réellement remboursée de ce contrat est enregistrée. Créances rétablies, sans remise des obligations."
                                  : "Seule la part erronée de ce contrat est contrepassée. Créances rétablies, sans remboursement réel.",
                              )
                            : text(
                                "仅计入本合同已核销份额；同一原始收据可能覆盖多份合同，不复制整笔实收。",
                                "Seule la part imputée à ce contrat est comptée. Le reçu d’origine peut couvrir plusieurs contrats ; son total n’est pas dupliqué.",
                              )}
                          {` ${payment.receipt_no ?? payment.id}`}
                          {allocation.originalPaymentId && contract.customer_id ? (
                            <>
                              {" "}
                              <Link
                                href={
                                  workArea === "cimac"
                                    ? `${locale === "fr" ? "/fr" : ""}/cimac/customers/${encodeURIComponent(contract.customer_id)}?tab=account&accountTab=receipts#cimac-payment-${allocation.originalPaymentId}`
                                    : `${locale === "fr" ? "/fr" : ""}/finance?view=customers&customerId=${encodeURIComponent(contract.customer_id)}&tab=receipts#cimac-payment-${allocation.originalPaymentId}`
                                }
                                className="text-blue-700 hover:underline dark:text-blue-300"
                              >
                                {text(
                                  "查看原收款及校正链",
                                  "Voir le reçu d’origine et ses corrections",
                                )}{" "}
                                ↗
                              </Link>
                            </>
                          ) : null}
                        </p>
                      ) : null}
                      {line.kind === "excluded" ? (
                        <p className="mt-1 text-xs leading-5 text-muted-foreground">
                          {payment.native_settlement
                            ? display.secondary
                            : line.reason === "non_cash_offset"
                              ? text("非现金抵扣，不计入现金", "Compensation hors caisse")
                              : text("待核对，不计入现金", "À vérifier, exclu du cash")}
                        </p>
                      ) : display.secondary || original ? (
                        <p className="mt-1 text-xs text-muted-foreground">
                          {text("折合 ", "Équiv. ")}
                          {money(line.amountXof)}
                        </p>
                      ) : null}
                      <p className="mt-1 break-words text-xs leading-5 text-muted-foreground">
                        {allocation?.adjustmentKind
                          ? text("录入账号", "Opérateur")
                          : text("实收人", "Encaisseur")}
                        :{" "}
                        {(allocation?.adjustmentKind
                          ? payment.recorded_by
                          : payment.actual_collector) || text("待核对", "À vérifier")}
                        {payment.receipt_no ? ` · ${payment.receipt_no}` : ""}
                      </p>
                    </li>
                  );
                })}
              </ol>
            )}
            <p className="mt-3 text-xs text-muted-foreground">
              {text(
                `共 ${orderedPayments.length} 笔财务记录`,
                `${orderedPayments.length} écritures financières`,
              )}
            </p>
          </>
        ) : null}
      </div>

      <div className={cn("border-t bg-muted/15 p-4", rentalRecord ? "space-y-3" : "space-y-2")}>
        {rentalRecord && operationError ? (
          <p role="alert" className="text-sm text-red-700">
            {operationError}
          </p>
        ) : null}
        {rentalRecord ? (
          <>
            <details className="rounded-lg border border-border/70 px-3 py-2.5 text-sm">
              <summary className="cursor-pointer font-medium">
                {text("更多操作", "Autres opérations")}
              </summary>
              <fieldset disabled={busy} className="mt-3 grid gap-2">
                {collectionAction}
                {permittedActions}
                {financeTools}
                {printAction}
              </fieldset>
            </details>
          </>
        ) : (
          <>
            {collectionAction}
            <section aria-label={text("建议下一步", "Prochaine étape suggérée")} className="pb-2">
              <h3 className="text-[11px] font-medium text-muted-foreground">
                {text("建议下一步", "Prochaine étape suggérée")}
              </h3>
              <p className="mt-1.5 text-[13px] font-medium leading-5">{suggestion.title}</p>
              <p className="mt-1 text-xs leading-5 text-muted-foreground">{suggestion.detail}</p>
            </section>
            {operationError ? (
              <p role="alert" className="text-xs text-red-700">
                {operationError}
              </p>
            ) : null}
            {permittedActions}
            {printAction}
          </>
        )}
      </div>
    </aside>
  );
}
