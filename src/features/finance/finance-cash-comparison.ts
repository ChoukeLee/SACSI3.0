import { isNonCashLedgerCategory } from "@/lib/display-labels";
import { isLinkedDailyRefund } from "./finance-actual-cash-model";
import type { ActualCashEvidence, FinanceActualCashSnapshot } from "./finance-actual-cash-model";
import type { FinanceReadResult } from "./finance-read";

export const cashDirections = ["income", "expense", "liability_in", "liability_out"] as const;
type Direction = (typeof cashDirections)[number];
type Amounts = Record<Direction, number>;
interface CurrencyLine {
  currency: string;
  direction: Direction;
  journal: number;
  payments: number;
  operations: number;
  actual: number;
  difference: number;
}
type LedgerRow = FinanceReadResult["rows"][number];
export type ComparisonReason =
  | "matched"
  | "shifted"
  | "operating"
  | "noncash"
  | "reversed"
  | "unlinked"
  | "journalOnly"
  | "multipleBuildings"
  | "review"
  | "duplicate"
  | "pending"
  | "voided";

interface ComparisonLine {
  id: string;
  ledgerId: string | null;
  paymentId: string | null;
  assetId: string | null;
  asset: string;
  category: string;
  direction: Direction;
  cashDate: string | null;
  journalDate: string | null;
  reason: ComparisonReason;
  currency: string;
  amount: number;
  cashXof: number | null;
  journalXof: number | null;
  cashNative?: number;
  journalNative?: number;
}

export interface CashComparison {
  dateFrom: string;
  dateTo: string;
  projectId: string;
  journal: Amounts;
  payments: Amounts;
  operations: Amounts;
  actual: Amounts;
  difference: Amounts;
  native: CurrencyLine[];
  lines: ComparisonLine[];
}

function unavailable(): never {
  throw new Error("CashComparisonUnavailable");
}

// The same scope is required on both sides. Integer hundredths avoid showing
// a reconciliation difference caused by floating-point accumulation.
function cents(value: unknown) {
  if (typeof value !== "number" || !Number.isFinite(value)) unavailable();
  const result = Math.round(value * 100);
  if (!Number.isSafeInteger(result) || Math.abs(result / 100 - value) > 0.000001) unavailable();
  return result;
}

function amounts(fn: (key: Direction) => number): Amounts {
  return Object.fromEntries(cashDirections.map((key) => [key, fn(key)])) as Amounts;
}

function movement(value: unknown): Direction {
  if (!cashDirections.includes(value as Direction)) unavailable();
  return value as Direction;
}

function date(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(value)) &&
    new Date(value).toISOString().slice(0, 10) === value
  );
}

const postingFields = [
  "id",
  "entry_date",
  "amount_xof",
  "direction",
  "category",
  "payment_id",
  "amount_native",
  "currency",
  "building_id",
  "unit_id",
];

export function sameCashPosting(row: LedgerRow, posted?: LedgerRow) {
  return !!posted && postingFields.every((key) => (row[key] ?? null) === (posted[key] ?? null));
}

function currencyTotals() {
  const buckets = new Map<string, CurrencyLine>();
  function add(
    currency: string,
    direction: Direction,
    source: "payments" | "operations" | "journal",
    value: number,
  ) {
    if (currency !== "CNY" && currency !== "USD") unavailable();
    const key = currency + direction;
    const item = buckets.get(key) ?? {
      currency,
      direction,
      journal: 0,
      payments: 0,
      operations: 0,
      actual: 0,
      difference: 0,
    };
    item[source] = (cents(item[source]) + cents(value)) / 100;
    item.actual = (cents(item.payments) + cents(item.operations)) / 100;
    item.difference = (cents(item.actual) - cents(item.journal)) / 100;
    buckets.set(key, item);
  }
  function checked(summary: FinanceReadResult["nativeSummary"]) {
    if (summary) {
      for (const row of summary)
        for (const key of cashDirections) {
          if (cents(row[key]) !== cents(buckets.get(row.currency + key)?.journal ?? 0))
            unavailable();
        }
      for (const item of buckets.values()) {
        if (item.journal !== 0 && !summary.some((row) => row.currency === item.currency))
          unavailable();
      }
    }
    return Array.from(buckets.values());
  }
  return { add, checked };
}

