import "server-only";

import { createClient } from "@/lib/supabase/server";
import type { Locale } from "@/lib/i18n";
import { statusDisplayLabel } from "@/lib/display-labels";
import type { QualityCategory, QualityIssue, QualitySeverity } from "./quality-types";
import type { DataSnapshot } from "./quality-service";
import type { AuditSnapshot } from "@/features/daily-rentals/daily-rental-audit";

export type QualitySources = DataSnapshot &
  Pick<AuditSnapshot, "cleaningTasks" | "ledgerEntries" | "auditLogs">;

type FindingRow = {
  issue_key: string;
  severity: QualitySeverity;
  category: QualityCategory;
  entity_type: string;
  entity_id: string | null;
  building_code: string | null;
  unit_no: string | null;
  title: string;
  detail: Record<string, unknown> | null;
  auto_fixable: boolean;
  detected_at: string;
};

const hrefByCategory: Record<QualityCategory, string> = {
  unit: "/units",
  customer: "/customers",
  daily_rental: "/daily-rentals",
  lease: "/leases",
  sale: "/sales",
  finance: "/finance",
  system: "/data-quality",
};

function textFor(row: FindingRow, locale: Locale) {
  const zh = locale === "zh";
  const detail = row.detail ?? {};
  const current = statusDisplayLabel(String(detail.current_status ?? "-"), locale);
  const expected = statusDisplayLabel(String(detail.expected_status ?? "-"), locale);
  const amount = Number(detail.amount_xof ?? detail.total_amount_xof ?? 0).toLocaleString(
    locale === "zh" ? "zh-CN" : "fr-FR",
  );
  const paid = Number(detail.paid_amount_xof ?? 0).toLocaleString();

  if (row.issue_key.startsWith("unit_status:")) {
    return {
      title: zh ? "房态与业务记录不一致" : "Statut du logement incohérent",
      description: zh
        ? `当前房态 ${current}，按有效合同/订单推导应为 ${expected}。`
        : `Statut actuel ${current}, statut attendu ${expected} selon les contrats et réservations actifs.`,
      action:
        detail.expected_status === "available"
          ? zh
            ? "核对是否缺少历史合同；确认后再改为空闲。"
            : "Vérifier les contrats historiques avant de rendre le logement disponible."
          : zh
            ? "以有效业务记录为准修正房态。"
            : "Aligner le statut sur les opérations actives.",
    };
  }
  if (row.issue_key.startsWith("receivable_status:")) {
    return {
      title: zh ? "逾期应收状态未同步" : "Créance échue non synchronisée",
      description: zh
        ? `应收 ${amount}，已核销 ${paid}，到期日已过。`
        : `Créance ${amount}, imputé ${paid}, échéance dépassée.`,
      action: zh ? "同步为逾期状态。" : "Passer le statut à en retard.",
    };
  }
  if (row.issue_key.startsWith("receivable_overpaid:")) {
    return {
      title: zh ? "核销金额大于应收" : "Montant imputé supérieur à la créance",
      description: zh ? `应收 ${amount}，已核销 ${paid}。` : `Créance ${amount}, imputé ${paid}.`,
      action: zh
        ? "核实是否重复收款；否则登记退款或客户余额。"
        : "Vérifier un doublon, sinon enregistrer un remboursement ou un avoir.",
    };
  }
  if (row.issue_key.startsWith("payment_missing_ledger:")) {
    return {
      title: zh ? "收款缺少总账记录" : "Paiement absent du grand livre",
      description: zh
        ? "收款已存在，但没有对应总账分录。"
        : "Le paiement existe sans écriture correspondante.",
      action: zh
        ? "待核收款方式与凭证。抵扣等非现金事项不得补作现金流入。"
        : "Vérifier la pièce et le mode. Ne pas inscrire une compensation en encaissement.",
    };
  }
  if (row.issue_key.startsWith("sale_missing_receivable:")) {
    return {
      title: zh ? "有效出售合同缺少应收" : "Vente active sans créance",
      description: zh
        ? "未找到有效应收记录，合同原币和金额待核。"
        : "Aucune créance active. Devise et montant d’origine à vérifier.",
      action: zh
        ? "待核原币合同、历史已付与剩余金额，勿按合同总额重复生成应收。"
        : "Vérifier la devise, les versements et le solde avant de créer une créance.",
    };
  }
  if (row.issue_key.startsWith("lease_sale_overlap:"))
    return {
      title: zh
        ? "同一房源同时存在有效长租和出售"
        : "Location et vente actives sur le même logement",
      description: zh
        ? "这可能是带租约出售或售后代管，也可能是合同状态未关闭。"
        : "Il peut s’agir d’une vente avec locataire ou d’un ancien contrat non clôturé.",
      action: zh
        ? "确认业务模式，并明确标记为带租约出售/售后代管。"
        : "Confirmer le modèle et le marquer explicitement.",
    };
  return {
    title: row.title || (zh ? "需要核查的数据异常" : "Anomalie à vérifier"),
    description: zh
      ? "检测到未归类的异常，需核对相关业务记录。"
      : "Anomalie non classée. Vérifier les opérations liées.",
    action: zh
      ? "请管理员核查，不自动修改历史记录。"
      : "Demander une vérification administrateur, sans modification automatique de l’historique.",
  };
}

