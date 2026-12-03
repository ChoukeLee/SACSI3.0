import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { installApplicationRebuild } from "./helpers/application-rebuild";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";

const actor = randomUUID();
let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>;
let db: pg.Client;
let sacsiProject: string;
let cimacProject: string;

beforeAll(async () => {
  cluster = await createNativePaymentPostgres();
  db = await cluster.connect();
  await installApplicationRebuild(db);
  await db.query("insert into auth.users(id,email) values($1,'billing@test.invalid')", [actor]);
  await db.query(
    "insert into public.user_profiles(id,role,display_name) values($1,'admin','Synthetic billing operator')",
    [actor],
  );
  const projects = (
    await db.query<{ id: string; code: string }>(
      "insert into public.projects(code,display_name,allows_long_lease) values ('SACSI','Synthetic SACSI',true),('CIMAC','Synthetic CIMAC',true) returning id,code",
    )
  ).rows;
  sacsiProject = projects.find(({ code }) => code === "SACSI")!.id;
  cimacProject = projects.find(({ code }) => code === "CIMAC")!.id;
}, 60000);

afterAll(async () => {
  await cluster?.close();
});

async function owner() {
  await db.query("reset role");
  await db.query("select set_config('request.jwt.claims','{}',false)");
}

async function login() {
  await db.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: actor, role: "authenticated" }),
  ]);
  await db.query("set role authenticated");
}

type Fixture = {
  building: string;
  unit: string;
  customer: string;
  contract: string;
  currency: "XOF" | "USD" | "CNY";
};

type FixtureTerms = {
  scope?: "apartment" | "office" | "cimac";
  buildingCode?: string;
  cycle?: string;
  day?: number;
  dayConfirmed?: boolean;
  start?: string;
  through?: string;
  end?: string;
  endConfirmed?: boolean;
  currency?: Fixture["currency"];
  sourceReference?: string;
};

async function seed({
  scope = "apartment",
  buildingCode,
  cycle = "monthly",
  day = 1,
  dayConfirmed = false,
  start = "2025-01-01",
  through = "2026-11-30",
  end = "2028-12-31",
  endConfirmed = true,
  currency = "XOF",
  sourceReference = "Synthetic original rent terms",
}: FixtureTerms = {}): Promise<Fixture> {
  await owner();
  const fixture = {
    building: randomUUID(),
    unit: randomUUID(),
    customer: randomUUID(),
    contract: randomUUID(),
    currency,
  };
  await db.query(
    "insert into public.buildings(id,project_id,code,display_name) values($1,$2,$3,'Synthetic apartments')",
    [
      fixture.building,
      scope === "cimac" ? cimacProject : sacsiProject,
      buildingCode ?? fixture.building,
    ],
  );
  await db.query(
    "insert into public.units(id,building_id,code,unit_no,floor_label,kind,asset_subtype,status) values($1::uuid,$2,$1::text,'608','6F',$3,$4,'leased')",
    [
      fixture.unit,
      fixture.building,
      scope === "office" ? "office" : "apartment",
      scope === "office" ? "office" : "apartment",
    ],
  );
  await db.query("insert into public.customers(id,name) values($1,'Synthetic tenant')", [
    fixture.customer,
  ]);
  await db.query(
    "insert into public.lease_contracts(id,unit_id,customer_id,contract_no,start_date,expected_end_date,expected_end_confirmed,paid_through_date,payment_cycle,payment_day,monthly_rent_xof,rent_currency,monthly_rent_amount,status,commencement_state,source_reference) values($1::uuid,$2,$3,$1::text,$4,$5,$6,$7,$8,$9,$10,$11,$12,'active','started',$13)",
    [
      fixture.contract,
      fixture.unit,
      fixture.customer,
      start,
      end,
      endConfirmed,
      through,
      cycle,
      day,
      currency === "XOF" ? 650000 : 0,
      currency,
      currency === "XOF" ? null : 3200,
      sourceReference,
    ],
  );
  if (dayConfirmed) {
    await db.query("update public.lease_contracts set payment_day_confirmed=true where id=$1", [
      fixture.contract,
    ]);
  }
  return fixture;
}

