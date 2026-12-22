/** Narrow, atomic missing-calendar-month collection. No SQL or arbitrary RPC. */
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const keys = [
  "requestId",
  "contractId",
  "periods",
  "amountXof",
  "paymentDate",
  "paymentMethod",
  "reason",
  "inputSource",
  "externalReceiptNo",
];
function date(v) {
  return (
    typeof v === "string" &&
    /^(?!0000)\d{4}-\d{2}-\d{2}$/.test(v) &&
    Number.isFinite(Date.parse(v + "T00:00:00Z")) &&
    new Date(v + "T00:00:00Z").toISOString().slice(0, 10) === v
  );
}
const monthEnd = (start) =>
  new Date(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)), 0))
    .toISOString()
    .slice(0, 10);
const nextDay = (end) =>
  new Date(Date.parse(end + "T00:00:00Z") + 86400000).toISOString().slice(0, 10);
const money = (n) => Number.isSafeInteger(n) && n > 0 && n <= 999999999999;
export function parseMissingRentPeriods(v) {
  if (
    !v ||
    typeof v !== "object" ||
    Array.isArray(v) ||
    Object.keys(v).some((k) => !keys.includes(k)) ||
    !uuid.test(v.requestId ?? "") ||
    !uuid.test(v.contractId ?? "") ||
    !date(v.paymentDate) ||
    !money(v.amountXof) ||
    !["cash", "check", "bank_transfer", "other"].includes(v.paymentMethod) ||
    !["natural_language", "excel_screenshot"].includes(v.inputSource) ||
    typeof v.reason !== "string" ||
    v.reason.trim().length < 10 ||
    v.reason.length > 1000 ||
    !Array.isArray(v.periods) ||
    v.periods.length < 1 ||
    v.periods.length > 12 ||
    ("externalReceiptNo" in v &&
      (typeof v.externalReceiptNo !== "string" ||
        !v.externalReceiptNo.trim() ||
        v.externalReceiptNo.length > 200))
  )
    throw Error("invalid_missing_rent_periods");
  let total = 0,
    previous;
  for (const p of v.periods) {
    if (
      !p ||
      typeof p !== "object" ||
      Array.isArray(p) ||
      Object.keys(p).some((k) => !["start", "end", "paidXof"].includes(k)) ||
      !date(p.start) ||
      !date(p.end) ||
      !p.start.endsWith("-01") ||
      p.end !== monthEnd(p.start) ||
      (previous && p.start !== nextDay(previous)) ||
      !money(p.paidXof)
    )
      throw Error("invalid_missing_rent_periods");
    previous = p.end;
    total += p.paidXof;
  }
  if (total !== v.amountXof) throw Error("invalid_missing_rent_periods_total");
  return structuredClone(v);
}
const canonical = (v) =>
  Array.isArray(v)
    ? v.map(canonical)
    : v && typeof v === "object"
      ? Object.fromEntries(
          Object.keys(v)
            .sort()
            .map((k) => [k, canonical(v[k])]),
        )
      : v;