export function mapDatabaseFinding(row: FindingRow, locale: Locale): QualityIssue {
  const copy = textFor(row, locale);
  const label = [row.building_code, row.unit_no].filter(Boolean).join(" · ") || row.entity_type;
  return {
    id: `db_${row.issue_key}`,
    severity: row.severity,
    category: row.category,
    title: copy.title,
    description: copy.description,
    entityType: row.entity_type,
    entityId: row.entity_id,
    entityLabel: label,
    relatedEntities: [],
    href: hrefByCategory[row.category],
    suggestedAction: copy.action,
    detectedAt: row.detected_at,
    status: "open",
    // Deterministic findings are repaired by the audited migration. Remaining
    // findings require a business decision and are deliberately not one-click.
    fixable: false,
  };
}

async function readQualitySnapshot(source = "findings") {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("database_quality_read_rpc", { p_source: source });
  return checkedRows(data, error, source);
}

function checkedRows(data: unknown, error: { code?: string } | null, source: string) {
  if (error) {
    console.error("QualitySourceUnavailable", {
      source,
      code: /^[A-Z0-9_]{1,40}$/.test(error.code ?? "") ? error.code : "UNKNOWN",
    });
    throw new Error("Failed to fetch database quality findings");
  }
  const snapshot = data as { rows?: unknown; total?: unknown } | null;
  if (
    !snapshot ||
    !Array.isArray(snapshot.rows) ||
    !Number.isSafeInteger(snapshot.total) ||
    snapshot.total !== snapshot.rows.length ||
    !snapshot.rows.every(
      (row) =>
        row &&
        typeof row === "object" &&
        (source === "findings"
          ? typeof row.issue_key === "string" &&
            typeof row.entity_type === "string" &&
            ["low", "medium", "high"].includes(row.severity) &&
            Object.hasOwn(hrefByCategory, row.category)
          : typeof row.id === "string"),
    )
  ) {
    console.error("QualitySourceUnavailable", { source, code: "INVALID_RESULT" });
    throw new Error("Incomplete database quality findings");
  }
  return snapshot.rows as Record<string, unknown>[];
}

export async function fetchDatabaseQualityIssues(locale: Locale): Promise<QualityIssue[]> {
  return ((await readQualitySnapshot()) as FindingRow[]).map((row) =>
    mapDatabaseFinding(row, locale),
  );
}

export async function fetchDatabaseQualitySnapshot(locale: Locale) {
  const client = await createClient();
  // Concurrent dashboard reads can exhaust the statement budget. Retry only
  // this read-only scan, never a repair or an individual source. Discard the
  // entire failed response so the page cannot combine two snapshots.
  const read = () => client.rpc("sacsi_quality_snapshot_rpc");
  let snapshot = await read();
  if (snapshot.error?.code === "57014" && snapshot.error.message?.includes("statement timeout")) {
    await new Promise((resolve) => {
      setTimeout(resolve, 350);
    });
    snapshot = await read();
  }
  const { data, error } = snapshot;
  const databaseIssues = (checkedRows(data?.findings, error, "findings") as FindingRow[]).map(
    (row) => mapDatabaseFinding(row, locale),
  );
  const keys: (keyof QualitySources)[] = [
    "units",
    "customers",
    "dailyBookings",
    "leaseContracts",
    "saleContracts",
    "saleSchedules",
    "receivables",
    "payments",
    "cleaningTasks",
    "ledgerEntries",
    "auditLogs",
  ];
  const sources: Partial<Record<keyof QualitySources, Record<string, unknown>[]>> = {};
  for (const key of keys) sources[key] = checkedRows(data?.[key], null, key);
  return { sources: sources as unknown as QualitySources, databaseIssues };
}
const supersededPrefixes = [
  "unit_avail_leased_",
  "unit_avail_daily_",
  "unit_status_mismatch_daily_",
  "daily_status_mismatch_",
  "lease_unit_status_",
  "sale_unit_status_",
  "unit_sold_no_contract_",
  "rec_unmarked_overdue_",
  "rec_overpaid_",
];

export function mergeDatabaseQualityIssues(
  legacyIssues: QualityIssue[],
  databaseIssues: QualityIssue[],
): QualityIssue[] {
  const remainingLegacy = legacyIssues.filter(
    (issue) => !supersededPrefixes.some((prefix) => issue.id.startsWith(prefix)),
  );
  return [...databaseIssues, ...remainingLegacy];
}
