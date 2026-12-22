import "server-only";
import { redirect, notFound } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { FinanceWorkbench } from "./finance-workbench";
import { decodeFinanceReconciliation, type FinanceReconciliation } from "./finance-workbench-model";
import { parseFinanceRead } from "./finance-read";

/** Preserves the existing global check as an explicitly company-wide tool. */
export async function CompanyReconciliationPage({
  locale,
  page = "1",
}: {
  locale: "zh" | "fr";
  page?: string | string[];
}) {
  const user = await getCurrentUser();
  if (!user) redirect(locale === "fr" ? "/fr/login" : "/login");
  if (!["admin", "boss", "finance"].includes(user.role)) notFound();
  if (typeof page !== "string" || !/^[1-9]\d{0,5}$/.test(page)) notFound();
  const offset = (Number(page) - 1) * 100;
  const client = await createClient();
  let reconciliation: FinanceReconciliation;
  try {
    const { data, error } = offset
      ? await client.rpc("finance_reconciliation_page_rpc", { p_offset: offset })
      : await client.rpc("finance_reconciliation_rpc");
    if (error || !data) throw new Error("FinanceReconciliationUnavailable");
    reconciliation = decodeFinanceReconciliation(data);
    if ((reconciliation.offset ?? 0) !== offset)
      throw new Error("FinanceReconciliationUnavailable");
  } catch {
    reconciliation = { available: false, count: null, issues: [] };
  }
  return (
    <FinanceWorkbench
      scopeKey={`company-reconciliation:${user.id}:${offset}`}
      query={parseFinanceRead({})}
      mode="reconciliation"
      result={null}
      projects={[]}
      buildings={[]}
      reconciliation={reconciliation}
      locale={locale}
      canWrite={false}
      today={new Date().toISOString().slice(0, 10)}
      companyReconciliation
    />
  );
}
