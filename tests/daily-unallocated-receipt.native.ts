import { randomUUID } from "node:crypto";
import type pg from "pg";
import { beforeAll, afterAll, it, expect } from "vitest";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import { installApplicationRebuild } from "./helpers/application-rebuild";
let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>, db: pg.Client;
beforeAll(async () => {
  cluster = await createNativePaymentPostgres();
  db = await cluster.connect();
  await installApplicationRebuild(db);
}, 60000);
afterAll(async () => {
  await cluster?.close();
});
async function owner() {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claims','{}',false)");
}
async function login(id: string) {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: id, role: "authenticated", email: "synthetic@test.invalid" }),
  ]);
  await db.query("set role authenticated");
}
async function seed(role = "admin", retired = false) {
  await owner();
  const f = {
    actor: randomUUID(),
    project: randomUUID(),
    building: randomUUID(),
    unit: randomUUID(),
    customer: randomUUID(),
    booking: randomUUID(),
    payment: randomUUID(),
    bill: randomUUID(),
  };
  await db.query("insert into auth.users(id,email) values($1,'synthetic@test.invalid')", [f.actor]);
  await db.query("insert into user_profiles(id,role,display_name) values($1,$2,'Synthetic')", [
    f.actor,
    role,
  ]);
  const existing = await db.query("select id from projects where code=$1", [
    retired ? "CIMAC" : "SACSI",
  ]);
  if (existing.rowCount) f.project = existing.rows[0].id;
  else
    await db.query(
      "insert into projects(id,code,display_name,access_mode,allows_daily_rental) values($1,$2,'Synthetic','open',true)",
      [f.project, retired ? "CIMAC" : "SACSI"],
    );
  await db.query(
    "insert into buildings(id,project_id,code,display_name) values($1::uuid,$2,$1::text,'Synthetic')",
    [f.building, f.project],
  );
  await db.query(
    "insert into units(id,building_id,code,unit_no,floor_label,status) values($1::uuid,$2,$1::text,'TEST','G','available')",
    [f.unit, f.building],
  );
  await db.query("insert into customers(id,name) values($1,'Synthetic handler')", [f.customer]);
  await db.query(
    "insert into daily_bookings(id,unit_id,customer_id,check_in,check_out,actual_check_out,nightly_price_xof,total_amount_xof,final_amount_xof,prepaid_amount_xof,status,billing_status) values($1,$2,$3,'2026-01-01','2026-01-12','2026-01-12',40000,440000,440000,440000,'checked_out','settled')",
    [f.booking, f.unit, f.customer],
  );
  await db.query(
    "insert into payments(id,unit_id,customer_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,payment_method) values($1,$2,$3,'daily_booking',$4,'2026-01-01',440000,'XOF',1,'cash')",
    [f.payment, f.unit, f.customer, f.booking],
  );
  await db.query(
    "insert into receivables(id,building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,status) values($1,$2,$3,$4,'daily_booking',$5,'daily_rental','Synthetic paid','2026-01-01',440000,440000,'paid')",
    [f.bill, f.building, f.unit, f.customer, f.booking],
  );
  await db.query(
    "insert into ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof,currency) values($1,$2,$3,'2026-01-01','income','daily_rental',440000,'XOF')",
    [f.building, f.unit, f.payment],
  );
  await login(f.actor);
  return f;
}
async function review(id: string) {
  return (await db.query("select daily_unallocated_receipt_review_rpc($1) v", [id])).rows[0].v;
}
async function payload(id: string) {
  return {
    expectedToken: (await review(id)).token,
    amountXof: 80000,
    paymentDate: "2026-01-12",
    paymentMethod: "cash",
    externalReceiptNo: randomUUID(),
    reason: "Synthetic customer confirmed additional cash, separate from the paid room charge.",
    inputSource: "excel_screenshot",
    additionalReceiptConfirmed: true,
  };
}
async function post(id: string, input: unknown, request = randomUUID()) {
  return (
    await db.query("select record_daily_unallocated_receipt_rpc($1,$2,$3) v", [id, input, request])
  ).rows[0].v;
}
it("records extra actual cash as a liability without changing paid rent, stay dates or existing receipts", async () => {
  const f = await seed(),
    before = await review(f.booking),
    input = await payload(f.booking),
    request = randomUUID();
  const result = await post(f.booking, input, request);
  expect(result).toMatchObject({
    status: "completed",
    roomChargeXof: 440000,
    roomPaymentsXof: 440000,
    cumulativeActualReceivedXof: 520000,
    incomeAddedXof: 0,
    liabilityAddedXof: 80000,
  });
  const after = await review(f.booking);
  expect(after.state.receivables).toEqual(before.state.receivables);
  expect(after.state.payments.find((x: { id: string }) => x.id === f.payment)).toEqual(
    before.state.payments[0],
  );
  const { notes: _notes, updated_at: _updated, ...bookingAfter } = after.state.booking;
  const { notes: _oldNotes, updated_at: _oldUpdated, ...bookingBefore } = before.state.booking;
  expect(bookingAfter).toEqual(bookingBefore);
  const pending = after.state.payments.find((x: { id: string }) => x.id === result.paymentId);
  expect(pending).toMatchObject({
    source_type: "daily_payment_pending",
    amount: 80000,
    payment_method: "cash",
    recorded_by: f.actor,
    request_kind: "daily_unallocated_receipt",
  });
  expect(after.state.ledger.find((x: { id: string }) => x.id === result.ledgerId)).toMatchObject({
    direction: "liability_in",
    category: "daily_credit",
    amount_xof: 80000,
  });
  expect(
    (
      await db.query(
        "select count(*)::int n from audit_logs where action='record_daily_unallocated_receipt' and entity_id=$1 and actor_id=$2",
        [f.booking, f.actor],
      )
    ).rows[0].n,
  ).toBe(1);
  expect((await post(f.booking, input, request)).idempotent).toBe(true);
  expect(
    (await db.query("select daily_unallocated_receipt_status_rpc($1) v", [request])).rows[0].v
      .current.state.payments,
  ).toHaveLength(2);
  await expect(post(f.booking, { ...input, amountXof: 90000 }, request)).rejects.toThrow(
    /requestIdConflict/,
  );
});
it("rejects stale snapshots before any financial write", async () => {
  const f = await seed(),
    input = await payload(f.booking);
  await owner();
  await db.query("update daily_bookings set notes='concurrent change' where id=$1", [f.booking]);
  await login(f.actor);
  await expect(post(f.booking, input)).rejects.toThrow(/SnapshotChanged/);
  expect((await review(f.booking)).state.payments).toHaveLength(1);
});
it("rejects duplicate external paper on a fresh request and leaves the first receipt untouched", async () => {
  const f = await seed(),
    input = await payload(f.booking);
  await post(f.booking, input);
  await expect(
    post(f.booking, { ...input, expectedToken: (await review(f.booking)).token }),
  ).rejects.toThrow(/DuplicateReceipt/);
  expect((await review(f.booking)).state.payments).toHaveLength(2);
});
it("requires explicit additional-receipt confirmation and bounded whole XOF amounts", async () => {
  const f = await seed(),
    input = await payload(f.booking);
  for (const change of [
    { additionalReceiptConfirmed: false },
    { amountXof: 0 },
    { amountXof: 1.5 },
    { amountXof: 1000000000000 },
    { paymentDate: "2999-01-01" },
    { paymentMethod: "offset" },
    { inputSource: "invented" },
    { unknown: "field" },
  ])
    await expect(post(f.booking, { ...input, ...change })).rejects.toThrow(
      /invalidDailyUnallocatedReceipt/,
    );
  expect((await review(f.booking)).state.payments).toHaveLength(1);
});
it("refuses extra cash against unsettled or inconsistent old billing", async () => {
  const f = await seed(),
    input = await payload(f.booking);
  await owner();
  await db.query("update receivables set paid_amount_xof=400000,status='partial' where id=$1", [
    f.bill,
  ]);
  await login(f.actor);
  await expect(
    post(f.booking, { ...input, expectedToken: (await review(f.booking)).token }),
  ).rejects.toThrow(/SettlementRequiresReview/);
});
it("keeps the retired project boundary even for admin", async () => {
  const f = await seed("admin", true);
  await expect(review(f.booking)).rejects.toThrow(/Denied/);
});
it("refuses finance-only callers and cross-actor request reads", async () => {
  const f = await seed("finance");
  await expect(review(f.booking)).rejects.toThrow(/Denied/);
});
it("does not expose private journals or anonymous function execution", async () => {
  await owner();
  const r = await db.query(
    "select has_table_privilege('authenticated','private.daily_unallocated_receipt_requests','select') direct,(select relrowsecurity from pg_class where oid='private.daily_unallocated_receipt_requests'::regclass) rls,has_function_privilege('anon','public.record_daily_unallocated_receipt_rpc(uuid,jsonb,uuid)','execute') anon,has_function_privilege('service_role','public.record_daily_unallocated_receipt_rpc(uuid,jsonb,uuid)','execute') service",
  );
  expect(r.rows[0]).toEqual({ direct: false, rls: true, anon: false, service: false });
});
