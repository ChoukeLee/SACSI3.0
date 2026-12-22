import "server-only";
import { unstable_rethrow } from "next/navigation";
import { getFinanceActualCash } from "@/features/finance/finance-actual-cash-server";
import { loadUnifiedLeaseCollections } from "@/features/leases/unified-lease-collections-page";
import type { Locale } from "@/lib/i18n";
import type { RentalPeriod } from "./rental-period";
import type { RentalHomeCash, RentalHomeCollections } from "./rental-first-dashboard";

export async function loadRentalFollowups({
  projectId,
  viewerId,
  locale,
}: {
  projectId: string;
  viewerId: string;
  locale: Locale;
}): Promise<RentalHomeCollections> {
  try {
    const { rows, unavailable } = await loadUnifiedLeaseCollections({
      locale,
      project: projectId,
      viewerId,
    });
    return { rows, unavailable };
  } catch (error) {
    unstable_rethrow(error);
    return { rows: [], unavailable: { apartments: true, operatingAssets: true } };
  }
}

export async function loadRentalCash(
  projectId: string,
  { dateFrom, dateTo }: RentalPeriod,
): Promise<RentalHomeCash | null> {
  try {
    const actual = await getFinanceActualCash({ projectId, dateFrom, dateTo, summaryOnly: true });
    return {
      rentIncomeXof: actual.rentIncomeXof,
      expenseXof: actual.expenseXof,
      unknownBookedCount: actual.unknownBookedCount,
      unverifiedLedgerCount: actual.unverifiedLedgerCount,
      costCoverageComplete: actual.costCoverageComplete,
      rentCount: actual.rentReceiptCount,
      expenseCount: actual.expenseReceiptCount,
      originals: actual.nativeTotals.map((row) => ({
        currency: row.currency,
        income: row.incoming,
        expense: row.outgoing,
      })),
    };
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
}
