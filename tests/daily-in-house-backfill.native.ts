import { randomUUID } from "node:crypto";
import { beforeAll, afterAll, it, expect } from "vitest";
import type pg from "pg";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import { installApplicationRebuild } from "./helpers/application-rebuild";

let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>, db: pg.Client;
let today: string, yesterday: string, tomorrow: string, later: string, earlier: string;
beforeAll(async () => {
  cluster = await createNativePaymentPostgres();
  db = await cluster.connect();
  await installApplicationRebuild(db);
  const dates = (
    await db.query(`select current_date::text today, (current_date-1)::text yesterday,
    (current_date+1)::text tomorrow, (current_date+3)::text later, (current_date-3)::text earlier`)
  ).rows[0];
  ({ today, yesterday, tomorrow, later, earlier } = dates);
}, 45000);
afterAll(async () => {
  await cluster?.close();
});
async function owner(sql: string, args: unknown[] = []) {
  await db.query("reset role");
  return db.query(sql, args);
}
async function login(actor: string, client = db) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: actor, role: "authenticated" }),
  ]);
  await client.query("set role authenticated");
}
async function seed(role = "admin") {
  const actor = randomUUID(),
    project = randomUUID(),
    building = randomUUID(),
    unit = randomUUID(),
    agent = randomUUID();
  await owner("insert into auth.users(id) values($1)", [actor]);
  await db.query("insert into user_profiles(id,role,display_name) values($1,$2,'Synthetic')", [
    actor,
    role,
  ]);
  await db.query(
    "insert into projects(id,code,display_name,allows_sale,allows_daily_rental) values($1::uuid,$1::text,'Synthetic',true,true)",
    [project],
  );
  await db.query(
    "insert into buildings(id,project_id,code,display_name) values($1::uuid,$2,$1::text,'Synthetic')",
    [building, project],
  );
  await db.query(
    "insert into units(id,building_id,code,unit_no,floor_label,status) values($1::uuid,$2,$1::text,'1002','10F','reserved')",
    [unit, building],
  );
  await db.query(
    "insert into unit_business_flags(unit_id,business_type,is_enabled) values($1,'daily_rental',true)",
    [unit],
  );
  await db.query("insert into customers(id,name) values($1,'振咏')", [agent]);
  return { actor, project, building, unit, agent };
}
type Fixture = Awaited<ReturnType<typeof seed>>;
function payload(f: Fixture, extra: Record<string, unknown> = {}) {
  return {
    unitId: f.unit,
    customerId: f.agent,
    checkIn: yesterday,
    checkOut: today,
    nightlyPriceXof: 40000,
    prepaidAmountXof: 40000,
    paymentDate: today,
    paymentMethod: "cash",
    stayStatus: "checked_in",
    reason: "Synthetic missed check-in",
    notes: "Synthetic note",
    ...extra,
  };
}
async function call(f: Fixture, input = payload(f), id = randomUUID(), client = db) {
  await login(f.actor, client);
  const operation =
    input.stayStatus === undefined || input.stayStatus === "checked_out"
      ? "daily_backfill"
      : "daily_backfill_in_house";
  return (
    await client.query("select public.finance_operation_rpc($1,$2,$3) result", [
      operation,
      input,
      id,
    ])
  ).rows[0].result;
}
async function snapshot(f: Fixture) {
  return (
    await owner(
      `select jsonb_build_object(
    'unit',(select to_jsonb(u) from units u where id=$1),
    'booking',(select jsonb_agg(to_jsonb(b) order by id) from daily_bookings b where unit_id=$1),
    'receivable',(select jsonb_agg(to_jsonb(r) order by id) from receivables r where unit_id=$1),
    'payment',(select jsonb_agg(to_jsonb(p) order by id) from payments p where unit_id=$1),
    'ledger',(select jsonb_agg(to_jsonb(l) order by id) from ledger_entries l where unit_id=$1),
    'cleaning',(select jsonb_agg(to_jsonb(c) order by id) from cleaning_tasks c where unit_id=$1),
    'requests',(select jsonb_agg(to_jsonb(q) order by request_id) from private.finance_operation_requests q where actor_id=$2),
    'audit',(select jsonb_agg(to_jsonb(a) order by id) from audit_logs a where actor_id=$2)) s`,
      [f.unit, f.actor],
    )
  ).rows[0].s;
}
async function existing(f: Fixture, status = "confirmed", checkIn = tomorrow, checkOut = later) {
  return (
    await owner(
      `insert into daily_bookings(unit_id,customer_id,check_in,check_out,checkout_mode,
    nightly_price_xof,total_amount_xof,final_amount_xof,prepaid_amount_xof,status,actual_check_out)
    values($1,$2,$3,$4,'fixed',40000,80000,80000,0,$5,case when $5='checked_out' then $4::date end) returning id`,
      [f.unit, f.agent, checkIn, checkOut, status],
    )
  ).rows[0].id;
}