const same = (a, b) => JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));
export function verifyMissingRentPeriods(s, prepared, review, actorId) {
  const r = parseMissingRentPeriods(prepared.request),
    c = s?.currentContract,
    old = prepared.review;
  const fail = () => {
    throw Error("missing_rent_periods_readback_requires_review");
  };
  if (
    s?.status !== "completed" ||
    s.requestId !== r.requestId ||
    s.actorId !== actorId ||
    prepared.actorId !== actorId ||
    s.contractId !== r.contractId ||
    !same(s.input, prepared.input) ||
    s.amountXof !== r.amountXof ||
    s.paymentDate !== r.paymentDate ||
    s.paymentMethod !== r.paymentMethod ||
    !same(c, old.contract) ||
    !same(review.contract, c) ||
    c.id !== r.contractId ||
    s.paidThroughDate !== c.paid_through_date ||
    !Array.isArray(s.periods) ||
    s.periods.length !== r.periods.length ||
    s.billedXof !== Number(c.monthly_rent_xof) * r.periods.length ||
    s.outstandingXof !== s.billedXof - r.amountXof
  )
    fail();
  const newIds = new Set(s.periods.map((p) => p.receivableId));
  if (
    newIds.size !== r.periods.length ||
    [...newIds].some((id) => !uuid.test(id ?? "")) ||
    !Array.isArray(s.currentReceivables) ||
    s.currentReceivables.length !== newIds.size ||
    !Array.isArray(s.currentPayments) ||
    s.currentPayments.length !== 1 ||
    !Array.isArray(s.collection?.paymentIds) ||
    s.collection.paymentIds.length !== 1 ||
    s.collection.success !== true ||
    s.collection.totalAmount !== r.amountXof ||
    s.collection.currency !== "XOF" ||
    s.collection.paidThroughBefore !== c.paid_through_date ||
    s.collection.paidThroughAfter !== c.paid_through_date
  )
    fail();
  const p = s.currentPayments[0];
  if (
    !uuid.test(p.id ?? "") ||
    s.collection.paymentIds[0] !== p.id ||
    p.source_id !== c.id ||
    p.source_type !== "lease_rent" ||
    p.unit_id !== c.unit_id ||
    p.customer_id !== c.customer_id ||
    p.currency !== "XOF" ||
    Number(p.amount) !== r.amountXof ||
    Number(p.exchange_rate_to_xof) !== 1 ||
    p.payment_date !== r.paymentDate ||
    p.payment_method !== r.paymentMethod ||
    p.recorded_by !== actorId ||
    p.reversal_of_payment_id !== null ||
    (p.external_receipt_no ?? null) !== (r.externalReceiptNo ?? null)
  )
    fail();
  if (
    !Array.isArray(s.currentAllocations) ||
    s.currentAllocations.length !== newIds.size ||
    !Array.isArray(s.currentLedger) ||
    s.currentLedger.length !== 1
  )
    fail();
  const l = s.currentLedger[0];
  if (
    l.payment_id !== p.id ||
    l.unit_id !== c.unit_id ||
    l.entry_date !== r.paymentDate ||
    l.direction !== "income" ||
    l.category !== "lease_rent" ||
    Number(l.amount_xof) !== r.amountXof
  )
    fail();
  for (let i = 0; i < r.periods.length; i++) {
    const wanted = r.periods[i],
      created = s.periods[i],
      b = s.currentReceivables.find((b) => b.id === created.receivableId),
      a = s.currentAllocations.filter((a) => a.receivable_id === created.receivableId);
    if (
      created.start !== wanted.start ||
      created.end !== wanted.end ||
      created.paidXof !== wanted.paidXof ||
      created.billedXof !== Number(c.monthly_rent_xof) ||
      !b ||
      b.source_id !== c.id ||
      b.source_type !== "lease_contract" ||
      b.unit_id !== c.unit_id ||
      b.customer_id !== c.customer_id ||
      b.category !== "lease_rent" ||
      b.currency !== "XOF" ||
      Number(b.amount_xof) !== created.billedXof ||
      Number(b.paid_amount_xof) !== wanted.paidXof ||
      b.status !== (wanted.paidXof === created.billedXof ? "paid" : "partial") ||
      b.service_period_start !== wanted.start ||
      b.service_period_end !== wanted.end ||
      b.service_period_source !== r.reason.trim() ||
      b.service_period_confirmed_by !== actorId ||
      a.length !== 1 ||
      a[0].payment_id !== p.id ||
      Number(a[0].amount_xof) !== wanted.paidXof ||
      a[0].actor_id !== actorId
    )
      fail();
  }
  if (
    !same(
      review.receivables.filter((x) => !newIds.has(x.id)),
      old.receivables,
    ) ||
    !same(
      review.payments.filter((x) => x.id !== p.id),
      old.payments,
    ) ||
    review.payments.length !== old.payments.length + 1 ||
    review.receivables.length !== old.receivables.length + newIds.size ||
    !same(
      review.payments.find((x) => x.id === p.id),
      p,
    ) ||
    s.currentReceivables.some(
      (b) =>
        !same(
          review.receivables.find((x) => x.id === b.id),
          b,
        ),
    )
  )
    fail();
  return {
    status: "completed",
    verified: true,
    requestId: r.requestId,
    contractId: r.contractId,
    paymentId: p.id,
    amountXof: r.amountXof,
    paymentDate: r.paymentDate,
    paymentMethod: r.paymentMethod,
    billedXof: s.billedXof,
    outstandingXof: s.outstandingXof,
    periods: s.periods,
    paidThroughDate: c.paid_through_date,
    referenceNos: s.collection.referenceNos,
  };
}

