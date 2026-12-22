import { randomUUID } from "node:crypto";
import type pg from "pg";
import { beforeAll, afterAll, it, expect } from "vitest";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import { installApplicationRebuild } from "./helpers/application-rebuild";
// @ts-expect-error Separately distributed connector is a plain ESM module.
import { verifyMissingRentPeriods } from "../scripts/lib/missing-rent-periods.mjs";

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
async function login(id: string, role = "authenticated", client = db) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: id, role }),
  ]);
  await client.query("set role authenticated");
}
async function seed(role = "admin", restricted = false) {
  await owner();
  const f = {
    actor: randomUUID(),
    project: randomUUID(),
    building: randomUUID(),
    unit: randomUUID(),
    customer: randomUUID(),
    contract: randomUUID(),
    oldBill: randomUUID(),
    oldPayment: randomUUID(),
  };
  await db.query("insert into auth.users(id,email) values($1,$2)", [
    f.actor,
    f.actor + "@test.invalid",
  ]);
  await db.query("insert into user_profiles(id,role,display_name) values($1,$2,'Synthetic')", [
    f.actor,
    role,
  ]);
  await db.query(
    "insert into projects(id,code,display_name,access_mode,allows_long_lease) values($1::uuid,$1::text,'Synthetic',$2,true)",
    [f.project, restricted ? "restricted" : "open"],
  );
  await db.query(
    "insert into buildings(id,project_id,code,display_name) values($1::uuid,$2,$1::text,'Synthetic')",
    [f.building, f.project],
  );
  await db.query(
    "insert into units(id,building_id,code,unit_no,floor_label,status) values($1::uuid,$2,$1::text,'TEST','G','leased')",
    [f.unit, f.building],
  );
  await db.query("insert into customers(id,name) values($1,'Synthetic tenant')", [f.customer]);
  await db.query(
    "insert into lease_contracts(id,unit_id,customer_id,contract_no,start_date,expected_end_date,expected_end_confirmed,payment_cycle,payment_day,monthly_rent_xof,deposit_amount_xof,status,commencement_state,paid_through_date) values($1::uuid,$2,$3,$1::text,'2026-06-27','2026-06-30',false,'monthly',27,950000,1900000,'active','started','2026-08-31')",
    [f.contract, f.unit, f.customer],
  );
  await db.query(
    "insert into receivables(id,building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,status) values($1,$2,$3,$4,'lease_contract',$5,'lease_rent','Old September debt','2026-09-01',950000,0,'overdue')",
    [f.oldBill, f.building, f.unit, f.customer, f.contract],
  );
  await db.query(
    "insert into payments(id,unit_id,customer_id,source_id,source_type,payment_date,amount,currency,exchange_rate_to_xof) values($1,$2,$3,$4,'lease_deposit','2026-06-27',1900000,'XOF',1)",
    [f.oldPayment, f.unit, f.customer, f.contract],
  );
  await db.query(
    "insert into ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof) values($1,$2,$3,'2026-06-27','liability_in','lease_deposit',1900000)",
    [f.building, f.unit, f.oldPayment],
  );
  await login(f.actor);
  return f;
}
async function review(contract: string, client = db) {
  return (await client.query("select public.missing_rent_periods_review_rpc($1) v", [contract]))
    .rows[0].v;
}
async function payload(f: Awaited<ReturnType<typeof seed>>) {
  return {
    expectedToken: (await review(f.contract)).token,
    periods: [
      { start: "2026-10-01", end: "2026-10-31", paidXof: 950000 },
      { start: "2026-11-01", end: "2026-11-30", paidXof: 850000 },
    ],
    amountXof: 1800000,
    paymentDate: "2026-12-08",
    paymentMethod: "cash",
    reason:
      "Synthetic explicit October payment. Prior August/September facts require independent review.",
    inputSource: "natural_language",
  };
}
async function execute(contract: string, input: unknown, id = randomUUID(), client = db) {
  return (
    await client.query("select public.collect_missing_rent_periods_rpc($1,$2,$3) v", [
      contract,
      input,
      id,
    ])
  ).rows[0].v;
}
async function status(id: string, client = db) {
  return (await client.query("select public.missing_rent_periods_status_rpc($1) v", [id])).rows[0]
    .v;
}

it("rejects the retired CIMAC project even when the employee is an administrator", async () => {
  const f = await seed(),
    input = await payload(f),
    id = randomUUID();
  await owner();
  await db.query("update projects set code='CIMAC' where id=$1", [f.project]);
  await login(f.actor);
  expect(
    (await db.query("select public.can_access_unit($1) allowed", [f.unit])).rows[0].allowed,
  ).toBe(false);
  await expect(review(f.contract)).rejects.toThrow(/missingRentPermissionDenied/);
  await expect(execute(f.contract, input, id)).rejects.toThrow(/missingRentPermissionDenied/);
  await owner();
  expect(
    (
      await db.query(
        "select count(*)::int n from private.missing_rent_periods_requests where request_id=$1",
        [id],
      )
    ).rows[0].n,
  ).toBe(0);
  expect(
    (await db.query("select count(*)::int n from payments where source_id=$1", [f.contract]))
      .rows[0].n,
  ).toBe(1);
});

