import { isNonCashLedgerCategory } from "@/lib/display-labels";
import type { NativeCurrencySummary } from "@/lib/native-money";
export type FinanceKind = "ledger" | "receivables";
export type FinanceFilters = Record<string, string>;
export interface FinanceReadResult {
  kind: FinanceKind;
  page: number;
  pageSize: number;
  total: number;
  summary: Record<string, number>;
  nativeSummary?: NativeCurrencySummary[];
  rows: Array<Record<string, string | number | null>>;
}

/** Reject obsolete scopes before applying the default SACSI project to a page or export. */
export function assertFinanceScopeParams(params: Record<string, string | string[] | undefined>) {
  if (
    ["project", "building", "unit", "contract", "customerId", "workArea"].some(
      (key) => params[key] !== undefined,
    ) ||
    (typeof params.projectId === "string" && !params.projectId.trim()) ||
    params.view === "customers" ||
    Array.isArray(params.view) ||
    Array.isArray(params.returnTo) ||
    /^\/(?:fr\/)?cimac(?:\/|\?|$)/i.test(params.returnTo ?? "")
  )
    throw new Error("Invalid finance scope");
}

export function parseFinanceRead(params: Record<string, string | string[] | undefined>) {
  assertFinanceScopeParams(params);
  const one = (key: string) => {
    const value = params[key];
    if (Array.isArray(value)) throw new Error("Duplicate finance filter");
    return value?.trim() ?? "";
  };
  const kind = one("kind") || "ledger";
  if (kind !== "ledger" && kind !== "receivables") throw new Error("Invalid finance kind");
  const page = Number(one("page") || "1");
  if (!Number.isInteger(page) || page < 1 || page > 2_000_000)
    throw new Error("Invalid finance page");
  const filters: FinanceFilters = {};
  for (const key of [
    "dateFrom",
    "dateTo",
    "buildingId",
    "projectId",
    "outstandingOnly",
    "direction",
    "category",
    "status",
    "management",
    "search",
  ]) {
    const value = one(key);
    if (value.length > 150) throw new Error("Finance filter too long");
    if (value) filters[key] = value;
  }
  if (kind === "ledger") {
    delete filters.outstandingOnly;
    delete filters.status;
    delete filters.management;
  } else {
    delete filters.direction;
  }
  for (const key of ["dateFrom", "dateTo"]) {
    const value = filters[key];
    if (
      value &&
      (!/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value)
    ) {
      throw new Error("Invalid finance date");
    }
  }
  if (filters.dateFrom && filters.dateTo && filters.dateFrom > filters.dateTo)
    throw new Error("Invalid date range");
  if (
    filters.buildingId &&
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(filters.buildingId)
  )
    throw new Error("Invalid building");
  if (
    filters.projectId &&
    !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(filters.projectId)
  )
    throw new Error("Invalid project");
  if (filters.outstandingOnly && !["true", "false"].includes(filters.outstandingOnly))
    throw new Error("Invalid outstanding filter");
  if (
    filters.direction &&
    !["income", "expense", "liability_in", "liability_out"].includes(filters.direction)
  )
    throw new Error("Invalid direction");
  if (
    filters.status &&
    !["pending", "partial", "paid", "overdue", "cancelled"].includes(filters.status)
  )
    throw new Error("Invalid status");
  if (
    filters.management &&
    !["managed", "historical_pending", "excluded", "all"].includes(filters.management)
  )
    throw new Error("Invalid management filter");
  return { kind: kind as FinanceKind, page, filters };
}

export function financeCsv(result: FinanceReadResult) {
  const columns =
    result.kind === "ledger"
      ? [
          "entry_date",
          "building_label",
          "unit_label",
          "direction",
          "category",
          "amount_xof",
          "description",
          "id",
        ]
      : [
          "due_date",
          "building_label",
          "unit_label",
          "category",
          "title",
          "amount_xof",
          "paid_amount_xof",
          "status",
          "id",
        ];
  columns.push("currency", "amount_native");
  if (result.kind === "receivables") columns.push("paid_amount_native");
  const cell = (value: string | number | null | undefined) => {
    const text = String(value ?? "");
    const safe = typeof value === "string" && /^[\s]*[=+@-]/.test(text) ? `'${text}` : text;
    return `"${safe.replaceAll('"', '""')}"`;
  };
  return (
    "\uFEFF" +
    [
      columns.join(","),
      ...result.rows.map((row) =>
        columns
          .map((key) =>
            cell(
              key === "direction" && isNonCashLedgerCategory(row.category) ? "non_cash" : row[key],
            ),
          )
          .join(","),
      ),
    ].join("\r\n")
  );
}
