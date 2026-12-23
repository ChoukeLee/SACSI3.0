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
    JSON.stringify({ sub: id, role: "authenticated" }),
  ]);
  await db.query("set role authenticated");
}
async function seed() {
  await owner();
  const f = {
    actor: randomUUID(),
    project: randomUUID(),
    building: randomUUID(),
    unit: randomUUID(),
    customer: randomUUID(),
    s: randomUUID(),
    t: randomUUID(),
    lease: randomUUID(),
  };
  await db.query("insert into auth.users(id) values($1)", [f.actor]);
  await db.query("insert into user_profiles(id,role,display_name) values($1,'admin','Synthetic')", [
    f.actor,
  ]);
  const p = await db.query("select id from projects where code='SACSI'");
  if (p.rowCount) f.project = p.rows[0].id;
  else
    await db.query(
      "insert into projects(id,code,display_name,access_mode,allows_long_lease,allows_daily_rental) values($1,'SACSI','Synthetic','open',true,true)",
      [f.project],
    );
  await db.query(
    "insert into buildings(id,project_id,code,display_name) values($1::uuid,$2,$1::text,'Synthetic')",
    [f.building, f.project],
  );
  await db.query(
    "insert into units(id,building_id,code,unit_no,floor_label,status,construction_status,occupancy_verified) values($1::uuid,$2,$1::text,'TEST','G','available','operational',true)",
    [f.unit, f.building],
  );
  await db.query("insert into customers(id,name) values($1,'Synthetic')", [f.customer]);
  await login(f.actor);
  return f;
}
async function bookings(f: Awaited<ReturnType<typeof seed>>) {
  await owner();
  for (const [id, paid, final, checkin, checkout] of [
    [f.s, 560000, 320000, "2026-01-01", "2026-01-05"],
    [f.t, 240000, 240000, "2026-01-06", "2026-01-09"],
  ]) {
    await db.query(
      "insert into daily_bookings(id,unit_id,customer_id,check_in,check_out,actual_check_out,nightly_price_xof,total_amount_xof,final_amount_xof,prepaid_amount_xof,status,billing_status) values($1,$2,$3,$4,$5,$5,80000,$6,$6,$7,'checked_out','settled')",
      [id, f.unit, f.customer, checkin, checkout, final, paid],
    );
    await db.query(
      "insert into payments(unit_id,customer_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,payment_method) values($1,$2,'daily_booking',$3,$4,$5,'XOF',1,'cash')",
      [f.unit, f.customer, id, checkin, paid],
    );
    await db.query(
      "insert into receivables(building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,status) values($1,$2,$3,'daily_booking',$4,'daily_rental','Synthetic',$5,$6,$6,'paid')",
      [f.building, f.unit, f.customer, id, checkin, final],
    );
  }
  await login(f.actor);
}
async function review(unit: string) {
  return (await db.query("select rental_correction_review_rpc($1) v", [unit])).rows[0].v;
}
async function post(unit: string, input: unknown, id = randomUUID()) {
  return (await db.query("select correct_rental_record_rpc($1,$2,$3) v", [unit, input, id])).rows[0]
    .v;
}
async function input(f: Awaited<ReturnType<typeof seed>>) {
  return {
    kind: "booking_credit_transfer",
    expectedToken: (await review(f.unit)).token,
    reason:
      "Synthetic explicit old balance transfer; the target also has a later actual cash payment.",
    inputSource: "natural_language",
    sourceBookingId: f.s,
    targetBookingId: f.t,
    amountXof: 240000,
    effectiveDate: "2026-01-10",
    creditPurposeConfirmed: true,
  };
}
it("moves credit without a cash receipt or refund and retains separately paid target money", async () => {
  const f = await seed();
  await bookings(f);
  const before = await review(f.unit),
    v = await input(f),
    id = randomUUID(),
    r = await post(f.unit, v, id);
  expect(r).toMatchObject({
    status: "completed",
    sourcePaidXof: 320000,
    targetPaidXof: 480000,
    targetAvailableCreditXof: 240000,
    cashAddedXof: 0,
    refundXof: 0,
  });
  const after = await review(f.unit);
  for (const p of before.state.payments)
    expect(after.state.payments.find((x: { id: string }) => x.id === p.id)).toEqual(p);
  expect(after.state.receivables).toEqual(before.state.receivables);
  expect(
    after.state.payments.filter((x: { payment_method: string }) => x.payment_method === "offset"),
  ).toHaveLength(2);
  expect(
    after.state.payments.reduce((n: number, x: { amount: number }) => n + Number(x.amount), 0),
  ).toBe(800000);
  expect((await post(f.unit, v, id)).idempotent).toBe(true);
  await expect(post(f.unit, { ...v, amountXof: 1 }, id)).rejects.toThrow(/requestIdConflict/);
});
it("prevents a fresh request spending the same source surplus again", async () => {
  const f = await seed();
  await bookings(f);
  await post(f.unit, await input(f));
  await expect(post(f.unit, await input(f))).rejects.toThrow(/BalanceChanged/);
});
it("keeps credit and cash unchanged on stale preview or invalid target", async () => {
  const f = await seed();
  await bookings(f);
  const v = await input(f);
  await expect(post(f.unit, { ...v, targetBookingId: f.s })).rejects.toThrow(/TargetUnavailable/);
  await expect(post(f.unit, { ...v, expectedToken: "0".repeat(32) })).rejects.toThrow(
    /SnapshotChanged/,
  );
  expect((await review(f.unit)).state.payments).toHaveLength(2);
});
it("releases confirmed vacancy without fabricating a moveout date, refund, or cancellation of old paid bills", async () => {
  const f = await seed();
  await owner();
  await db.query(
    "insert into lease_contracts(id,unit_id,customer_id,contract_no,start_date,expected_end_date,payment_cycle,payment_day,monthly_rent_xof,deposit_amount_xof,deposit_received,status) values($1::uuid,$2,$3,$1::text,'2026-01-01','2027-01-01','monthly',1,900000,1800000,true,'active')",
    [f.lease, f.unit, f.customer],
  );
  await db.query("update units set status='leased' where id=$1", [f.unit]);
  await login(f.actor);
  const before = await review(f.unit),
    v = {
      kind: "release_lease_occupancy",
      expectedToken: before.token,
      contractId: f.lease,
      vacancyConfirmed: true,
      settlementDeferred: true,
      depositDisposition: "return_pending",
      actualEndDate: null,
      reason: "Synthetic confirmed vacancy, deposit settlement explicitly deferred.",
      inputSource: "natural_language",
    },
    r = await post(f.unit, v);
  expect(r).toMatchObject({
    unitStatus: "available",
    refundXof: 0,
    settlementDeferred: true,
    actualEndDate: null,
  });
  const after = await review(f.unit);
  expect(after.state.payments).toEqual(before.state.payments);
  expect(after.state.receivables).toEqual(before.state.receivables);
  expect(after.state.leases[0]).toMatchObject({
    status: "terminated",
    actual_end_date: null,
    deposit_received: true,
    deposit_amount_xof: 1800000,
    expected_end_date: "2027-01-01",
  });
  expect(after.state.leases[0].source_reference).toMatch(/未登记实际退款/);
});
it("converts paid two-month rent to daily management, preserves original cash IDs and deposit, and leaves handler unknown", async () => {
  const f = await seed();
  await owner();
  await db.query(
    "insert into lease_contracts(id,unit_id,customer_id,contract_no,start_date,expected_end_date,expected_end_confirmed,paid_through_date,payment_cycle,payment_day,monthly_rent_xof,deposit_amount_xof,deposit_received,status) values($1::uuid,$2,$3,$1::text,'2026-11-20','2027-01-19',false,'2027-01-19','monthly',20,850000,850000,true,'active')",
    [f.lease, f.unit, f.customer],
  );
  await db.query("update units set status='leased' where id=$1", [f.unit]);
  await db.query(
    "insert into unit_business_flags(unit_id,business_type,is_enabled,default_price_xof) values($1,'daily_rental',false,40000)",
    [f.unit],
  );
  const rentIds: string[] = [];
  for (const date of ["2026-11-20", "2026-12-20"]) {
    const bill = randomUUID(),
      pid = randomUUID();
    rentIds.push(pid);
    await db.query(
      "insert into receivables(id,building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,status) values($1,$2,$3,$4,'lease_contract',$5,'lease_rent','Synthetic',$6,850000,850000,'paid')",
      [bill, f.building, f.unit, f.customer, f.lease, date],
    );
    await db.query(
      "insert into payments(id,unit_id,customer_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,payment_method,request_id) values($1,$2,$3,'lease_rent',$4,'2026-11-20',850000,'XOF',1,'cash',$5)",
      [pid, f.unit, f.customer, f.lease, randomUUID()],
    );
    await db.query(
      "insert into payment_receivable_allocations(payment_id,receivable_id,amount_xof,actor_id,request_id) values($1,$2,850000,$3,$4)",
      [pid, bill, f.actor, randomUUID()],
    );
    await db.query(
      "insert into ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof,currency) values($1,$2,$3,'2026-11-20','income','lease_rent',850000,'XOF')",
      [f.building, f.unit, pid],
    );
  }
  const dep = randomUUID();
  await db.query(
    "insert into payments(id,unit_id,customer_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,payment_method) values($1,$2,$3,'lease_deposit',$4,'2026-11-20',850000,'XOF',1,'cash')",
    [dep, f.unit, f.customer, f.lease],
  );
  await db.query(
    "insert into ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof,currency) values($1,$2,$3,'2026-11-20','liability_in','lease_deposit',850000,'XOF')",
    [f.building, f.unit, dep],
  );
  await login(f.actor);
  const before = await review(f.unit),
    id = randomUUID(),
    v = {
      kind: "lease_to_daily",
      expectedToken: before.token,
      contractId: f.lease,
      checkIn: "2026-11-20",
      checkOut: "2027-01-20",
      agreedRentXof: 1700000,
      depositXof: 850000,
      inputSource: "natural_language",
      allowPendingHandler: true,
      reason:
        "Synthetic user confirmed only two months, daily management at the existing monthly price.",
    };
  await owner();
  await db.query(`create function public.synthetic_conversion_reference() returns trigger language plpgsql as $$ begin if new.source_type='daily_booking' then new.receipt_no:='rewritten-'||new.id; end if; return new; end $$;
    create trigger zz_synthetic_conversion_reference before update of source_type on public.payments for each row execute function public.synthetic_conversion_reference()`);
  await login(f.actor);
  await expect(
    db.query("select convert_lease_to_daily_rpc($1,$2,$3)", [f.unit, v, id]),
  ).rejects.toThrow(/UnexpectedPaymentChange/);
  expect(await review(f.unit)).toEqual(before);
  await owner();
  await db.query(
    "drop trigger zz_synthetic_conversion_reference on public.payments;drop function public.synthetic_conversion_reference()",
  );
  await login(f.actor);
  const r = (await db.query("select convert_lease_to_daily_rpc($1,$2,$3) v", [f.unit, v, id]))
    .rows[0].v;
  expect(r).toMatchObject({
    status: "completed",
    rentXof: 1700000,
    depositXof: 850000,
    cashAddedXof: 0,
    refundXof: 0,
    handlerPending: true,
  });
  const after = await review(f.unit),
    booking = after.state.bookings.find((x: { id: string }) => x.id === r.bookingId);
  expect(booking).toMatchObject({
    customer_id: null,
    booking_agent_id: null,
    booking_agent_pending: true,
    guest_customer_id: f.customer,
    check_in: "2026-11-20",
    check_out: "2027-01-20",
    actual_check_out: null,
    total_amount_xof: 2440000,
    manual_discount_amount_xof: 740000,
    final_amount_xof: 1700000,
    prepaid_amount_xof: 1700000,
    status: "checked_in",
  });
  expect(after.state.payments).toHaveLength(3);
  for (const original of before.state.payments) {
    const p = after.state.payments.find((x: { id: string }) => x.id === original.id);
    for (const key of [
      "id",
      "payment_date",
      "amount",
      "currency",
      "payment_method",
      "request_id",
      "recorded_by",
      "receipt_no",
      "external_receipt_no",
    ])
      expect(p[key]).toEqual(original[key]);
    if (original.id === dep) expect(p).toEqual(original);
  }
  expect(after.state.leases[0]).toMatchObject({
    status: "terminated",
    actual_end_date: null,
    deposit_received: true,
  });
  expect(after.state.unit.status).toBe("daily_occupied");
  expect(after.state.flags[0].is_enabled).toBe(true);
  expect(
    after.state.receivables
      .filter((x: { source_id: string; status: string }) => x.source_id === f.lease)
      .every(
        (x: { status: string; paid_amount_xof: number }) =>
          x.status === "cancelled" && Number(x.paid_amount_xof) === 0,
      ),
  ).toBe(true);
  expect(
    (await db.query("select convert_lease_to_daily_rpc($1,$2,$3) v", [f.unit, v, id])).rows[0].v
      .idempotent,
  ).toBe(true);
});
it("links already-recorded property money to a minimally evidenced room without inventing occupancy", async () => {
  const f = await seed();
  await owner();
  const pid = randomUUID(),
    lid = randomUUID(),
    paper = randomUUID();
  await db.query(
    "insert into payments(id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,payment_method,external_receipt_no) values($1,'manual',$2,'2026-01-01',150000,'XOF',1,'cash',$3)",
    [pid, lid, paper],
  );
  await db.query(
    "insert into ledger_entries(id,payment_id,entry_date,direction,category,amount_xof,currency) values($1,$2,'2026-01-01','income','property_fee',150000,'XOF')",
    [lid, pid],
  );
  await login(f.actor);
  const before = (await db.query("select property_receipt_link_review_rpc($1) v", [pid])).rows[0].v,
    id = randomUUID(),
    v = {
      expectedToken: before.token,
      projectId: f.project,
      buildingCode: "SACSI1",
      buildingName: "1#公寓",
      unitNo: "D6",
      reason: "Synthetic clear property receipt for room 1#D6, other room details unknown.",
      inputSource: "excel_screenshot",
      externalReceiptNo: paper,
    };
  const r = (await db.query("select link_property_receipt_asset_rpc($1,$2,$3) v", [pid, v, id]))
    .rows[0].v;
  expect(r).toMatchObject({
    status: "completed",
    amountXof: 150000,
    cashAddedXof: 0,
    occupancyVerified: false,
  });
  const status = (await db.query("select property_receipt_link_status_rpc($1) v", [id])).rows[0].v;
  expect(status.currentPayment).toMatchObject({
    id: pid,
    amount: 150000,
    payment_date: "2026-01-01",
    unit_id: r.unitId,
    external_receipt_no: paper,
    source_id: lid,
  });
  expect(status.currentLedger).toMatchObject({
    id: lid,
    unit_id: r.unitId,
    building_id: r.buildingId,
    amount_xof: 150000,
  });
  expect((await db.query("select * from units where id=$1", [r.unitId])).rows[0]).toMatchObject({
    unit_no: "D6",
    floor_label: "待核",
    construction_status: "unverified",
    occupancy_verified: false,
    area_sqm: null,
  });
  expect(
    (await db.query("select link_property_receipt_asset_rpc($1,$2,$3) v", [pid, v, id])).rows[0].v
      .idempotent,
  ).toBe(true);
});