it("posts October and November together, leaves 100k due and preserves September debt and coverage", async () => {
  const f = await seed(),
    before = await review(f.contract),
    input = await payload(f),
    id = randomUUID();
  const r = await execute(f.contract, input, id),
    s = await status(id);
  expect(r).toMatchObject({
    status: "completed",
    amountXof: 1800000,
    billedXof: 1900000,
    outstandingXof: 100000,
    paidThroughDate: "2026-08-31",
  });
  expect(s.currentReceivables).toHaveLength(2);
  expect(s.currentReceivables[0]).toMatchObject({
    amount_xof: 950000,
    paid_amount_xof: 950000,
    status: "paid",
    service_period_start: "2026-10-01",
    service_period_end: "2026-10-31",
    service_period_confirmed_by: f.actor,
  });
  expect(s.currentReceivables[1]).toMatchObject({
    amount_xof: 950000,
    paid_amount_xof: 850000,
    status: "partial",
    service_period_start: "2026-11-01",
    service_period_end: "2026-11-30",
  });
  expect(s.currentPayments).toHaveLength(1);
  expect(
    s.currentPayments.reduce((n: number, p: { amount: number }) => n + Number(p.amount), 0),
  ).toBe(1800000);
  for (const p of s.currentPayments)
    expect(p).toMatchObject({
      currency: "XOF",
      payment_date: "2026-12-08",
      payment_method: "cash",
      recorded_by: f.actor,
      actual_collector: null,
    });
  expect(s.currentAllocations).toHaveLength(2);
  expect(s.currentLedger).toHaveLength(1);
  const after = await review(f.contract);
  expect(after.contract).toEqual(before.contract);
  const { expectedToken, ...instruction } = input;
  expect(
    verifyMissingRentPeriods(
      s,
      {
        request: { ...instruction, requestId: id, contractId: f.contract },
        actorId: f.actor,
        input,
        review: before,
      },
      after,
      f.actor,
    ).verified,
  ).toBe(true);
  expect(after.receivables.find((x: { id: string }) => x.id === f.oldBill)).toEqual(
    before.receivables[0],
  );
  expect((await execute(f.contract, input, id)).idempotent).toBe(true);
  expect((await review(f.contract)).payments).toHaveLength(2);
  await expect(execute(f.contract, { ...input, paymentDate: "2026-12-07" }, id)).rejects.toThrow(
    "requestIdConflict",
  );
});
it.each(["finance", "rental_sales", "boss"])("rejects non-admin %s", async (role) => {
  const f = await seed(role);
  await expect(review(f.contract)).rejects.toThrow("missingRentPeriodsPermissionDenied");
});
it("rechecks service-role, project scope and protocol on status", async () => {
  const f = await seed(),
    input = await payload(f),
    id = randomUUID();
  await execute(f.contract, input, id);
  await login(f.actor, "service_role");
  await expect(status(id)).rejects.toThrow("missingRentPeriodsPermissionDenied");
  await owner();
  await db.query("update private.missing_rent_periods_protocol set enabled=false");
  await login(f.actor);
  await expect(status(id)).rejects.toThrow("missingRentPeriodsPermissionDenied");
  await owner();
  await db.query(
    "update private.missing_rent_periods_protocol set enabled=true; update projects set access_mode='restricted'",
  );
  await login(f.actor);
  await expect(status(id)).rejects.toThrow("missingRentPeriodsPermissionDenied");
});
it("rejects another actor's request", async () => {
  const f = await seed(),
    input = await payload(f),
    id = randomUUID();
  await execute(f.contract, input, id);
  await seed();
  await expect(status(id)).rejects.toThrow("missingRentPeriodsPermissionDenied");
});
it.each([
  { amountXof: 1900000 },
  { amountXof: 0 },
  { amountXof: 1.5 },
  { periods: [] },
  { periods: [{ start: "2026-10-01", end: "2026-10-31", paidXof: 1800000 }] },
  {
    periods: [
      { start: "2026-10-01", end: "2026-10-31", paidXof: 850000 },
      { start: "2026-11-01", end: "2026-11-30", paidXof: 950000 },
    ],
  },
  {
    periods: [
      { start: "2026-10-01", end: "2026-10-31", paidXof: 950000 },
      { start: "2026-12-01", end: "2026-12-31", paidXof: 850000 },
    ],
  },
  {
    periods: [
      { start: "2026-10-02", end: "2026-10-31", paidXof: 950000 },
      { start: "2026-11-01", end: "2026-11-30", paidXof: 850000 },
    ],
  },
  { periods: [{ start: "2026-10-01", end: "2026-10-32", paidXof: 950000 }] },
  { periods: [{ start: "2026-10-01", end: "2026-10-31", paidXof: 950000, amount: 1 }] },
  { paymentDate: "2099-01-01" },
  { paymentMethod: "offset" },
  { currency: "USD" },
  { coverage: { throughDate: "2026-11-30" } },
  { reason: "" },
])("rejects malformed or unbalanced input and rolls back both bills: %j", async (patch) => {
  const f = await seed(),
    input = await payload(f),
    before = await review(f.contract);
  await expect(execute(f.contract, { ...input, ...patch })).rejects.toThrow();
  expect(await review(f.contract)).toEqual(before);
});
it.each(["pending", "paid", "cancelled"])(
  "rejects a second-month bill even if %s; rolls back first-month insert",
  async (state) => {
    const f = await seed();
    await owner();
    await db.query(
      "insert into receivables(building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,status) values($1,$2,$3,'lease_contract',$4,'lease_rent','Existing','2026-11-01',950000,$5,$6)",
      [f.building, f.unit, f.customer, f.contract, state === "paid" ? 950000 : 0, state],
    );
    await login(f.actor);
    const input = await payload(f),
      before = await review(f.contract);
    await expect(execute(f.contract, input)).rejects.toThrow(
      "missingRentPeriodsExistingBillRequiresReview",
    );
    expect(await review(f.contract)).toEqual(before);
  },
);
it("rejects stale snapshots and duplicate cash", async () => {
  const f = await seed(),
    input = await payload(f);
  await owner();
  await db.query(
    "insert into payments(unit_id,customer_id,source_id,source_type,payment_date,amount,currency,exchange_rate_to_xof) values($1,$2,$3,'lease_rent','2026-12-08',1800000,'XOF',1)",
    [f.unit, f.customer, f.contract],
  );
  await login(f.actor);
  await expect(execute(f.contract, input)).rejects.toThrow("missingRentPeriodsSnapshotChanged");
  const before = await review(f.contract);
  await expect(execute(f.contract, await payload(f))).rejects.toThrow(
    "missingRentPeriodsExistingPaymentRequiresReview",
  );
  expect(await review(f.contract)).toEqual(before);
});
it("honors an explicitly confirmed lease end and preserves the rejected state", async () => {
  const f = await seed();
  await owner();
  await db.query("update lease_contracts set expected_end_confirmed=true where id=$1", [
    f.contract,
  ]);
  await login(f.actor);
  const input = await payload(f),
    before = await review(f.contract);
  await expect(execute(f.contract, input)).rejects.toThrow(
    "missingRentPeriodsContractRequiresReview",
  );
  expect(await review(f.contract)).toEqual(before);
});
it("rejects an overlapping historical service period even when its due date lies outside the new months", async () => {
  const f = await seed();
  await owner();
  await db.query(
    "update receivables set service_period_start='2026-09-01',service_period_end='2026-11-30',service_period_source='Synthetic overlap' where id=$1",
    [f.oldBill],
  );
  await login(f.actor);
  const input = await payload(f),
    before = await review(f.contract);
  await expect(execute(f.contract, input)).rejects.toThrow(
    "missingRentPeriodsExistingBillRequiresReview",
  );
  expect(await review(f.contract)).toEqual(before);
});
it("rolls back all new bills and money if the second allocation fails", async () => {
  const f = await seed(),
    input = await payload(f);
  await owner();
  await db.query(
    "create function public.test_partial_abort() returns trigger language plpgsql as $$ begin if new.amount_xof=850000 then raise exception 'syntheticSecondAllocationFailure'; end if; return new; end; $$; create trigger test_partial_abort before insert on payment_receivable_allocations for each row execute function public.test_partial_abort()",
  );
  await login(f.actor);
  const before = await review(f.contract);
  try {
    await expect(execute(f.contract, input)).rejects.toThrow("syntheticSecondAllocationFailure");
    expect(await review(f.contract)).toEqual(before);
  } finally {
    await owner();
    await db.query(
      "drop trigger test_partial_abort on payment_receivable_allocations;drop function public.test_partial_abort()",
    );
  }
});
it("serializes two requests without duplicate invoices or cash", async () => {
  const f = await seed(),
    input = await payload(f),
    other = await cluster.connect();
  await login(f.actor, "authenticated", other);
  const r = await Promise.allSettled([
    execute(f.contract, input),
    execute(f.contract, input, randomUUID(), other),
  ]);
  expect(r.filter((x) => x.status === "fulfilled")).toHaveLength(1);
  expect((await review(f.contract)).payments).toHaveLength(2);
  await other.end();
});
