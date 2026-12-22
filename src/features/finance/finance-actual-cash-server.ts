import "server-only";
import { cache } from "react";
import { requireRole } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { parseFinanceRead } from "./finance-read";
import { readCashSnapshot } from "./finance-actual-cash-snapshot";

export interface FinanceActualCashScope {
  projectId: string;
  dateFrom: string;
  dateTo: string;
  buildingId?: string;
}

const read = cache(
  async (
    projectId: string,
    dateFrom: string,
    dateTo: string,
    buildingId: string | undefined,
    summary: boolean,
  ) => {
    await requireRole("admin", "boss", "finance");
    parseFinanceRead({ projectId, dateFrom, dateTo, buildingId, kind: "ledger" });
    const client = await createClient();
    const { data, error } = await client.rpc("finance_actual_cash_evidence_rpc", {
      p_project_id: projectId,
      p_date_from: dateFrom,
      p_date_to: dateTo,
      p_building_id: buildingId ?? null,
      p_summary: summary,
    });
    if (error) {
      throw new Error(
        error.code === "42501" ? "ActualCashScopeUnavailable" : "ActualCashReadUnavailable",
      );
    }
    return readCashSnapshot(data, { projectId, dateFrom, dateTo, buildingId }, summary);
  },
);

/** Both modes use the same scoped snapshot. The home page needs totals only. */
export async function getFinanceActualCash({
  projectId,
  dateFrom,
  dateTo,
  buildingId,
  summaryOnly = false,
}: FinanceActualCashScope & { summaryOnly?: boolean }) {
  return (await read(projectId, dateFrom, dateTo, buildingId, summaryOnly)).cash;
}

/** Comparison always requires full evidence, never the dashboard rollup. */
export function getCashWithEvidence({
  projectId,
  dateFrom,
  dateTo,
  buildingId,
}: FinanceActualCashScope) {
  return read(projectId, dateFrom, dateTo, buildingId, false);
}
