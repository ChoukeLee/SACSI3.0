import { randomUUID } from "node:crypto";
import { afterAll, expect, it } from "vitest";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import { installApplicationRebuild, applicationMigrationSql } from "./helpers/application-rebuild";

let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>;
afterAll(async () => {
  await cluster?.close();
});
it("upgrades without changing records, function access, or prior completed request replay", async () => {
  cluster = await createNativePaymentPostgres();
  const db = await cluster.connect(),
    file = "20261130105908_daily_in_house_backfill.sql";
  await installApplicationRebuild(db, { beforeMigration: file });
  const actor = randomUUID(),
    project = randomUUID(),
    building = randomUUID(),
    unit = randomUUID(),
    agent = randomUUID(),
    request = randomUUID();
  await db.query("insert into auth.users(id) values($1)", [actor]);
  await db.query("insert into user_profiles(id,role,display_name) values($1,'admin','Synthetic')", [
    actor,
  ]);
  await db.query(
    "insert into projects(id,code,display_name,allows_daily_rental) values($1::uuid,$1::text,'Synthetic',true)",
    [project],
  );
  await db.query(
    "insert into buildings(id,project_id,code,display_name) values($1::uuid,$2,$1::text,'Synthetic')",
    [building, project],
  );
  await db.query(
    "insert into units(id,building_id,code,unit_no,floor_label) values($1::uuid,$2,$1::text,'204','2F')",
    [unit, building],
  );
  await db.query("insert into customers(id,name) values($1,'黄姐')", [agent]);
  await db.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: actor, role: "authenticated" }),
  ]);
  const input = {
    unitId: unit,
    customerId: agent,
    checkIn: "2026-01-01",
    checkOut: "2026-01-02",
    nightlyPriceXof: 40000,
    prepaidAmountXof: 40000,
    paymentDate: "2026-01-03",
    paymentMethod: "cash",
    reason: "Synthetic completed backfill",
  };
  const call = async () => {
    await db.query("set role authenticated");
    return (
      await db.query("select finance_operation_rpc('daily_backfill',$1,$2) result", [
        input,
        request,
      ])
    ).rows[0].result;
  };
  expect((await call()).success).toBe(true);
  // New clients cannot accidentally use the old completed-backfill branch.
  await expect(
    db.query("select finance_operation_rpc('daily_backfill_in_house',$1,$2)", [
      { ...input, stayStatus: "checked_in" },
      randomUUID(),
    ]),
  ).rejects.toThrow("invalidFinanceOperation");
  const snapshot = async () => {
    await db.query("reset role");
    return (
      await db.query(`select jsonb_build_object(
      'unit',(select jsonb_agg(to_jsonb(u) order by id) from units u),
      'booking',(select jsonb_agg(to_jsonb(b) order by id) from daily_bookings b),
      'receivable',(select jsonb_agg(to_jsonb(r) order by id) from receivables r),
      'payment',(select jsonb_agg(to_jsonb(p) order by id) from payments p),
      'ledger',(select jsonb_agg(to_jsonb(l) order by id) from ledger_entries l),
      'cleaning',(select jsonb_agg(to_jsonb(c) order by id) from cleaning_tasks c),
      'audit',(select jsonb_agg(to_jsonb(a) order by id) from audit_logs a),
      'requests',(select jsonb_agg(to_jsonb(q) order by request_id) from private.finance_operation_requests q),
      'functions',(select jsonb_agg(jsonb_build_array(oid::regprocedure::text,proacl::text,proowner,prosecdef,proconfig) order by oid)
        from pg_proc where oid in ('private.finance_operation(text,jsonb,uuid)'::regprocedure,'public.finance_operation_rpc(text,jsonb,uuid)'::regprocedure))) s`)
    ).rows[0].s;
  };
  const before = await snapshot();
  await db.query(applicationMigrationSql(file));
  expect(await snapshot()).toEqual(before);
  expect((await call()).idempotent).toBe(true);
  expect(await snapshot()).toEqual(before);
}, 45000);