/** Uses the caller's official Supabase client and its real Auth session. */
export class MissingRentPeriodsClient {
  constructor(db, expectedEmail, expectedUserId) {
    this.db = db;
    this.expectedEmail = expectedEmail?.trim().toLowerCase();
    this.expectedUserId = expectedUserId;
    this.attempted = new Set();
  }
  async identity() {
    const { data, error } = await this.db.auth.getUser();
    const user = data?.user;
    if (
      error ||
      !this.expectedEmail ||
      !user?.id ||
      user.role !== "authenticated" ||
      user.is_anonymous ||
      user.email?.toLowerCase() !== this.expectedEmail ||
      (this.expectedUserId && user.id !== this.expectedUserId)
    )
      throw Error("missing_rent_periods_identity_mismatch");
    const role = await this.db.rpc("current_user_role");
    if (role.error || role.data !== "admin") throw Error("missing_rent_periods_permission_denied");
    return user.id;
  }
  async rpc(name, body) {
    if (
      ![
        "missing_rent_periods_review_rpc",
        "missing_rent_periods_status_rpc",
        "collect_missing_rent_periods_rpc",
      ].includes(name)
    )
      throw Error("unsupported_missing_rent_periods_operation");
    let result;
    try {
      result = await this.db.rpc(name, body);
    } catch {
      throw Error("missing_rent_periods_outcome_unknown_keep_original_request_id");
    }
    if (result.error)
      throw Error(
        /^(missingRent|invalidMissingRent|requestIdConflict)[A-Za-z]*$/.test(
          result.error.message ?? "",
        )
          ? result.error.message
          : "missing_rent_periods_server_result_requires_review",
      );
    return result.data;
  }
  async prepare(request) {
    const r = parseMissingRentPeriods(request),
      actorId = await this.identity();
    const prior = await this.rpc("missing_rent_periods_status_rpc", { p_request_id: r.requestId });
    if (prior?.status !== "not_found" || prior.requestId !== r.requestId)
      throw Error("missing_rent_periods_original_request_requires_review");
    const review = await this.rpc("missing_rent_periods_review_rpc", {
      p_contract_id: r.contractId,
    });
    if (
      review?.periodsProtocolVersion !== 1 ||
      review.actorId !== actorId ||
      review.contractId !== r.contractId ||
      !/^[0-9a-f]{32}$/.test(review.token ?? "")
    )
      throw Error("missing_rent_periods_protocol_not_available");
    const monthly = Number(review.contract?.monthly_rent_xof);
    if (
      !money(monthly) ||
      r.periods.some(
        (p, i) => p.paidXof > monthly || (i < r.periods.length - 1 && p.paidXof !== monthly),
      )
    )
      throw Error("missing_rent_periods_contract_requires_review");
    const { requestId, contractId, ...input } = r;
    return { request: r, actorId, input: { ...input, expectedToken: review.token }, review };
  }
  async status(prepared) {
    const r = parseMissingRentPeriods(prepared.request),
      actorId = await this.identity();
    if (actorId !== prepared.actorId) throw Error("session_identity_changed");
    const s = await this.rpc("missing_rent_periods_status_rpc", { p_request_id: r.requestId });
    if (s?.status === "not_found" && s.requestId === r.requestId) return s;
    const review = await this.rpc("missing_rent_periods_review_rpc", {
      p_contract_id: r.contractId,
    });
    return verifyMissingRentPeriods(s, prepared, review, actorId);
  }
  async execute(prepared, beforeSubmit) {
    const r = parseMissingRentPeriods(prepared.request),
      actorId = await this.identity(),
      { requestId, contractId, ...input } = r;
    if (
      actorId !== prepared.actorId ||
      !same({ ...input, expectedToken: prepared.input?.expectedToken }, prepared.input)
    )
      throw Error("missing_rent_periods_prepared_request_changed");
    const prior = await this.status(prepared);
    if (prior?.status !== "not_found") return { ...prior, status: "completed_previously" };
    if (this.attempted.has(requestId))
      throw Error("missing_rent_periods_outcome_unknown_keep_original_request_id");
    if (typeof beforeSubmit !== "function") throw Error("missing_rent_periods_journal_required");
    this.attempted.add(requestId);
    await beforeSubmit({ requestId, status: "submitting_outcome_unknown" });
    const result = await this.rpc("collect_missing_rent_periods_rpc", {
      p_contract_id: contractId,
      p_input: prepared.input,
      p_request_id: requestId,
    });
    if (
      result?.status !== "completed" ||
      result.requestId !== requestId ||
      result.actorId !== actorId
    )
      throw Error("missing_rent_periods_outcome_unknown_keep_original_request_id");
    return this.status(prepared);
  }
}
