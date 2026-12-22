import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { applicationMigrationSql, installApplicationRebuild } from "./helpers/application-rebuild";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";

it("archives an accessible park without rewriting the employee, shared client, payments or audit", async () => {
  const cluster = await createNativePaymentPostgres();
  try {
    const db = await cluster.connect();
    const first = "20261222142810_sacsi_customer_archive_boundary.sql";
    const last = "20261222142932_retire_cimac_workspace.sql";
    await installApplicationRebuild(db, { beforeMigration: first });
    const actor = randomUUID(),
      customer = randomUUID(),
      current = randomUUID(),
      archived = randomUUID();
    await db.query("insert into auth.users(id,email) values ($1,'retire@test.invalid')", [actor]);
    await db.query(
      "insert into user_profiles(id,role,display_name) values($1,'admin','Synthetic')",
      [actor],
    );
    await db.query("select set_config('request.jwt.claims',$1,false)", [
      JSON.stringify({ sub: actor, role: "authenticated" }),
    ]);
    await db.query("insert into customers(id,name) values ($1,'Shared customer')", [customer]);
    for (const [id, code, amount] of [
      [current, "SACSI", 100],
      [archived, "CIMAC", 700],
    ] as const) {
      await db.query(
        "insert into projects(id,code,display_name,access_mode) values ($1,$2,$2,'open')",
        [id, code],
      );
      await db.query(
        "insert into buildings(id,project_id,code,display_name) values ($1,$1,$2,$2)",
        [id, code],
      );
      await db.query(
        "insert into units(id,building_id,code,unit_no,floor_label,status) values ($1,$1,$2,'101','1','available')",
        [id, code],
      );
      await db.query(
        "insert into payments(customer_id,unit_id,source_type,payment_date,amount,currency,exchange_rate_to_xof,payment_method) values ($1,$2,'parking_fee',current_date,$3,'XOF',1,'cash')",
        [customer, id, amount],
      );
    }
    await db.query("set role authenticated");
    await db.query(
      "select set_unit_condition_rpc(id,'maintenance',updated_at) from units where id=$1",
      [archived],
    );
    await db.query("reset role");
    const snapshot = async () =>
      (
        await db.query(`select
      (select jsonb_agg(p order by id) from payments p) payments,
      (select jsonb_agg(a order by id) from audit_logs a) audit,
      (select jsonb_agg(c order by id) from customers c) customers,
      (select jsonb_agg(u order by id) from units u) units,
      (select jsonb_agg(p order by id) from projects p) projects`)
      ).rows[0];
    const before = await snapshot();
    expect(before.audit.length).toBeGreaterThan(0);
    const visible = async () =>
      (
        await db.query(
          `select
      can_access_project($1) project, can_access_building($1) building, can_access_unit($1) unit,
      (select count(*)::int from units) units,(select count(*)::int from customers) customers,
      (select sum(amount)::int from payments) total`,
          [archived],
        )
      ).rows[0];
    await db.query("set role authenticated");
    expect(await visible()).toEqual({
      project: true,
      building: true,
      unit: true,
      units: 2,
      customers: 1,
      total: 800,
    });
    await db.query("reset role");
    await db.query(applicationMigrationSql(first));
    await db.query(applicationMigrationSql(last));
    await db.query("set role authenticated");
    expect(await visible()).toEqual({
      project: false,
      building: false,
      unit: false,
      units: 1,
      customers: 1,
      total: 100,
    });
    const summary = (await db.query("select account_access_summary_rpc() result")).rows[0].result;
    expect(summary[0].projectNames).toBe("SACSI");
    expect(
      (await db.query("update units set unit_no='102' where id=$1", [archived])).rowCount,
    ).toBe(0);
    await expect(
      db.query("select set_unit_condition_rpc($1,'maintenance',now())", [archived]),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(db.query("select * from cimac_apartment_reservations")).rejects.toMatchObject({
      code: "42501",
    });
    await expect(
      db.query("select cimac_apartment_reservations_protocol_version()"),
    ).rejects.toMatchObject({ code: "42501" });
    const permissions = (
      await db.query(`select count(*)::int n, count(*) filter (where
      has_function_privilege('authenticated',oid,'execute') or has_function_privilege('anon',oid,'execute')
    )::int exposed from pg_proc where pronamespace='public'::regnamespace and proname ~ '(^|_)cimac_'`)
    ).rows[0];
    expect(permissions.n).toBeGreaterThanOrEqual(34);
    expect(permissions.exposed).toBe(0);
    await db.query("reset role");
    expect(await snapshot()).toEqual(before);
  } finally {
    await cluster.close();
  }
}, 60000);