async function seedBill(
  f: Fixture,
  due: string,
  start: string | null,
  end: string | null,
  amount: number,
  status: "pending" | "paid" = "pending",
) {
  const id = randomUUID();
  const native = f.currency !== "XOF";
  await db.query(
    "insert into public.receivables(id,building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,currency,amount_native,paid_amount_native,status,service_period_start,service_period_end,service_period_source) values($1,$2,$3,$4,'lease_contract',$5,'lease_rent','Synthetic existing bill',$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)",
    [
      id,
      f.building,
      f.unit,
      f.customer,
      f.contract,
      due,
      native ? 0 : amount,
      !native && status === "paid" ? amount : 0,
      f.currency,
      native ? amount : null,
      native ? (status === "paid" ? amount : 0) : null,
      status,
      start,
      end,
      start ? "Synthetic verified service period" : null,
    ],
  );
  return id;
}

async function schedule(f: Fixture, client = db) {
  return (
    await client.query<{ id: string | null }>(
      "select private.ensure_sacsi11_monthly_rent_bill($1) as id",
      [f.contract],
    )
  ).rows[0].id;
}

async function bills(f: Fixture) {
  return (
    await db.query(
      "select id,due_date::text due,service_period_start::text start,service_period_end::text finish,currency,amount_xof::text xof,paid_amount_xof::text paid_xof,amount_native::text native,paid_amount_native::text paid_native,status from public.receivables where source_type='lease_contract' and source_id=$1 and category='lease_rent' order by due_date,id",
      [f.contract],
    )
  ).rows;
}

async function snapshot(f: Fixture, requestId: string) {
  return (
    await db.query(
      "select jsonb_build_object('contract',(select to_jsonb(c) from public.lease_contracts c where id=$1),'bills',(select jsonb_agg(to_jsonb(r) order by r.id) from public.receivables r where r.source_id=$1),'payments',(select jsonb_agg(to_jsonb(p) order by p.id) from public.payments p where p.source_id=$1),'ledger',(select jsonb_agg(to_jsonb(e) order by e.id) from public.ledger_entries e join public.payments p on p.id=e.payment_id where p.source_id=$1),'audit',(select jsonb_agg(to_jsonb(a) order by a.id) from public.audit_logs a where a.metadata->>'request_id'=$2)) result",
      [f.contract, requestId],
    )
  ).rows[0].result;
}

it("schedules new unmarked apartments and clamps a payment day of 31 in February", async () => {
  const f = await seed({ start: "2025-01-31", through: "2026-02-27", day: 31, dayConfirmed: true });
  const other = await cluster.connect();
  try {
    await Promise.all([schedule(f), schedule(f, other)]);
  } finally {
    await other.end();
  }
  expect(await bills(f)).toEqual([
    expect.objectContaining({
      due: "2026-02-28",
      start: "2026-02-28",
      finish: "2026-03-30",
      currency: "XOF",
      xof: "650000.00",
      paid_xof: "0.00",
      native: null,
    }),
  ]);
});

it.each([
  { cycle: "two_months", currency: "XOF", finish: "2027-01-31", xof: "1300000.00", native: null },
  { cycle: "quarterly", currency: "XOF", finish: "2027-02-28", xof: "1950000.00", native: null },
  { cycle: "semiannual", currency: "CNY", finish: "2027-05-31", xof: "0.00", native: "19200.00" },
  { cycle: "annual", currency: "USD", finish: "2027-11-30", xof: "0.00", native: "38400.00" },
] as const)("preserves $cycle terms and $currency denomination", async (test) => {
  const f = await seed({ cycle: test.cycle, currency: test.currency, day: 21, dayConfirmed: true });
  expect(await schedule(f)).not.toBeNull();
  expect(await bills(f)).toEqual([
    expect.objectContaining({
      due: "2026-12-21",
      start: "2026-12-01",
      finish: test.finish,
      currency: test.currency,
      xof: test.xof,
      native: test.native,
      paid_xof: "0.00",
      paid_native: test.currency === "XOF" ? null : "0.00",
    }),
  ]);
});