// A single receipt can carry rent, charges and a liability. Match each actual
// component by its ledger ID, never by label, date, amount or the first row.
export function compareCashAndLedger(
  cash: FinanceActualCashSnapshot,
  evidence: ActualCashEvidence,
  journal: FinanceReadResult,
  buildingId?: string,
): CashComparison {
  const { dateFrom, dateTo, projectId } = cash;
  const currencies = currencyTotals();
  if (
    projectId !== evidence.projectId ||
    dateFrom !== evidence.dateFrom ||
    dateTo !== evidence.dateTo ||
    (evidence.operations && projectId !== evidence.operations.projectId) ||
    journal.kind !== "ledger" ||
    journal.total !== journal.rows.length ||
    journal.total > 20_000
  )
    unavailable();
  const inPeriod = (value: unknown): value is string =>
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    value >= dateFrom &&
    value <= dateTo;
  const inJournal = new Map<string, LedgerRow>();
  const source = new Map<string, LedgerRow>();
  for (const row of journal.rows) {
    if (
      typeof row.id !== "string" ||
      !row.id ||
      inJournal.has(row.id) ||
      !inPeriod(row.entry_date) ||
      (buildingId && row.building_id && buildingId !== row.building_id)
    )
      unavailable();
    inJournal.set(row.id, row);
    source.set(row.id, row);
  }
  const paymentLedger = new Set<string>();
  for (const row of evidence.ledger) {
    // The full cross-building bundle may be loaded for validation. Never expose
    // the other building's parts in a single-building comparison.
    if (buildingId && row.effective_building_id !== buildingId) continue;
    if (typeof row.id !== "string" || !row.id || paymentLedger.has(row.id)) unavailable();
    const posted = inJournal.get(row.id);
    if (!!posted !== inPeriod(row.entry_date) || (posted && !sameCashPosting(row, posted)))
      unavailable();
    paymentLedger.add(row.id);
    source.set(row.id, row);
  }
  const accepted = new Map(cash.rows.map((row) => [row.id, row]));
  const payments = new Map(evidence.payments.map((row) => [row.id, row]));
  const reversed = new Set(evidence.reversedPaymentIds);
  for (const row of evidence.payments)
    if (row.reversal_of_payment_id && !isLinkedDailyRefund(row))
      reversed.add(row.reversal_of_payment_id);
  const multiple = new Set(evidence.ambiguousPaymentIds);
  const lines: ComparisonLine[] = [];
  const countedLedger = new Set<string>();
  const allocatedCents = new Map<string, number>();
  for (const [id, row] of source) {
    if (!date(row.entry_date) || typeof row.category !== "string") unavailable();
    const paymentId = typeof row.payment_id === "string" ? row.payment_id : null;
    const payment = paymentId ? payments.get(paymentId) : undefined;
    const receipt =
      paymentId && paymentLedger.has(id) ? accepted.get(`payment:${paymentId}`) : undefined;
    const excluded = isNonCashLedgerCategory(row.category);
    const inCash = !!receipt && !excluded;
    if (receipt) countedLedger.add(id);
    let reason: ComparisonReason;
    if (
      excluded ||
      payment?.payment_method === "offset" ||
      payment?.source_type === "lease_deposit_deduction"
    )
      reason = "noncash";
    else if (!paymentId) reason = "unlinked";
    else if (multiple.has(paymentId)) reason = "multipleBuildings";
    else if (
      reversed.has(paymentId) ||
      (payment?.reversal_of_payment_id && !isLinkedDailyRefund(payment)) ||
      payment?.request_kind?.includes("reversal")
    )
      reason = "reversed";
    else if (inCash) reason = inJournal.has(id) ? "matched" : "shifted";
    else reason = !paymentLedger.has(id) ? "journalOnly" : "review";
    const booked = cents(row.amount_xof) / 100;
    const native = row.amount_native != null;
    if (native && ((row.currency !== "CNY" && row.currency !== "USD") || booked !== 0))
      unavailable();
    const direction = movement(row.direction);
    const amount = native ? cents(row.amount_native) / 100 : booked;
    if (inCash) {
      if (
        !payment ||
        native !== (receipt.bookedAmountXof === null) ||
        (row.currency ?? "XOF") !== (native ? receipt.currency : "XOF")
      )
        unavailable();
      allocatedCents.set(payment.id, (allocatedCents.get(payment.id) ?? 0) + cents(amount));
    }
    if (native) {
      if (inCash) currencies.add(String(row.currency), direction, "payments", amount);
      if (inJournal.has(id) && !excluded)
        currencies.add(String(row.currency), direction, "journal", amount);
    }
    lines.push({
      id: `ledger:${id}`,
      ledgerId: id,
      paymentId,
      assetId: null,
      asset: [row.building_label, row.unit_label].filter(Boolean).join(" · "),
      category: row.category,
      direction,
      cashDate: payment?.payment_date ?? null,
      journalDate: row.entry_date,
      reason,
      currency: native ? String(row.currency) : "XOF",
      amount,
      cashXof: inCash && receipt.bookedAmountXof !== null ? booked : null,
      journalXof: inJournal.has(id) && !excluded && !native ? booked : null,
      ...(native && inCash ? { cashNative: amount } : {}),
      ...(native && inJournal.has(id) && !excluded ? { journalNative: amount } : {}),
    });
  }
  // The two sides must agree per receipt. Journal totals alone cannot prove
  // the original currency amount, especially when every XOF slot is zero.
  for (const receipt of cash.rows) {
    if (!receipt.paymentId) continue;
    const payment = payments.get(receipt.paymentId);
    if (
      !payment ||
      payment.currency !== receipt.currency ||
      cents(receipt.dailyRefund ? -payment.amount : payment.amount) !==
        cents(receipt.amountNative) ||
      allocatedCents.get(payment.id) !== cents(receipt.bookedAmountXof ?? receipt.amountNative)
    )
      unavailable();
  }
  const links = new Map(evidence.operationLinks?.map((link) => [link.id, link]));
  const assets = new Map(evidence.operations?.assets.map((asset) => [asset.id, asset]));
  for (const entry of evidence.operations?.entries ?? []) {
    if (!inPeriod(entry.cashDate)) continue;
    const asset = assets.get(entry.assetId);
    if (!asset || asset.projectId !== projectId) unavailable();
    const id = `operation:${entry.id}`,
      link = links.get(entry.id);
    const receipt = accepted.get(id);
    const duplicate =
      (link?.payment_id && accepted.has(`payment:${link.payment_id}`)) ||
      (link?.ledger_entry_id && countedLedger.has(link.ledger_entry_id));
    const reason =
      entry.status !== "verified"
        ? entry.status
        : receipt
          ? "operating"
          : duplicate
            ? "duplicate"
            : "review";
    const direction =
      entry.kind === "deposit_in"
        ? "liability_in"
        : entry.kind === "deposit_out"
          ? "liability_out"
          : entry.kind;
    if (receipt?.bookedAmountXof === null)
      currencies.add(entry.currency, direction, "operations", entry.amountNative);
    lines.push({
      id,
      ledgerId: link?.ledger_entry_id ?? null,
      paymentId: link?.payment_id ?? null,
      assetId: entry.assetId,
      asset: asset.displayName,
      category: entry.category === "rent" ? "lease_rent" : (entry.category ?? "other"),
      direction,
      cashDate: entry.cashDate,
      journalDate: null,
      reason,
      currency: entry.currency,
      amount: cents(entry.amountNative) / 100,
      cashXof: receipt?.bookedAmountXof ?? null,
      journalXof: null,
      ...(receipt?.bookedAmountXof === null ? { cashNative: entry.amountNative } : {}),
    });
  }
  const totals = {
    income: cash.incomeXof,
    expense: cash.expenseXof,
    liability_in: cash.depositInXof,
    liability_out: cash.depositOutXof,
  };
  const ledgerCents = amounts(() => 0),
    paymentCents = amounts(() => 0),
    operationCents = amounts(() => 0);
  for (const line of lines) {
    const destination = line.assetId ? operationCents : paymentCents;
    destination[line.direction] += cents(line.cashXof ?? 0);
    ledgerCents[line.direction] += cents(line.journalXof ?? 0);
  }
  for (const key of cashDirections) {
    if (
      ledgerCents[key] !== cents(journal.summary[key]) ||
      operationCents[key] + paymentCents[key] !== cents(totals[key])
    )
      unavailable();
  }
  return {
    dateFrom,
    dateTo,
    projectId,
    journal: amounts((key) => ledgerCents[key] / 100),
    actual: totals,
    payments: amounts((key) => paymentCents[key] / 100),
    operations: amounts((key) => operationCents[key] / 100),
    difference: amounts((key) => (cents(totals[key]) - ledgerCents[key]) / 100),
    native: currencies.checked(journal.nativeSummary),
    lines: lines.sort(
      (a, b) =>
        (b.cashDate ?? b.journalDate ?? "").localeCompare(a.cashDate ?? a.journalDate ?? "") ||
        a.id.localeCompare(b.id),
    ),
  };
}