it("posts a paid, still-occupied past arrival atomically and preserves old/future bookings", async () => {
  const f = await seed(),
    id = randomUUID();
  await existing(f);
  await existing(f, "checked_out", earlier, yesterday);
  const before = await snapshot(f);
  const result = await call(f, payload(f), id);
  expect(result).toMatchObject({ success: true, idempotent: false });
  expect(result.data.booking).toMatchObject({
    status: "checked_in",
    actual_check_out: null,
    check_in: yesterday,
    check_out: today,
    nightly_price_xof: 40000,
    final_amount_xof: 40000,
    prepaid_amount_xof: 40000,
    billing_status: "prepaid",
    creation_request_id: id,
    notes: "[历史补录] Synthetic missed check-in — Synthetic note",
  });
  expect(result.data.unit.status).toBe("daily_occupied");
  expect(result.data.receivables).toHaveLength(1);
  expect(result.data.receivables[0]).toMatchObject({
    amount_xof: 40000,
    paid_amount_xof: 40000,
    status: "paid",
  });
  expect(result.data.payments).toHaveLength(1);
  expect(result.data.payments[0]).toMatchObject({
    amount: 40000,
    currency: "XOF",
    payment_date: today,
    payment_method: "cash",
    actual_collector: null,
    recorded_by: f.actor,
  });
  const after = await snapshot(f);
  expect(after.cleaning).toEqual(before.cleaning);
  expect(after.booking.filter((b: { id: string }) => b.id !== result.data.booking.id)).toEqual(
    before.booking,
  );
  expect(after.ledger).toHaveLength(1);
  expect(after.ledger[0]).toMatchObject({
    payment_id: result.data.payments[0].id,
    entry_date: today,
    amount_xof: 40000,
  });
  const allocation = (
    await owner(
      "select amount_xof,actor_id,request_id from payment_receivable_allocations where payment_id=$1",
      [result.data.payments[0].id],
    )
  ).rows;
  expect(allocation).toEqual([{ amount_xof: "40000.00", actor_id: f.actor, request_id: id }]);
  expect(after.audit).toEqual([
    expect.objectContaining({
      actor_id: f.actor,
      action: "daily_booking_backfill",
      metadata: expect.objectContaining({
        request_id: id,
        input: expect.objectContaining({ stayStatus: "checked_in" }),
      }),
    }),
  ]);
  expect((await call(f, payload(f), id)).idempotent).toBe(true);
  expect(await snapshot(f)).toEqual(after);
  await expect(call(f, payload(f, { nightlyPriceXof: 50000 }), id)).rejects.toThrow(
    "requestIdConflict",
  );
});

it("supports an unpaid multi-night stay and does not invent money", async () => {
  const f = await seed();
  const result = await call(
    f,
    payload(f, {
      checkOut: tomorrow,
      prepaidAmountXof: 0,
      paymentDate: undefined,
      paymentMethod: undefined,
    }),
  );
  expect(result.data.booking).toMatchObject({
    status: "checked_in",
    actual_check_out: null,
    final_amount_xof: 80000,
    prepaid_amount_xof: 0,
  });
  expect(result.data.payments).toEqual([]);
  const after = await snapshot(f);
  expect(after.ledger).toBeNull();
});

it("rejects using either backfill operation with the other operation's stay state", async () => {
  const f = await seed();
  await login(f.actor);
  await expect(
    db.query("select finance_operation_rpc('daily_backfill',$1,$2)", [payload(f), randomUUID()]),
  ).rejects.toThrow("invalidBackfillPayload");
  await expect(
    db.query("select finance_operation_rpc('daily_backfill_in_house',$1,$2)", [
      payload(f, { stayStatus: "checked_out" }),
      randomUUID(),
    ]),
  ).rejects.toThrow("invalidBackfillPayload");
  expect((await snapshot(f)).booking).toBeNull();
});

it("keeps the real receipt date and bank transfer separate from the stay dates", async () => {
  const f = await seed();
  const result = await call(
    f,
    payload(f, { paymentDate: earlier, paymentMethod: "bank_transfer", prepaidAmountXof: 10000 }),
  );
  expect(result.data.payments[0]).toMatchObject({
    payment_date: earlier,
    payment_method: "bank_transfer",
    amount: 10000,
  });
  expect((await snapshot(f)).ledger[0].entry_date).toBe(earlier);
});

it("preserves ended-backfill semantics and replay for payloads omitting the new field", async () => {
  const f = await seed(),
    before = await snapshot(f),
    id = randomUUID();
  const input = payload(f, { stayStatus: undefined });
  const result = await call(f, input, id);
  expect(result.data.booking).toMatchObject({
    status: "checked_out",
    actual_check_out: today,
    final_amount_xof: 40000,
  });
  const after = await snapshot(f);
  expect(after.unit).toEqual(before.unit);
  expect(after.cleaning).toEqual(before.cleaning);
  expect((await call(f, input, id)).idempotent).toBe(true);
});