it("uses the day after paid-through unless the lease has an agreed payment date", async () => {
  const imported = await seed({ day: 31 });
  const agreed = await seed({ day: 31, dayConfirmed: true });
  await schedule(imported);
  await schedule(agreed);
  expect(await bills(imported)).toEqual([
    expect.objectContaining({ due: "2026-12-01", start: "2026-12-01", finish: "2026-12-31" }),
  ]);
  expect(await bills(agreed)).toEqual([
    expect.objectContaining({ due: "2026-12-31", start: "2026-12-01", finish: "2026-12-31" }),
  ]);
});

it.each([false, true])(
  "applies the same rule when creating an apartment lease (agreement %s)",
  async (confirmed) => {
    const f = await seed();
    await db.query("delete from public.lease_contracts where id=$1", [f.contract]);
    await db.query(
      "update public.units set status='available',occupancy_verified=true where id=$1",
      [f.unit],
    );
    await login();
    const created = (
      await db.query("select public.lease_lifecycle_rpc('create',$1,$2) result", [
        {
          unitId: f.unit,
          customerId: f.customer,
          startDate: "2026-10-23",
          expectedEndDate: "2026-12-22",
          paymentCycle: "monthly",
          paymentDay: 31,
          paymentDayConfirmed: confirmed,
          monthlyRentXof: 650000,
          depositAmountXof: 0,
          rentFreeDays: 0,
          status: "active",
        },
        randomUUID(),
      ])
    ).rows[0].result.data;
    expect(created.payment_day_confirmed).toBe(confirmed);
    await owner();
    const scheduled = await bills({ ...f, contract: created.id });
    expect(scheduled.map((r) => [r.due, r.start])).toEqual([
      [confirmed ? "2026-10-31" : "2026-10-23", "2026-10-23"],
      [confirmed ? "2026-11-30" : "2026-11-23", "2026-11-23"],
    ]);
  },
);

it("preserves the confirmed end date, scope, and existing conflicting billing", async () => {
  for (const terms of [
    { scope: "office" },
    { scope: "cimac" },
    { end: "2026-11-30" },
    { cycle: "quarterly", end: "2027-01-05" },
  ] as const) {
    const f = await seed(terms);
    expect(await schedule(f)).toBeNull();
    expect(await bills(f)).toEqual([]);
  }
  const staleExpectedEnd = await seed({ end: "2026-11-30", endConfirmed: false });
  expect(await schedule(staleExpectedEnd)).not.toBeNull();

  const overlapping = await seed();
  const existing = await seedBill(
    overlapping,
    "2026-11-15",
    "2026-11-15",
    "2026-12-14",
    650000,
    "paid",
  );
  await schedule(overlapping);
  expect(await bills(overlapping)).toEqual([
    expect.objectContaining({ id: existing, status: "paid" }),
  ]);

  const legacy = await seed();
  const undated = await seedBill(legacy, "2026-11-15", null, null, 650000);
  await schedule(legacy);
  expect(await bills(legacy)).toEqual([expect.objectContaining({ id: undated, start: null })]);
});

it.each([
  ["2026-11-30", "2026-12-30"],
  ["2026-12-02", "2027-01-01"],
  ["2027-01-01", "2027-01-31"],
])("holds both scheduling paths when an existing period starts %s", async (start, finish) => {
  const f = await seed({ end: "2027-02-28", day: 15, dayConfirmed: true });
  const existing = await seedBill(f, "2027-01-15", start, finish, 650000);

  expect(await schedule(f)).toBeNull();
  const result = await db.query("select private.generate_lease_schedule($1) as created", [
    f.contract,
  ]);
  expect(result.rows[0].created).toBe(0);
  expect(await bills(f)).toEqual([expect.objectContaining({ id: existing, start, finish })]);
});

