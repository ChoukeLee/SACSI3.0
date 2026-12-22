import { CompanyReconciliationPage } from "@/features/finance/company-reconciliation-page";
export const dynamic = "force-dynamic";
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<{ page?: string | string[] }>;
}) {
  return <CompanyReconciliationPage locale="zh" page={(await searchParams).page} />;
}
