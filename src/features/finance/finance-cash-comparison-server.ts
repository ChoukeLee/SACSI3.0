import "server-only";

import { unstable_rethrow } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { getCashWithEvidence, type FinanceActualCashScope } from "./finance-actual-cash-server";
import { compareCashAndLedger, sameCashPosting } from "./finance-cash-comparison";
import type { FinanceReadResult } from "./finance-read";

/** Never compare a paginated journal, a trend or a filtered subset with all receipts. */
async function fullJournal(scope: FinanceActualCashScope, reference?: FinanceReadResult) {
  if (reference && reference.total === reference.rows.length) return reference;
  if (reference && reference.total > 20_000) throw new Error("CashComparisonRangeTooLarge");
  const client = await createClient();
  const { projectId, buildingId, dateFrom, dateTo } = scope;
  const { data, error } = await client.rpc("finance_read_rpc", {
    p_kind: "ledger",
    p_page: 1,
    p_export: true,
    p_filters: { projectId, dateFrom, dateTo, ...(buildingId ? { buildingId } : {}) },
  });
  if (error || !data || !Array.isArray(data.rows) || !data.summary)
    throw new Error("CashJournalUnavailable");
  const journal = data as FinanceReadResult;
  if (reference) {
    const rows = new Map(journal.rows.map((row) => [row.id, row]));
    if (
      reference.total !== journal.total ||
      reference.rows.some((row) => !sameCashPosting(row, rows.get(row.id))) ||
      JSON.stringify(reference.nativeSummary ?? []) !==
        JSON.stringify(journal.nativeSummary ?? []) ||
      Object.keys(reference.summary).some((key) => journal.summary[key] !== reference.summary[key])
    )
      throw new Error("CashJournalChanged");
  }
  return journal;
}

/** getCashWithEvidence performs live role and SACSI project/building checks first.
 * Keep the normal cash view usable even if the journal snapshot cannot be matched. */
export async function loadCashComparison(
  scope: FinanceActualCashScope,
  reference?: FinanceReadResult,
) {
  const { cash, evidence } = await getCashWithEvidence(scope);
  try {
    if (
      !evidence ||
      evidence.projectId !== scope.projectId ||
      evidence.dateFrom !== scope.dateFrom ||
      evidence.dateTo !== scope.dateTo
    )
      throw new Error("CashEvidenceUnavailable");
    const journal = await fullJournal(scope, reference);
    return { cash, comparison: compareCashAndLedger(cash, evidence, journal, scope.buildingId) };
  } catch (error) {
    unstable_rethrow(error);
    return { cash, comparison: null };
  }
}
