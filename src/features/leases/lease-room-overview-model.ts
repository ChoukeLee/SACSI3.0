import type { CustomerRow, LeaseContractRow, ReceivableRow } from "@/types/database";
import type { CurrencyCode } from "@/types/domain";
import type { WorkspaceUnit } from "@/features/contracts/workspace-model";
import type { ContractReceivableSummary } from "@/features/contracts/contract-list-model";
import type { LeaseBuilding } from "./project-scope";
import { APARTMENT_RENT_PERIOD_REVIEW, leaseTenantDisplayName } from "./lease-display-model";
import {
  addAnchoredUtcMonths,
  addOneIsoDay,
  countStartedLeasePeriods,
  resolveLeaseAttention,
} from "./lease-receivable-summary";

export type LeaseRoomOccupancy =
  | "leased"
  | "scheduled"
  | "reserved"
  | "self_use"
  | "available"
  | "maintenance"
  | "locked"
  | "other_occupied"
  | "unknown"
  | "conflict";

export interface LeaseRoomAttention {
  kind: "overdue" | "upcoming" | "coverage";
  /** A recorded rent-coverage cutoff is a reminder, not an unpaid bill. */
  basis?: "paid_through";
  /** Apartment reminder timing is separate from the bill's payment date and balance. */
  rentReminder?: { paidThrough: string; days: number };
  billCategory?: "lease_rent" | "property_fee" | "mixed";
  dueDate: string;
  days: number | null;
  amount: number | null;
  currency?: CurrencyCode;
  amountIsEstimated: boolean;
}

export interface LeaseRoomOverviewRow {
  unit: WorkspaceUnit;
  building: LeaseBuilding | null;
  contract: LeaseContractRow | null;
  customer: CustomerRow | null;
  records: LeaseContractRow[];
  occupancy: LeaseRoomOccupancy;
  attention: LeaseRoomAttention | null;
  conflict: boolean;
  paidThrough: string | null;
  nextRentDue?: string;
  coverageReminder?: LeaseRoomAttention;
  reviewReasons: string[];
}

export function leaseRoomMatchesSearch(row: LeaseRoomOverviewRow, search: string) {
  const terms = search.trim().toLocaleLowerCase().split(/\s+/);
  const searchable = [
    row.unit.unit_no,
    row.unit.code,
    row.building?.display_name,
    row.building?.code,
    row.customer?.name,
    leaseTenantDisplayName(row.unit, row.customer?.name),
    row.contract?.contract_no,
  ]
    .join(" ")
    .toLocaleLowerCase();
  return terms.every((term) => searchable.includes(term));
}

export interface LeaseRoomOverviewInput {
  units: readonly WorkspaceUnit[];
  contracts: readonly LeaseContractRow[];
  customers: readonly CustomerRow[];
  buildings: readonly LeaseBuilding[];
  today: string;
  summaries?: Record<string, ContractReceivableSummary & { dueOutstanding?: number }>;
  attentionDue?: Record<string, string | null>;
  /** Complete scoped bills. Undefined means these detailed balances were not read. */
  receivables?: readonly ReceivableRow[];
}

/** Validate the additional, RLS-scoped bill read before it reaches the browser. */
export function decodeLeaseRoomReceivables(
  value: unknown,
  contracts: readonly LeaseContractRow[],
  units: readonly WorkspaceUnit[],
): ReceivableRow[] {
  if (!Array.isArray(value)) throw new Error("LeaseRoomBillsUnavailable");
  const records = new Map(contracts.map((record) => [record.id, record]));
  const assets = new Map(units.map((unit) => [unit.id, unit]));
  const seen = new Set<string>();
  return value.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      throw new Error("LeaseRoomBillsUnavailable");
    const row = raw as ReceivableRow;
    const record = records.get(row.source_id ?? "");
    const unit = record ? assets.get(record.unit_id) : undefined;
    if (
      typeof row.id !== "string" ||
      !/^[0-9a-f-]{36}$/i.test(row.id) ||
      seen.has(row.id) ||
      row.source_type !== "lease_contract" ||
      !record ||
      !unit ||
      (row.unit_id !== null && row.unit_id !== unit.id) ||
      (row.building_id !== null && row.building_id !== unit.building_id) ||
      (row.customer_id !== null && row.customer_id !== record.customer_id) ||
      !["XOF", "CNY", "USD"].includes(row.currency) ||
      !["pending", "partial", "paid", "overdue", "cancelled"].includes(row.status) ||
      !["managed", "historical_pending", "excluded"].includes(String(row.management_status)) ||
      typeof row.category !== "string" ||
      !date(row.due_date) ||
      money(row.amount_xof) === null ||
      money(row.paid_amount_xof) === null ||
      (row.amount_native != null && money(row.amount_native) === null) ||
      (row.paid_amount_native != null && money(row.paid_amount_native) === null)
    )
      throw new Error("LeaseRoomBillsUnavailable");
    seen.add(row.id);
    return row;
  });
}

function date(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    Number.isFinite(Date.parse(`${value}T00:00:00Z`)) &&
    new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value
  );
}

function isApartment(unit: WorkspaceUnit) {
  return unit.asset_subtype === "apartment" || (!unit.asset_subtype && unit.kind === "apartment");
}

