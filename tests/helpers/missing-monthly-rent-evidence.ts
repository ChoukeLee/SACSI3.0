import { isDeepStrictEqual } from "node:util";

function record(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function id(v: unknown): v is string {
  return typeof v === "string" && uuid.test(v);
}
// Validate only the supplied request and PostgreSQL evidence. This module performs no I/O.
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const keys = [
  "requestId",
  "contractId",
  "periodStart",
  "periodEnd",
  "amountXof",
  "paymentDate",
  "paymentMethod",
  "reason",
  "inputSource",
  "externalReceiptNo",
];
function date(v: unknown): v is string {
  return (
    typeof v === "string" &&
    /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
    new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v
  );
}
export function parseMissingMonthlyRent(value: unknown) {
  if (
    !record(value) ||
    Object.keys(value).some((k) => !keys.includes(k)) ||
    !id(value.requestId) ||
    !id(value.contractId) ||
    !date(value.periodStart) ||
    !date(value.periodEnd) ||
    !date(value.paymentDate) ||
    !value.periodStart.endsWith("-01") ||
    value.periodEnd !==
      new Date(
        Date.UTC(Number(value.periodStart.slice(0, 4)), Number(value.periodStart.slice(5, 7)), 0),
      )
        .toISOString()
        .slice(0, 10) ||
    typeof value.amountXof !== "number" ||
    !Number.isSafeInteger(value.amountXof) ||
    value.amountXof <= 0 ||
    value.amountXof > 999999999999 ||
    typeof value.paymentMethod !== "string" ||
    !["cash", "check", "bank_transfer", "other"].includes(value.paymentMethod) ||
    typeof value.inputSource !== "string" ||
    !["natural_language", "excel_screenshot"].includes(value.inputSource) ||
    typeof value.reason !== "string" ||
    value.reason.trim().length < 10 ||
    value.reason.length > 1000 ||
    ("externalReceiptNo" in value &&
      (typeof value.externalReceiptNo !== "string" ||
        !value.externalReceiptNo.trim() ||
        value.externalReceiptNo.length > 200))
  )
    throw new Error("invalid_missing_monthly_rent");
  return {
    reason: value.reason,
    inputSource: value.inputSource,
    requestId: value.requestId,
    contractId: value.contractId,
    amountXof: value.amountXof,
    paymentMethod: value.paymentMethod,
    periodStart: value.periodStart,
    periodEnd: value.periodEnd,
    paymentDate: value.paymentDate,
    ...("externalReceiptNo" in value ? { externalReceiptNo: value.externalReceiptNo } : {}),
  };
}
export function verifyMissingMonthlyRent(
  result: unknown,
  request: unknown,
  preparedInput: unknown,
  actorId: string,
) {
  if (!record(result) || !record(result.collection))
    throw new Error("missing_rent_readback_requires_review");
  const { requestId, contractId, ...r } = parseMissingMonthlyRent(request),
    c = result.currentContract,
    bill = result.currentReceivable;
  const payments = result.currentPayments,
    ids = result.collection.paymentIds;
  if (
    result.status !== "completed" ||
    result.requestId !== requestId ||
    result.actorId !== actorId ||
    result.contractId !== contractId ||
    result.periodStart !== r.periodStart ||
    result.periodEnd !== r.periodEnd ||
    result.amountXof !== r.amountXof ||
    result.paymentDate !== r.paymentDate ||
    result.paymentMethod !== r.paymentMethod ||
    !record(preparedInput) ||
    typeof preparedInput.expectedToken !== "string" ||
    !preparedInput.expectedToken ||
    !isDeepStrictEqual(preparedInput, { ...r, expectedToken: preparedInput.expectedToken }) ||
    !isDeepStrictEqual(result.input, preparedInput) ||
    !id(result.receivableId) ||
    !record(c) ||
    !record(bill) ||
    c.id !== contractId ||
    c.paid_through_date !== result.paidThroughDate ||
    bill.id !== result.receivableId ||
    bill.source_id !== contractId ||
    bill.source_type !== "lease_contract" ||
    bill.unit_id !== c.unit_id ||
    bill.customer_id !== c.customer_id ||
    bill.category !== "lease_rent" ||
    bill.currency !== "XOF" ||
    bill.status !== "paid" ||
    Number(bill.amount_xof) !== r.amountXof ||
    Number(bill.paid_amount_xof) !== r.amountXof ||
    bill.service_period_start !== r.periodStart ||
    bill.service_period_end !== r.periodEnd ||
    bill.service_period_confirmed_by !== actorId ||
    bill.service_period_source !== r.reason.trim() ||
    !Array.isArray(payments) ||
    payments.length !== 1 ||
    !Array.isArray(ids) ||
    ids.length !== 1 ||
    !record(payments[0]) ||
    !id(payments[0].id) ||
    ids[0] !== payments[0].id ||
    payments[0].source_id !== contractId ||
    payments[0].unit_id !== c.unit_id ||
    payments[0].customer_id !== c.customer_id ||
    payments[0].source_type !== "lease_rent" ||
    Number(payments[0].amount) !== r.amountXof ||
    payments[0].currency !== "XOF" ||
    Number(payments[0].exchange_rate_to_xof) !== 1 ||
    payments[0].payment_date !== r.paymentDate ||
    payments[0].payment_method !== r.paymentMethod ||
    payments[0].recorded_by !== actorId ||
    payments[0].reversal_of_payment_id !== null ||
    (payments[0].external_receipt_no ?? null) !== (r.externalReceiptNo ?? null)
  )
    throw new Error("missing_rent_readback_requires_review");
  return {
    status: "completed",
    verified: true,
    requestId,
    contractId,
    receivableId: bill.id,
    paymentId: payments[0].id,
    amountXof: r.amountXof,
    paymentDate: r.paymentDate,
    paymentMethod: r.paymentMethod,
    periodStart: r.periodStart,
    periodEnd: r.periodEnd,
    paidThroughDate: c.paid_through_date,
    referenceNos: result.collection.referenceNos,
  };
}