it.each([
  [{ checkIn: "today" }, "invalidBackfillPayload"],
  [{ checkOut: "yesterday", checkIn: "earlier" }, "invalidBackfillPayload"],
  [{ stayStatus: "pending_review" }, "invalidBackfillPayload"],
  [{ stayStatus: null }, "invalidBackfillPayload"],
  [{ prepaidAmountXof: 40001 }, "paymentExceedsOutstanding"],
  [{ paymentDate: "tomorrow" }, "backfillPaymentDateInvalid"],
  [{ paymentMethod: null }, "backfillPaymentFactsRequired"],
  [{ nightlyPriceXof: 40000.5 }, "invalidBackfillPayload"],
] as const)("rejects invalid backfill facts without effects: %j", async (changes, error) => {
  const f = await seed(),
    before = await snapshot(f);
  const dates: Record<string, string> = { today, yesterday, tomorrow, earlier };
  const resolved = Object.fromEntries(
    Object.entries(changes).map(([k, v]) => [k, typeof v === "string" ? (dates[v] ?? v) : v]),
  );
  await expect(call(f, payload(f, resolved))).rejects.toThrow(error);
  expect(await snapshot(f)).toEqual(before);
});

it.each(["maintenance", "locked", "cleaning_pending", "daily_occupied"])(
  "rejects unavailable current room state %s",
  async (status) => {
    const f = await seed();
    await owner("update units set status=$2::public.unit_status where id=$1", [f.unit, status]);
    const before = await snapshot(f);
    await expect(call(f)).rejects.toThrow();
    expect(await snapshot(f)).toEqual(before);
  },
);

it.each(["disabled", "condition", "cleaning", "overlap", "checked_in", "lease", "agent"])(
  "rejects live business conflicts (%s) atomically",
  async (kind) => {
    const f = await seed();
    if (kind === "disabled")
      await owner("update unit_business_flags set is_enabled=false where unit_id=$1", [f.unit]);
    if (kind === "condition")
      await owner("update units set operational_condition='maintenance' where id=$1", [f.unit]);
    if (kind === "cleaning")
      await owner("insert into cleaning_tasks(unit_id,is_completed) values($1,false)", [f.unit]);
    if (kind === "overlap") await existing(f, "confirmed", yesterday, tomorrow);
    if (kind === "checked_in") await existing(f, "checked_in", earlier, yesterday);
    if (kind === "agent")
      await owner("update customers set is_blacklisted=true where id=$1", [f.agent]);
    if (kind === "lease")
      await owner(
        `insert into lease_contracts(unit_id,customer_id,contract_no,start_date,expected_end_date,
    monthly_rent_xof,deposit_amount_xof,payment_cycle,payment_day,status) values($1,$2,$3,current_date-10,current_date+20,100000,100000,'monthly',1,'active')`,
        [f.unit, f.agent, randomUUID()],
      );
    const before = await snapshot(f);
    await expect(call(f)).rejects.toThrow();
    expect(await snapshot(f)).toEqual(before);
  },
);

it("retains sold ownership when explicitly enabled for daily management", async () => {
  const f = await seed();
  await owner("update units set status='sold' where id=$1", [f.unit]);
  expect((await call(f)).data.unit.status).toBe("sold");
});

it("checks the current role and project scope before returning a saved result", async () => {
  const f = await seed(),
    id = randomUUID();
  await call(f, payload(f), id);
  await owner("update user_profiles set role='front_desk' where id=$1", [f.actor]);
  await expect(call(f, payload(f), id)).rejects.toThrow("financePermissionDenied");
  await owner("update user_profiles set role='admin' where id=$1", [f.actor]);
  await db.query("update projects set code='CIMAC',access_mode='restricted' where id=$1", [
    f.project,
  ]);
  await expect(call(f, payload(f), id)).rejects.toThrow("financeAccessDenied");
});

it("rolls back occupancy, money and requests when the final audit write fails", async () => {
  const f = await seed(),
    before = await snapshot(f),
    id = randomUUID();
  await owner(`create function private.reject_in_house_test_audit() returns trigger language plpgsql as $$
    begin if new.metadata->'input'->>'unitId'='${f.unit}' then raise exception 'synthetic_audit_failure'; end if; return new; end $$;
    create trigger reject_in_house_test_audit before insert on audit_logs for each row execute function private.reject_in_house_test_audit()`);
  try {
    await expect(call(f, payload(f), id)).rejects.toThrow("synthetic_audit_failure");
    expect(await snapshot(f)).toEqual(before);
  } finally {
    await owner(
      "drop trigger reject_in_house_test_audit on audit_logs; drop function private.reject_in_house_test_audit()",
    );
  }
  expect((await call(f, payload(f), id)).success).toBe(true);
});

it("serializes independent duplicate submissions for the same occupied room", async () => {
  const f = await seed(),
    clients = await Promise.all([cluster.connect(), cluster.connect()]);
  try {
    const results = await Promise.allSettled(
      clients.map((client) => call(f, payload(f), randomUUID(), client)),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    expect((await snapshot(f)).payment).toHaveLength(1);
  } finally {
    for (const client of clients) await client.end();
  }
});