/** Remind about current apartment coverage without creating or pricing a bill. */
export function resolveApartmentPaidThroughReminder(
  record: LeaseContractRow,
  unit: WorkspaceUnit,
  today: string,
): LeaseRoomAttention | null {
  const commencement = (record as LeaseContractRow & { commencement_state?: string })
    .commencement_state;
  if (
    !isApartment(unit) ||
    record.status !== "active" ||
    record.actual_end_date ||
    commencement === "not_started" ||
    commencement === "pending_project_opening" ||
    !date(today) ||
    !date(record.start_date) ||
    record.start_date > today ||
    !date(record.paid_through_date) ||
    record.paid_through_date < record.start_date
  )
    return null;
  const days =
    (Date.parse(`${record.paid_through_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
    86400000;
  if (days < 0 || days > 15) return null;
  return {
    kind: "upcoming",
    basis: "paid_through",
    dueDate: record.paid_through_date,
    days,
    amount: null,
    amountIsEstimated: false,
  };
}

function currentApartmentReminder(
  record: LeaseContractRow,
  unit: WorkspaceUnit,
  input: LeaseRoomOverviewInput,
  reviews: readonly string[],
) {
  const reminder = resolveApartmentPaidThroughReminder(record, unit, input.today);
  if (
    !reminder ||
    reviews.some(
      (reason) =>
        reason !== "registered_period_needs_review" &&
        reason !== "billing_data_conflict" &&
        reason !== APARTMENT_RENT_PERIOD_REVIEW,
    ) ||
    input.contracts.filter((other) => other.unit_id === unit.id && other.status === "active")
      .length !== 1
  )
    return null;
  return reminder;
}

function money(value: unknown): number | null {
  if (
    (typeof value !== "number" && typeof value !== "string") ||
    (typeof value === "string" && !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value))
  )
    return null;
  const amount = Number(value);
  const minor = Math.round(amount * 100);
  return Number.isFinite(amount) &&
    amount >= 0 &&
    Number.isSafeInteger(minor) &&
    Math.abs(minor / 100 - amount) < 0.0000001
    ? minor
    : null;
}

const rentCycleMonths = new Map([
  ["monthly", 1],
  ["two_months", 2],
  ["quarterly", 3],
  ["semiannual", 6],
  ["annual", 12],
]);

function fullApartmentRentPeriodEnd(record: LeaseContractRow, nextPeriod: string) {
  const months = rentCycleMonths.get(record.payment_cycle);
  if (!months || !date(record.start_date)) return undefined;
  const rentStart = new Date(`${record.start_date}T00:00:00Z`);
  rentStart.setUTCDate(rentStart.getUTCDate() + (record.rent_free_days ?? 0));
  if (nextPeriod < rentStart.toISOString().slice(0, 10)) return undefined;

  const contractDay = Number(record.start_date.slice(-2));
  const anchorDay =
    addAnchoredUtcMonths(nextPeriod, 0, contractDay) === nextPeriod ? contractDay : undefined;
  const end = new Date(`${addAnchoredUtcMonths(nextPeriod, months, anchorDay)}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() - 1);
  const periodEnd = end.toISOString().slice(0, 10);
  if (
    record.expected_end_confirmed === true &&
    (!date(record.expected_end_date) || record.expected_end_date < periodEnd)
  )
    return undefined;
  return periodEnd;
}

function apartmentRentBilling(
  record: LeaseContractRow,
  unit: WorkspaceUnit,
  input: LeaseRoomOverviewInput,
) {
  if (!isApartment(unit) || record.status !== "active" || record.actual_end_date) return null;
  const commencement = (record as LeaseContractRow & { commencement_state?: string })
    .commencement_state;
  const matching = (input.receivables ?? []).flatMap((row) => {
    if (
      row.source_type !== "lease_contract" ||
      row.source_id !== record.id ||
      row.category !== "lease_rent" ||
      row.management_status === "excluded" ||
      !["pending", "partial", "overdue", "paid"].includes(row.status) ||
      row.currency !== (record.rent_currency ?? "XOF") ||
      !date(row.due_date) ||
      (row.unit_id !== null && row.unit_id !== unit.id) ||
      (row.building_id !== null && row.building_id !== unit.building_id) ||
      (row.customer_id !== null && row.customer_id !== record.customer_id)
    )
      return [];
    const amount = money(nativeAmount(row));
    const paid = money(nativePaid(row));
    if (amount === null || amount === 0 || paid === null || (row.status === "paid" && paid < amount))
      return [];
    const period =
      date(row.service_period_start) &&
      date(row.service_period_end) &&
      row.service_period_start <= row.service_period_end
        ? { start: row.service_period_start, end: row.service_period_end }
        : null;
    return [{ row, open: paid < amount, period }];
  });
  let needsReview = matching.some(
    ({ row, open, period }) => open && !period && row.notes?.includes("【账期待核】"),
  );
  if (
    commencement === "not_started" ||
    commencement === "pending_project_opening" ||
    !date(record.paid_through_date)
  )
    return { needsReview, nextDue: undefined };
  const nextPeriod = addOneIsoDay(record.paid_through_date);
  const managed = matching.filter(({ row }) => (row.management_status ?? "managed") === "managed");
  const dated = managed
    .flatMap(({ row, open, period }) =>
      period && period.end >= nextPeriod ? [{ ...period, due: row.due_date, open }] : [],
    )
    .sort((a, b) => a.start.localeCompare(b.start) || a.due.localeCompare(b.due));
  const latestUndatedDue = managed
    .filter(({ open, period }) => open && !period)
    .map(({ row }) => row.due_date)
    .sort()
    .at(-1);
  if (
    input.buildings.some(
      (building) => building.id === unit.building_id && building.project?.code === "SACSI",
    )
  ) {
    // An open undated bill due after the boundary can make a gap uncertain.
    const expectedEnd = fullApartmentRentPeriodEnd(record, nextPeriod);
    let boundary = nextPeriod;
    for (const period of dated) {
      if (
        period.start < boundary ||
        (period.start > boundary && (!latestUndatedDue || latestUndatedDue < boundary)) ||
        (expectedEnd && period.start === nextPeriod && period.end !== expectedEnd)
      )
        needsReview = true;
      if (period.end >= boundary) boundary = addOneIsoDay(period.end);
    }
  }
  const nextDated = dated.find((period) => period.open);
  const nextUndated = managed
    .filter(
      ({ row, open }) =>
        open &&
        row.service_period_start == null &&
        row.service_period_end == null &&
        row.due_date >= nextPeriod,
    )
    .map(({ row }) => row.due_date)
    .sort()[0];
  return { needsReview, nextDue: nextDated?.due ?? nextUndated };
}

function billCategory(
  categories: Iterable<ReceivableRow["category"]>,
): LeaseRoomAttention["billCategory"] {
  const values = new Set(categories);
  if (values.size > 1) return "mixed";
  if (values.has("lease_rent")) return "lease_rent";
  if (values.has("property_fee")) return "property_fee";
  return undefined;
}

function withApartmentReminder<T extends LeaseRecordAttention>(
  attention: T | null,
  reminder: LeaseRoomAttention | null,
  hasBillingConflict: boolean,
): T | LeaseRoomAttention | null {
  if (!reminder) return attention;
  if (
    attention?.kind === "upcoming" &&
    (attention.billCategory === "lease_rent" || attention.billCategory === undefined)
  )
    return { ...attention, rentReminder: { paidThrough: reminder.dueDate, days: reminder.days! } };
  if (!attention || (attention.kind === "coverage" && !hasBillingConflict)) return reminder;
  return attention;
}

function coverage(record: LeaseContractRow, today: string): LeaseRoomAttention {
  return {
    kind: "coverage",
    dueDate: date(record.paid_through_date) ? record.paid_through_date : today,
    days: null,
    amount: null,
    amountIsEstimated: false,
  };
}

function noBillAttention(record: LeaseContractRow, today: string): LeaseRoomAttention | null {
  if (date(record.paid_through_date)) {
    const days =
      (Date.parse(`${record.paid_through_date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) /
      86400000;
    // A distant registered coverage date is displayed as a source fact. Silence
    // here does not certify payment, complete bill coverage or absence of debt.
    if (days > 15) return null;
  }
  return coverage(record, today);
}

type MonthlyRentAnchor = { currency: CurrencyCode; dueDate: string; additionalOverdue: number };

/** Project only missing cycles after a managed first-uncovered rent bill. Actual bills stay authoritative. */
function monthlyRentAnchor(
  record: LeaseContractRow,
  unit: WorkspaceUnit,
  { today, receivables, contracts }: LeaseRoomOverviewInput,
): MonthlyRentAnchor | null {
  const paidThrough = record.paid_through_date;
  const commencement = (record as LeaseContractRow & { commencement_state?: string })
    .commencement_state;
  if (
    record.status !== "active" ||
    record.payment_cycle !== "monthly" ||
    record.actual_end_date ||
    commencement === "not_started" ||
    !date(paidThrough) ||
    !date(record.start_date) ||
    record.start_date > paidThrough ||
    record.start_date > today ||
    contracts.some(
      (other) => other.id !== record.id && other.unit_id === unit.id && other.status === "active",
    )
  )
    return null;

  const firstUncovered = addOneIsoDay(paidThrough);
  const confirmedEnd = record.expected_end_confirmed === true ? record.expected_end_date : null;
  if (confirmedEnd !== null && (!date(confirmedEnd) || confirmedEnd < firstUncovered)) return null;

  const currency = record.rent_currency ?? "XOF";
  const monthlyRent = money(
    currency === "XOF" ? record.monthly_rent_xof : record.monthly_rent_amount,
  );
  if (!["XOF", "CNY", "USD"].includes(currency) || monthlyRent === null || monthlyRent <= 0)
    return null;

  const rentRows = (receivables ?? []).filter(
    (row) =>
      row.source_type === "lease_contract" &&
      row.source_id === record.id &&
      row.category === "lease_rent" &&
      !(row.status === "cancelled" && row.management_status === "excluded"),
  );
  const matching = rentRows.filter(
    (row) =>
      row.status !== "cancelled" &&
      (row.service_period_start === firstUncovered ||
        (row.service_period_start == null &&
          row.service_period_end == null &&
          row.due_date === firstUncovered)),
  );
  if (matching.length !== 1) return null;
  const [firstBill] = matching;
  const amount = money(nativeAmount(firstBill));
  const paid = money(nativePaid(firstBill));
  if (
    firstBill.management_status !== "managed" ||
    !["pending", "partial", "overdue"].includes(firstBill.status) ||
    firstBill.currency !== currency ||
    firstBill.unit_id !== unit.id ||
    firstBill.building_id !== unit.building_id ||
    firstBill.customer_id !== record.customer_id ||
    !date(firstBill.due_date) ||
    amount === null ||
    paid === null ||
    paid >= amount ||
    (firstBill.service_period_start == null && amount > monthlyRent) ||
    (firstBill.service_period_start != null &&
      (!date(firstBill.service_period_end) || firstBill.service_period_end < firstUncovered))
  )
    return null;

  const dueDate = firstBill.due_date;
  const anchor = { currency, dueDate, additionalOverdue: 0 };
  if (dueDate >= today) return anchor;

  const paymentDay = record.payment_day;
  const anchorDay =
    Number.isInteger(paymentDay) &&
    paymentDay >= 1 &&
    paymentDay <= 31 &&
    addAnchoredUtcMonths(dueDate, 0, paymentDay) === dueDate
      ? paymentDay
      : undefined;
  const started = countStartedLeasePeriods(dueDate, today, anchorDay);
  if (started < 2 || started > 600) return anchor;
  const dueDates = Array.from({ length: started }, (_, index) =>
    addAnchoredUtcMonths(dueDate, index, anchorDay),
  ).filter((due) => due < today);
  if (dueDates.length < 2) return anchor;

  const expectedDueDates = new Set(dueDates);
  const nextExpectedDue = addAnchoredUtcMonths(dueDate, dueDates.length, anchorDay);
  // A later legacy bill without a period cannot be assigned safely if it uses a different day.
  const hasAmbiguousBill = rentRows.some((row) => {
    if (row.service_period_start != null || row.service_period_end != null)
      return (
        !date(row.service_period_start) ||
        !date(row.service_period_end) ||
        row.service_period_end < row.service_period_start
      );
    if (!date(row.due_date)) return true;
    if (row.due_date <= dueDate || row.due_date >= nextExpectedDue) return false;
    const amount = money(nativeAmount(row));
    return (
      row.currency !== currency ||
      amount === null ||
      amount > monthlyRent ||
      !expectedDueDates.has(row.due_date)
    );
  });
  if (hasAmbiguousBill) return anchor;

  let missing = 0;
  for (let index = 1; index < dueDates.length; index++) {
    const serviceStart = addAnchoredUtcMonths(firstUncovered, index);
    const nextServiceStart = addAnchoredUtcMonths(firstUncovered, index + 1);
    if (confirmedEnd && nextServiceStart > addOneIsoDay(confirmedEnd)) break;
    const existing = rentRows.some((row) =>
      row.service_period_start && row.service_period_end
        ? row.service_period_start < nextServiceStart && row.service_period_end >= serviceStart
        : row.due_date === dueDates[index],
    );
    if (!existing) missing += 1;
  }
  const additionalOverdue = monthlyRent * missing;
  return Number.isSafeInteger(additionalOverdue) ? { ...anchor, additionalOverdue } : anchor;
}

function monthlyBillingAttention(
  record: LeaseContractRow,
  today: string,
  currency: CurrencyCode,
  balance: { outstanding: number; overdue: number; nextDue: string | null },
  anchor: MonthlyRentAnchor | null,
  reminder: LeaseRoomAttention | null,
): LeaseRoomAttention | null {
  const additional = anchor?.currency === currency ? anchor.additionalOverdue : 0;
  const additionalOverdue = Number.isSafeInteger(balance.outstanding + additional) ? additional : 0;
  let resolved = resolveLeaseAttention({
    today,
    paidThroughDate: record.paid_through_date ?? null,
    outstanding: (balance.outstanding + additionalOverdue) / 100,
    overdue: (balance.overdue + additionalOverdue) / 100,
    nextDue: balance.nextDue,
  });
  // A bill one day after coverage ends must not delay the 15-day coverage reminder.
  // Keep the bill's original date and amount; only the reminder clock uses coverage.
  if (
    !resolved &&
    reminder &&
    balance.outstanding > 0 &&
    balance.overdue === 0 &&
    date(balance.nextDue) &&
    balance.nextDue === addOneIsoDay(reminder.dueDate)
  )
    resolved = {
      kind: "upcoming",
      dueDate: balance.nextDue,
      days:
        (Date.parse(`${balance.nextDue}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86400000,
      amount: balance.outstanding / 100,
      amountIsEstimated: false,
    };
  if (
    resolved?.kind === "coverage" &&
    anchor &&
    (!balance.nextDue || balance.nextDue === anchor.dueDate)
  )
    return null;
  return resolved && resolved.kind !== "coverage"
    ? { ...resolved, currency, amountIsEstimated: additionalOverdue > 0 }
    : resolved;
}

function billingAttention(
  record: LeaseContractRow,
  unit: WorkspaceUnit,
  input: LeaseRoomOverviewInput,
  reviews: string[],
): LeaseRoomAttention | null {
  if (!input.receivables) {
    const summary = input.summaries?.[record.id];
    // Legacy summaries cannot value native rent. A positive, explicitly XOF
    // bill balance (for example property fees) still takes priority over dates.
    if (
      summary &&
      summary.count > 0 &&
      (!Number.isFinite(summary.outstanding) ||
        !Number.isFinite(summary.overdue) ||
        summary.outstanding < 0 ||
        summary.overdue < 0 ||
        summary.overdue > summary.outstanding)
    ) {
      reviews.push("billing_data_conflict");
      return coverage(record, input.today);
    }
    if (
      summary &&
      summary.count > 0 &&
      ((record.rent_currency ?? "XOF") === "XOF" || summary.outstanding > 0 || summary.overdue > 0)
    ) {
      const resolved = monthlyBillingAttention(
        record,
        input.today,
        "XOF",
        {
          outstanding: summary.outstanding * 100,
          overdue: summary.overdue * 100,
          nextDue: summary.nextDue,
        },
        null,
        currentApartmentReminder(record, unit, input, reviews),
      );
      return resolved && resolved.kind !== "coverage" ? { ...resolved, currency: "XOF" } : resolved;
    }
    return noBillAttention(record, input.today);
  }
  const rows = input.receivables.filter(
    (row) =>
      row.source_type === "lease_contract" &&
      row.source_id === record.id &&
      row.status !== "cancelled" &&
      (row.management_status ?? "managed") === "managed" &&
      ["lease_rent", "property_fee"].includes(row.category),
  );
  if (!rows.length) {
    const summary = input.summaries?.[record.id];
    if (summary && summary.count > 0 && (summary.outstanding > 0 || summary.overdue > 0)) {
      reviews.push("billing_data_conflict");
      return coverage(record, input.today);
    }
    return noBillAttention(record, input.today);
  }
  const groups = new Map<
    CurrencyCode,
    { outstanding: number; overdue: number; nextDue: string | null }
  >();
  const openBills: { row: ReceivableRow; balance: number }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const currency = row.currency as CurrencyCode;
    const native = currency !== "XOF";
    const amount = money(native ? row.amount_native : row.amount_xof);
    const paid = money(native ? row.paid_amount_native : row.paid_amount_xof);
    if (
      seen.has(row.id) ||
      !["XOF", "CNY", "USD"].includes(currency) ||
      !date(row.due_date) ||
      amount === null ||
      paid === null ||
      (row.unit_id !== null && row.unit_id !== unit.id) ||
      (row.building_id !== null && row.building_id !== unit.building_id) ||
      (row.customer_id !== null && row.customer_id !== record.customer_id) ||
      (row.category === "lease_rent" && currency !== (record.rent_currency ?? "XOF")) ||
      (row.category === "property_fee" && currency !== "XOF") ||
      (row.status === "paid" && paid < amount)
    ) {
      reviews.push("billing_data_conflict");
      return coverage(record, input.today);
    }
    seen.add(row.id);
    const balance = Math.max(0, amount - paid);
    if (balance > 0) openBills.push({ row, balance });
    const group = groups.get(currency) ?? { outstanding: 0, overdue: 0, nextDue: null };
    group.outstanding += balance;
    if (row.due_date < input.today) group.overdue += balance;
    if (balance > 0 && (!group.nextDue || row.due_date < group.nextDue))
      group.nextDue = row.due_date;
    groups.set(currency, group);
  }
  const anchor = monthlyRentAnchor(record, unit, input);
  const candidates: LeaseRoomAttention[] = [];
  const reminder = currentApartmentReminder(record, unit, input, reviews);
  for (const [currency, group] of groups) {
    const rowsInCurrency = openBills.filter(({ row }) => row.currency === currency);
    const attention = monthlyBillingAttention(
      record,
      input.today,
      currency,
      group,
      anchor,
      rowsInCurrency.some(
        ({ row }) => row.category === "lease_rent" && row.due_date === group.nextDue,
      )
        ? reminder
        : null,
    );
    if (!attention) continue;
    if (attention.kind === "upcoming") {
      const through = new Date(`${input.today}T00:00:00Z`);
      through.setUTCDate(through.getUTCDate() + 15);
      const end = [through.toISOString().slice(0, 10), attention.dueDate].sort()[1];
      // Amounts outside the reminder window do not inflate the imminent bill.
      const due = rowsInCurrency.filter(
        ({ row }) => row.due_date >= input.today && row.due_date <= end,
      );
      attention.amount = due.reduce((sum, row) => sum + row.balance, 0) / 100;
      attention.billCategory = billCategory(due.map(({ row }) => row.category));
    } else if (attention.kind === "overdue") {
      const categories = rowsInCurrency
        .filter(({ row }) => row.due_date < input.today)
        .map(({ row }) => row.category);
      if (attention.amountIsEstimated) categories.push("lease_rent");
      attention.billCategory = billCategory(categories);
    }
    candidates.push(attention);
  }
  const rank = { overdue: 0, upcoming: 1, coverage: 2 };
  candidates.sort((a, b) => rank[a.kind] - rank[b.kind] || a.dueDate.localeCompare(b.dueDate));
  const first = candidates[0] ?? null;
  if (
    first &&
    candidates.some((other) => other.kind === first.kind && other.currency !== first.currency)
  )
    return {
      ...first,
      amount: null,
      currency: undefined,
      amountIsEstimated: false,
      billCategory: "mixed",
    };
  return first;
}

function nativeAmount(row: ReceivableRow) {
  return row.currency === "XOF" ? row.amount_xof : row.amount_native;
}
function nativePaid(row: ReceivableRow) {
  return row.currency === "XOF" ? row.paid_amount_xof : row.paid_amount_native;
}

/** One asset, one card. Documents and contract numbers are never a data gate. */
export function buildLeaseRoomOverview(input: LeaseRoomOverviewInput): LeaseRoomOverviewRow[] {
  if (!date(input.today)) throw new Error("InvalidLeaseRoomDate");
  const buildings = new Map(input.buildings.map((row) => [row.id, row]));
  const customers = new Map(input.customers.map((row) => [row.id, row]));
  const records = new Map<string, LeaseContractRow[]>();
  for (const record of input.contracts) {
    const list = records.get(record.unit_id) ?? [];
    if (!list.some((existing) => existing.id === record.id)) list.push(record);
    records.set(record.unit_id, list);
  }
  const units = [...new Map(input.units.map((unit) => [unit.id, unit])).values()];
  return units.map((unit): LeaseRoomOverviewRow => {
    const history = [...(records.get(unit.id) ?? [])].sort(
      (a, b) =>
        String(b.start_date ?? "").localeCompare(String(a.start_date ?? "")) ||
        b.id.localeCompare(a.id),
    );
    const active = history.filter((record) => record.status === "active");
    const drafts = history.filter((record) => record.status === "draft" && !record.actual_end_date);
    const reviews: string[] = [];
    const conflict = active.length > 1 || (!active.length && drafts.length > 1);
    let contract = conflict ? null : (active[0] ?? drafts[0] ?? null);
    let occupancy: LeaseRoomOccupancy = "unknown";
    if (conflict) {
      reviews.push("multiple_current_records");
      occupancy = "conflict";
    } else if (contract) {
      if (date(contract.actual_end_date) && contract.actual_end_date <= input.today) {
        reviews.push("active_record_has_end");
        contract = null;
      } else {
        if (contract.actual_end_date) reviews.push("record_end_needs_review");
        const commencement = (contract as LeaseContractRow & { commencement_state?: string })
          .commencement_state;
        if (
          contract.status === "draft" ||
          (date(contract.start_date) && contract.start_date > input.today) ||
          commencement === "not_started"
        )
          occupancy = "scheduled";
        else if (date(contract.start_date) && contract.start_date <= input.today)
          occupancy = "leased";
        else {
          occupancy = "unknown";
          reviews.push("commencement_unverified");
        }
        if (
          contract.expected_end_confirmed !== false &&
          date(contract.expected_end_date) &&
          contract.expected_end_date < input.today
        )
          reviews.push("registered_period_needs_review");
      }
    }
    if (!contract && !conflict) {
      if (unit.status === "reserved") occupancy = "reserved";
      else if (unit.status === "daily_occupied" || unit.status === "cleaning_pending")
        occupancy = "other_occupied";
      else if (unit.status === "available" && unit.occupancy_verified === true)
        occupancy = "available";
      else if (unit.status === "leased" || history.length) reviews.push("current_use_unverified");
    }
    const condition = unit.operational_condition ?? unit.status;
    if (!conflict && condition === "maintenance") occupancy = "maintenance";
    if (!conflict && condition === "locked") occupancy = "locked";
    const paidThrough =
      contract && date(contract.paid_through_date) ? contract.paid_through_date : null;
    const rentBilling = contract ? apartmentRentBilling(contract, unit, input) : null;
    if (rentBilling?.needsReview) reviews.push(APARTMENT_RENT_PERIOD_REVIEW);
    const billAttention = contract ? billingAttention(contract, unit, input, reviews) : null;
    const reminder = contract ? currentApartmentReminder(contract, unit, input, reviews) : null;
    const attention = withApartmentReminder(
      billAttention,
      reminder,
      reviews.includes("billing_data_conflict") ||
        !!(contract && (input.summaries?.[contract.id]?.outstanding ?? 0) > 0),
    );
    return {
      unit,
      building: buildings.get(unit.building_id) ?? null,
      contract,
      customer: contract ? (customers.get(contract.customer_id) ?? null) : null,
      records: history,
      occupancy,
      attention,
      conflict,
      paidThrough,
      nextRentDue: rentBilling?.nextDue,
      coverageReminder: reminder ?? undefined,
      reviewReasons: reviews,
    };
  });
}

export interface LeaseRecordAttention extends Omit<LeaseRoomAttention, "kind"> {
  kind: LeaseRoomAttention["kind"] | "unsettled";
}

export interface LeaseRecordBalance {
  currency: CurrencyCode;
  category: ReceivableRow["category"];
  outstanding: number;
  overdue: number;
  nextDue: string | null;
}

export interface LeaseRecordOverviewRow {
  id: string;
  unit: WorkspaceUnit;
  building: LeaseBuilding | null;
  contract: LeaseContractRow;
  customer: CustomerRow | null;
  historical: boolean;
  occupancy: LeaseRoomOccupancy;
  attention: LeaseRecordAttention | null;
  paidThrough: string | null;
  conflict: boolean;
  reviewReasons: string[];
  balances: LeaseRecordBalance[];
}

function recordReviewAttention(
  rows: readonly ReceivableRow[],
  today: string,
): LeaseRecordAttention {
  const knownDate = rows
    .map((row) => row.due_date)
    .filter(date)
    .sort()[0];
  // For a review this is only a source date/as-of fallback, never a due-date claim.
  return {
    kind: "coverage",
    dueDate: knownDate ?? today,
    days: null,
    amount: null,
    amountIsEstimated: false,
  };
}

function recordBilling(
  record: LeaseContractRow,
  unit: WorkspaceUnit,
  historical: boolean,
  input: LeaseRoomOverviewInput,
  reviews: string[],
): { balances: LeaseRecordBalance[]; attention: LeaseRecordAttention | null } {
  const summary = input.summaries?.[record.id];
  if (!input.receivables) {
    if (!historical)
      return { balances: [], attention: billingAttention(record, unit, input, reviews) };
    if (summary && summary.count > 0 && (summary.outstanding > 0 || summary.overdue > 0)) {
      reviews.push("historical_balance_requires_review");
      return { balances: [], attention: recordReviewAttention([], input.today) };
    }
    return { balances: [], attention: null };
  }
  const sourceRows = input.receivables.filter(
    (row) => row.source_type === "lease_contract" && row.source_id === record.id,
  );
  const rows = sourceRows.filter(
    (row) => row.status !== "cancelled" && row.management_status !== "excluded",
  );
  const groups = new Map<
    string,
    {
      currency: CurrencyCode;
      category: ReceivableRow["category"];
      outstanding: number;
      overdue: number;
      nextDue: string | null;
    }
  >();
  const uncertain: ReceivableRow[] = [];
  const payable: {
    currency: CurrencyCode;
    balance: number;
    dueDate: string;
    category: ReceivableRow["category"];
  }[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    const currency = row.currency as CurrencyCode;
    // Original native money is authoritative; a shadow XOF valuation is not a second bill.
    const amount = money(nativeAmount(row)),
      paid = money(nativePaid(row));
    const open = amount !== null && paid !== null ? Math.max(0, amount - paid) : null;
    const shadowAmount = money(row.amount_xof),
      shadowPaid = money(row.paid_amount_xof);
    const uncertainNativeShadow =
      currency !== "XOF" &&
      row.status === "pending" &&
      shadowAmount !== null &&
      shadowPaid !== null &&
      shadowAmount > shadowPaid;
    const unpaidEvidence =
      open !== null
        ? open > 0
        : row.status === "overdue" ||
          row.status === "partial" ||
          (amount !== null && amount > 0 && paid === null && row.status === "pending") ||
          uncertainNativeShadow;
    const matches =
      (row.unit_id === null || row.unit_id === unit.id) &&
      (row.building_id === null || row.building_id === unit.building_id) &&
      (row.customer_id === null || row.customer_id === record.customer_id);
    const valid =
      !seen.has(row.id) &&
      matches &&
      ["XOF", "CNY", "USD"].includes(currency) &&
      ["pending", "partial", "paid", "overdue"].includes(row.status) &&
      date(row.due_date) &&
      amount !== null &&
      paid !== null &&
      typeof row.category === "string" &&
      (row.category !== "lease_rent" || currency === (record.rent_currency ?? "XOF")) &&
      (row.category !== "property_fee" || currency === "XOF") &&
      (row.status !== "paid" || open === 0);
    seen.add(row.id);
    if (!valid) {
      reviews.push("billing_data_conflict");
      if (unpaidEvidence) uncertain.push(row);
      continue;
    }
    if (open === 0) continue;
    if (row.management_status !== "managed") {
      reviews.push("historical_balance_requires_review");
      uncertain.push(row);
      continue;
    }
    payable.push({ currency, balance: open!, dueDate: row.due_date, category: row.category });
    const key = `${currency}:${row.category}`;
    const group = groups.get(key) ?? {
      currency,
      category: row.category,
      outstanding: 0,
      overdue: 0,
      nextDue: null,
    };
    group.outstanding += open!;
    if (row.due_date < input.today) group.overdue += open!;
    if (!group.nextDue || row.due_date < group.nextDue) group.nextDue = row.due_date;
    groups.set(key, group);
  }
  const balances = [...groups.values()].map((group) => ({
    ...group,
    outstanding: group.outstanding / 100,
    overdue: group.overdue / 100,
  }));
  if (uncertain.length)
    return { balances, attention: recordReviewAttention(uncertain, input.today) };
  const currencies = new Map<
    CurrencyCode,
    { outstanding: number; overdue: number; nextDue: string | null }
  >();
  for (const balance of groups.values()) {
    const total = currencies.get(balance.currency) ?? { outstanding: 0, overdue: 0, nextDue: null };
    total.outstanding += balance.outstanding;
    total.overdue += balance.overdue;
    if (balance.nextDue && (!total.nextDue || balance.nextDue < total.nextDue))
      total.nextDue = balance.nextDue;
    currencies.set(balance.currency, total);
  }
  const anchor = historical ? null : monthlyRentAnchor(record, unit, input);
  const candidates: LeaseRecordAttention[] = [];
  for (const [currency, total] of currencies) {
    if (!total.nextDue) continue;
    const billsInCurrency = payable.filter((bill) => bill.currency === currency);
    if (historical) {
      const overdue = total.overdue > 0;
      candidates.push({
        kind: overdue ? "overdue" : "unsettled",
        dueDate: total.nextDue,
        days:
          (Date.parse(`${total.nextDue}T00:00:00Z`) - Date.parse(`${input.today}T00:00:00Z`)) /
          86400000,
        amount: (overdue ? total.overdue : total.outstanding) / 100,
        currency,
        amountIsEstimated: false,
      });
    } else {
      const resolved = monthlyBillingAttention(
        record,
        input.today,
        currency,
        total,
        anchor,
        billsInCurrency.some(
          (bill) => bill.category === "lease_rent" && bill.dueDate === total.nextDue,
        )
          ? currentApartmentReminder(record, unit, input, reviews)
          : null,
      );
      if (resolved) {
        if (resolved.kind === "upcoming") {
          const end = new Date(`${input.today}T00:00:00Z`);
          end.setUTCDate(end.getUTCDate() + 15);
          const through = [end.toISOString().slice(0, 10), resolved.dueDate].sort()[1];
          const due = billsInCurrency.filter(
            (bill) => bill.dueDate >= input.today && bill.dueDate <= through,
          );
          resolved.amount = due.reduce((sum, bill) => sum + bill.balance, 0) / 100;
          resolved.billCategory = billCategory(due.map((bill) => bill.category));
        } else if (resolved.kind === "overdue") {
          const categories = billsInCurrency
            .filter((bill) => bill.dueDate < input.today)
            .map((bill) => bill.category);
          if (resolved.amountIsEstimated) categories.push("lease_rent");
          resolved.billCategory = billCategory(categories);
        }
        candidates.push(resolved);
      }
    }
  }
  const rank = { overdue: 0, unsettled: 1, upcoming: 2, coverage: 3 };
  candidates.sort((a, b) => rank[a.kind] - rank[b.kind] || a.dueDate.localeCompare(b.dueDate));
  let attention = candidates[0] ?? null;
  if (
    attention &&
    candidates.some(
      (other) => other.kind === attention!.kind && other.currency !== attention!.currency,
    )
  )
    attention = {
      ...attention,
      amount: null,
      currency: undefined,
      amountIsEstimated: false,
      billCategory: "mixed",
    };
  if (attention) return { balances, attention };
  if (historical) {
    if (
      !sourceRows.length &&
      summary &&
      summary.count > 0 &&
      (summary.outstanding > 0 || summary.overdue > 0)
    ) {
      reviews.push("historical_balance_requires_review");
      return { balances, attention: recordReviewAttention([], input.today) };
    }
    // Closed records never acquire a debt or reminder from their old paid-through date.
    return { balances, attention: null };
  }
  return { balances, attention: billingAttention(record, unit, input, reviews) };
}

/** Every authorized rental record remains reachable, including former users of a room. */
export function buildLeaseRecordOverview(input: LeaseRoomOverviewInput): LeaseRecordOverviewRow[] {
  if (!date(input.today)) throw new Error("InvalidLeaseRoomDate");
  const units = new Map(input.units.map((unit) => [unit.id, unit]));
  const buildings = new Map(input.buildings.map((building) => [building.id, building]));
  const customers = new Map(input.customers.map((customer) => [customer.id, customer]));
  const roomRows = new Map(buildLeaseRoomOverview(input).map((row) => [row.unit.id, row]));
  return [...new Map(input.contracts.map((record) => [record.id, record])).values()].flatMap(
    (record) => {
      const unit = units.get(record.unit_id);
      if (!unit) return [];
      const historical =
        record.status === "terminated" ||
        record.status === "expired" ||
        (date(record.actual_end_date) && record.actual_end_date <= input.today);
      const room = roomRows.get(unit.id)!;
      const ownsRoomState = room.contract?.id === record.id;
      const conflict = !historical && record.status === "active" && room.conflict;
      const reviews = ownsRoomState ? [...room.reviewReasons] : [];
      if (conflict) reviews.push("multiple_current_records");
      if (record.status === "active" && historical) reviews.push("record_status_end_conflict");
      if (historical && date(record.actual_end_date) && record.actual_end_date > input.today)
        reviews.push("record_status_end_conflict");
      const financial = recordBilling(record, unit, historical, input, reviews);
      const reminder = ownsRoomState && !historical ? (room.coverageReminder ?? null) : null;
      const attention = withApartmentReminder(
        financial.attention,
        reminder,
        reviews.includes("billing_data_conflict") ||
          reviews.includes("historical_balance_requires_review") ||
          (input.summaries?.[record.id]?.outstanding ?? 0) > 0,
      );
      const occupancy: LeaseRoomOccupancy = historical
        ? "unknown"
        : conflict
          ? "conflict"
          : ownsRoomState
            ? room.occupancy
            : record.status === "draft" ||
                (date(record.start_date) && record.start_date > input.today)
              ? "scheduled"
              : "unknown";
      return [
        {
          id: record.id,
          unit,
          building: buildings.get(unit.building_id) ?? null,
          contract: record,
          customer: customers.get(record.customer_id) ?? null,
          historical,
          occupancy,
          attention,
          paidThrough: date(record.paid_through_date) ? record.paid_through_date : null,
          conflict,
          reviewReasons: [...new Set(reviews)],
          balances: financial.balances,
        },
      ];
    },
  );
}