it("reuses an exact current period and fills the next cycle using the agreed due date", async () => {
  const f = await seed({ end: "2027-01-31", day: 15, dayConfirmed: true });
  const existing = await seedBill(f, "2026-12-15", "2026-12-01", "2026-12-31", 650000);

  const result = await db.query("select private.generate_lease_schedule($1) as created", [
    f.contract,
  ]);
  expect(result.rows[0].created).toBe(1);
  expect(await bills(f)).toEqual([
    expect.objectContaining({ id: existing, due: "2026-12-15", start: "2026-12-01" }),
    expect.objectContaining({ due: "2027-01-15", start: "2027-01-01", finish: "2027-01-31" }),
  ]);
});

it("retains prior opt-ins for marked non-apartment leases in SACSI7", async () => {
  const f = await seed({
    scope: "office",
    buildingCode: "SACSI7",
    sourceReference: "【月付排账】用户已确认的历史按月排账",
  });
  expect(await schedule(f)).not.toBeNull();
  expect(await bills(f)).toEqual([
    expect.objectContaining({
      due: "2026-12-01",
      start: "2026-12-01",
      finish: "2026-12-31",
      xof: "650000.00",
    }),
  ]);
});

it("creates the next bill exactly once after a verified advance through the shared collection RPC", async () => {
  const f = await seed({ through: "2026-08-31" });
  const current = await seedBill(f, "2026-09-01", "2026-09-01", "2026-09-30", 650000);
  const stamp = (
    await db.query(
      "select to_jsonb(c)->>'updated_at' stamp from public.lease_contracts c where id=$1",
      [f.contract],
    )
  ).rows[0].stamp;
  const input = {
    contractId: f.contract,
    paymentDate: "2026-09-02",
    amount: 650000,
    currency: "XOF",
    paymentMethod: "cash",
    allocations: [{ receivableId: current, expectedOutstanding: 650000, amount: 650000 }],
    coverage: {
      expectedPaidThroughDate: "2026-08-31",
      expectedContractUpdatedAt: stamp,
      throughDate: "2026-09-30",
      receivableIds: [current],
    },
  };
  const requestId = randomUUID();
  await login();
  const collect = async () =>
    (await db.query("select public.lease_collection_rpc($1,$2) result", [input, requestId])).rows[0]
      .result;
  const result = await collect();
  expect(result).toMatchObject({ success: true, paidThroughAfter: "2026-09-30" });
  expect(await collect()).toEqual({ ...result, idempotent: true });
  await owner();
  const [settled, next] = await bills(f);
  expect(settled).toMatchObject({ id: current, status: "paid", paid_xof: "650000.00" });
  expect(next).toMatchObject({
    id: result.nextRentReceivableId,
    due: "2026-10-01",
    start: "2026-10-01",
    finish: "2026-10-31",
    paid_xof: "0.00",
  });
  expect(await bills(f)).toHaveLength(2);
  expect(await snapshot(f, requestId)).toMatchObject({
    payments: [expect.objectContaining({ amount: 650000, currency: "XOF" })],
    ledger: [expect.objectContaining({ amount_xof: 650000 })],
    audit: [
      expect.objectContaining({
        metadata: expect.objectContaining({ no_receivables_created: false }),
      }),
    ],
  });
});

it("does not auto-bill a manual native coverage edit without collection evidence", async () => {
  const f = await seed({ currency: "USD", through: "2026-10-31" });
  await login();
  const edit = await db.query(
    "update public.lease_contracts set paid_through_date='2026-11-30' where id=$1 returning paid_through_date::text as cutoff",
    [f.contract],
  );
  expect(edit.rows).toEqual([{ cutoff: "2026-11-30" }]);
  await owner();
  expect(await bills(f)).toEqual([]);
});

