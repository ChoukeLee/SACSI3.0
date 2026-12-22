import type { AssetOperationsData } from "@/features/asset-operations/asset-operations-model";
import { buildOperatingAssetDirectory } from "@/features/asset-operations/operating-asset-directory-model";
import type { FinanceActualCashScope } from "./finance-actual-cash-server";
import { buildFinanceActualCash, type ActualCashEvidence } from "./finance-actual-cash-model";

type CashSnapshot = Required<Omit<ActualCashEvidence, "operations">> & {
  buildingId: string | null;
  operations: AssetOperationsData;
  summary: boolean;
  income: number;
  rentIncome: number;
  rentCount: number;
};

function invalid(): never {
  throw new Error("ActualCashReadUnavailable");
}

function identities(rows: { id?: unknown }[]) {
  if (!Array.isArray(rows)) invalid();
  const ids = new Set<string>();
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !row.id || ids.has(row.id)) invalid();
    ids.add(row.id);
  }
  return ids;
}

function plus(a: number, b: number) {
  const amount = Math.round(a * 100) + Math.round(b * 100);
  if (!Number.isSafeInteger(amount)) invalid();
  return amount / 100;
}

/** Reject a wrong scope or a summary response in detailed views. Only simple
 * XOF income may be compacted, with asset copies excluded by identity in SQL. */
export function readCashSnapshot(value: unknown, scope: FinanceActualCashScope, summary: boolean) {
  const s = value as CashSnapshot;
  if (
    !s ||
    s.projectId !== scope.projectId ||
    s.buildingId !== (scope.buildingId ?? null) ||
    s.dateFrom !== scope.dateFrom ||
    s.dateTo !== scope.dateTo ||
    s.summary !== summary ||
    s.operations?.projectId !== scope.projectId ||
    ![s.income, s.rentIncome, s.rentCount].every((n) => Number.isSafeInteger(n) && n >= 0) ||
    s.income < s.rentIncome ||
    s.rentIncome < s.rentCount ||
    (s.rentIncome > 0 && !s.rentCount) ||
    (!summary && s.income !== 0) ||
    !Array.isArray(s.reversedPaymentIds) ||
    !Array.isArray(s.ambiguousPaymentIds)
  )
    invalid();
  identities(s.ledger);
  const payments = identities(s.payments);
  const ambiguous = new Set(s.ambiguousPaymentIds);
  if (s.ambiguousPaymentIds.some((id) => payments.has(id))) invalid();
  for (const row of s.ledger) {
    const multi = typeof row.payment_id === "string" && ambiguous.has(row.payment_id);
    if (row.payment_id != null && !multi && !payments.has(String(row.payment_id))) invalid();
    if (scope.buildingId && row.effective_building_id !== scope.buildingId && !multi) invalid();
  }
  const assets = identities(s.operations.assets);
  const entries = identities(s.operations.entries);
  const links = identities(s.operationLinks);
  if (
    entries.size !== links.size ||
    s.operations.assets.some((a) => a.projectId !== scope.projectId) ||
    s.operations.entries.some(
      (e) =>
        !assets.has(e.assetId) ||
        !links.has(e.id) ||
        !e.cashDate ||
        e.cashDate < scope.dateFrom ||
        e.cashDate > scope.dateTo,
    )
  )
    invalid();
  const operations = buildOperatingAssetDirectory(s.operations, {
    sacsiProjectId: scope.projectId,
    includeCanonical: true,
  });
  const evidence: ActualCashEvidence = {
    ...scope,
    operations,
    ledger: s.ledger,
    payments: s.payments,
    reversedPaymentIds: s.reversedPaymentIds,
    ambiguousPaymentIds: s.ambiguousPaymentIds,
    operationLinks: s.operationLinks,
  };
  const cash = buildFinanceActualCash(evidence);
  if (summary) {
    cash.rows = [];
    cash.incomeXof = plus(cash.incomeXof, s.income);
    cash.rentIncomeXof = plus(cash.rentIncomeXof, s.rentIncome);
    cash.rentReceiptCount += s.rentCount;
    if (s.income > 0) {
      const bucket = cash.nativeTotals.find((t) => t.currency === "XOF");
      if (bucket) bucket.incoming = plus(bucket.incoming, s.income);
      else cash.nativeTotals.push({ currency: "XOF", incoming: s.income, outgoing: 0 });
    }
  }
  return { cash, evidence: summary ? null : evidence };
}
