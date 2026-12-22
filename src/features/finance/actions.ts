"use server";
import { createClient } from "@/lib/supabase/server";
import { canPostFinanceEntry } from "./finance-project-scope";
import { requireRole } from "@/lib/auth";
import type { LedgerEntryRow } from "@/types/database";
import type { CurrencyCode } from "@/types/domain";
import { submitFinanceOperation } from "./finance-operation-service";

export async function addLedgerEntry(input: {
  buildingId?: string;
  unitId?: string;
  paymentId?: string;
  entryDate: string;
  direction: "income" | "expense" | "liability_in" | "liability_out";
  category: string;
  amount: number;
  currency: CurrencyCode;
  exchangeRateToXof: number;
  description?: string;
  receiptNo?: string;
  requestId: string;
}) {
  await requireRole("admin", "finance");
  if (!(await canPostFinanceEntry(await createClient(), input)))
    return {
      success: false,
      rejected: true,
      error: "请核对 SACSI 楼栋、房间及原收款的归属和访问权限。",
    };
  const { requestId, ...payload } = input;
  return submitFinanceOperation<LedgerEntryRow>("manual_entry", payload, requestId);
}