async function collectLegacyNative(f: Fixture, requestId: string) {
  return (
    await db.query(
      "select public.record_native_lease_rent_rpc($1,'2026-06-02',19200,'USD','2026-11-30','bank_transfer','Synthetic native payment',null,$2) result",
      [f.contract, requestId],
    )
  ).rows[0].result;
}

it("does not reuse an older native receipt to justify a manual coverage advance", async () => {
  const f = await seed({
    currency: "USD",
    cycle: "semiannual",
    through: "2026-05-31",
    end: "2026-11-30",
  });
  const current = await seedBill(f, "2026-06-01", "2026-06-01", "2026-11-30", 19200);
  const requestId = randomUUID();
  await login();
  const receipt = await collectLegacyNative(f, requestId);
  expect(receipt).toMatchObject({ success: true });
  await owner();
  expect(await bills(f)).toEqual([expect.objectContaining({ id: current, status: "paid" })]);

  // The older receipt already settled an earlier configuration of this lease.
  await db.query(
    "update public.lease_contracts set expected_end_date='2028-12-31',paid_through_date='2026-05-31' where id=$1",
    [f.contract],
  );
  await login();
  await db.query("begin");
  try {
    const edit = await db.query(
      "update public.lease_contracts set paid_through_date='2026-11-30' where id=$1 returning id",
      [f.contract],
    );
    expect(edit.rowCount).toBe(1);
    await db.query(
      "insert into public.audit_logs(actor_id,action,entity_type,entity_id,metadata) values($1,'create','native_lease_rent',$2,jsonb_build_object('contract_id',$3::text,'paid_through_date','2026-11-30','request_id',$4::text))",
      [actor, receipt.payment_id, f.contract, requestId],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  await owner();
  expect(await bills(f)).toEqual([expect.objectContaining({ id: current, status: "paid" })]);
});

it("rolls back native payment, coverage and invoice when next-bill insertion fails", async () => {
  const f = await seed({ currency: "USD", cycle: "semiannual", through: "2026-05-31" });
  const current = await seedBill(f, "2026-06-01", "2026-06-01", "2026-11-30", 19200);
  const requestId = randomUUID();
  const before = await snapshot(f, requestId);
  await db.query(
    "create function private.reject_test_next_bill() returns trigger language plpgsql as $$ begin if new.source_id=TG_ARGV[0]::uuid then raise exception 'synthetic_next_bill_failure'; end if; return new; end $$",
  );
  await db.query(
    "create trigger reject_test_next_bill before insert on public.receivables for each row execute function private.reject_test_next_bill('" +
      f.contract +
      "')",
  );
  const collect = () => collectLegacyNative(f, requestId);
  try {
    await login();
    await expect(collect()).rejects.toThrow("synthetic_next_bill_failure");
  } finally {
    await owner();
    await db.query("drop trigger reject_test_next_bill on public.receivables");
    await db.query("drop function private.reject_test_next_bill()");
  }
  expect(await snapshot(f, requestId)).toEqual(before);

  await login();
  const result = await collect();
  expect(result).toMatchObject({ success: true, idempotent: false });
  expect(await collect()).toMatchObject({ payment_id: result.payment_id, idempotent: true });
  await owner();
  expect(await bills(f)).toEqual([
    expect.objectContaining({ id: current, status: "paid", paid_native: "19200.00" }),
    expect.objectContaining({
      start: "2026-12-01",
      finish: "2027-05-31",
      due: "2026-12-01",
      currency: "USD",
      native: "19200.00",
      paid_native: "0.00",
      xof: "0.00",
    }),
  ]);
  expect(await snapshot(f, requestId)).toMatchObject({
    payments: [
      expect.objectContaining({ currency: "USD", native_settlement: true, amount: 19200 }),
    ],
    ledger: [expect.objectContaining({ currency: "USD", amount_xof: 0, amount_native: 19200 })],
  });
});
