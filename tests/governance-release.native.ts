import { randomUUID } from "node:crypto";
import { it, expect } from "vitest";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import { applicationMigrationSql, installApplicationRebuild } from "./helpers/application-rebuild";
import { decodeFinanceReconciliation } from "../src/features/finance/finance-workbench-model";

it("keeps disputed receipts open, requires the exact room and order and rolls back failed audits", async () => {
  const cluster = await createNativePaymentPostgres();
  try {
    const db = await cluster.connect();
    const bounded = "20261222181057_bound_reconciliation_checks.sql";
    await installApplicationRebuild(db, { beforeMigration: bounded });
    await db.query(applicationMigrationSql("20261222173824_sacsi_restore_parity.sql"));
    const admin = randomUUID(),
      desk = randomUUID(),
      unit = randomUUID(),
      other = randomUUID(),
      guest = randomUUID(),
      order = randomUUID(),
      future = randomUUID(),
      sale = randomUUID();
    const login = async (id: string) => {
      await db.query("reset role");
      await db.query("select set_config('request.jwt.claims',$1,false)", [
        JSON.stringify({ sub: id, role: "authenticated" }),
      ]);
      await db.query("set role authenticated");
    };
    for (const id of [admin, desk]) {
      await db.query("insert into auth.users(id,email) values ($1,$2)", [id, id + "@test.invalid"]);
      await db.query("insert into user_profiles(id,role,display_name) values($1,$2,'Test')", [
        id,
        id === admin ? "admin" : "front_desk",
      ]);
    }
    await db.query(
      "insert into projects(id,code,display_name,access_mode,allows_daily_rental,allows_sale) values($1,'SACSI','Test','open',true,true)",
      [unit],
    );
    for (const id of [unit, other]) {
      await db.query(
        "insert into buildings(id,project_id,code,display_name) values($1,$2,$3,'Building')",
        [id, unit, id],
      );
      await db.query(
        "insert into units(id,building_id,code,unit_no,floor_label,status) values($1,$1,$2,'101','1','available')",
        [id, id],
      );
    }
    await db.query("insert into customers(id,name) values($1,'Synthetic')", [guest]);
    await db.query(
      "insert into daily_bookings(id,unit_id,customer_id,check_in,check_out,total_amount_xof,status) values($1,$2,$3,current_date-2,current_date-1,100,'checked_out'),($4,$2,$3,current_date+10,current_date+11,100,'confirmed')",
      [order, unit, guest, future],
    );
    await db.query(
      "insert into sale_contracts(id,unit_id,customer_id,contract_no,signed_date,total_amount_xof,payment_plan_type,status) values($1,$2,$3,'TEST-SALE',current_date,101,'flexible_installment','active')",
      [sale, other, guest],
    );
    await db.query(
      "insert into sale_payment_schedule(sale_contract_id,installment_no,due_date,amount_xof,status) select $1,n,current_date+n,1,'paid' from generate_series(1,101)n",
      [sale],
    );
    const payment = randomUUID(),
      receivable = randomUUID();
    await db.query(
      "insert into payments(id,customer_id,unit_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof) values($1,$2,$3,'daily_booking',$4,current_date,100,'XOF',1)",
      [payment, guest, unit, order],
    );
    await db.query(
      "insert into ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof) values($1,$1,$2,current_date,'income','daily_rental',100)",
      [unit, payment],
    );
    await db.query(
      "insert into receivables(id,building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,status,currency) values($1,$2,$2,$3,'daily_booking',$4,'daily_rental','Test',current_date-1,100,40,'partial','XOF')",
      [receivable, unit, guest, order],
    );
    await db.query(
      "insert into payment_receivable_allocations(payment_id,receivable_id,amount_xof,actor_id,request_id) values($1,$2,40,$3,$4)",
      [payment, receivable, admin, randomUUID()],
    );
    const args = async (id: string) =>
      (
        await db.query(
          `select jsonb_build_object('action','create_cleaning_task','unitId',u.id,
   'buildingId',u.building_id,'unitStatus',u.status,'unitVersion',u.updated_at,'bookingId',b.id,'bookingStatus',b.status,'bookingVersion',b.updated_at) input
   from units u join daily_bookings b on b.unit_id=u.id where b.id=$1`,
          [id],
        )
      ).rows[0].input;
    const payload = await args(order),
      futurePayload = await args(future);
    const req = randomUUID();
    const repair = async (input: unknown, id = req) =>
      (await db.query("select sacsi_admin_repair_rpc($1,$2) result", [id, input])).rows[0].result;
    await login(desk);
    await expect(repair(payload)).rejects.toThrow("repairDenied");
    await expect(db.query("select finance_reconciliation_rpc()")).rejects.toThrow(
      "financePermissionDenied",
    );
    await expect(db.query("select sacsi_quality_snapshot_rpc()")).rejects.toThrow(
      "qualityPermissionDenied",
    );
    await login(admin);
    const pages = async () =>
      (
        await db.query(
          "select finance_reconciliation_rpc() first, finance_reconciliation_page_rpc(100) rest",
        )
      ).rows[0];
    const before = await pages();
    await db.query("reset role");
    await db.query(applicationMigrationSql(bounded));
    await login(admin);
    expect(await pages()).toEqual(before);
    // This fixture has 101 schedules but no components. Executing a component
    // proof even once would signal that the row-by-row scan has returned.
    await db.query("reset role");
    await db.query("begin");
    await db.query(`create or replace function private.sale_components_valid(p_schedule uuid)
      returns boolean language plpgsql stable security invoker set search_path='' as $$
      begin raise exception 'unexpectedComponentScan'; end $$`);
    await login(admin);
    expect(await pages()).toEqual(before);
    await db.query("rollback");
    await login(admin);
    const first = decodeFinanceReconciliation(
      (await db.query("select finance_reconciliation_rpc() r")).rows[0].r,
    );
    expect(first.count).toBe(102);
    expect(first.issues).toHaveLength(100);
    expect(first.issues[0].evidence).toMatchObject({
      type: "payment",
      amount: 100,
      allocatedXof: 40,
      ledgerMatches: true,
    });
    expect(first.issues[1].evidence).toMatchObject({ type: "sale", status: "paid", matches: 0 });
    const more = decodeFinanceReconciliation(
      (await db.query("select finance_reconciliation_page_rpc(100) r")).rows[0].r,
    );
    expect(more.offset).toBe(100);
    expect(more.issues).toHaveLength(2);
    expect(new Set([...first.issues, ...more.issues].map((x) => x.entity_id)).size).toBe(102);
    const snapshot = (await db.query("select sacsi_quality_snapshot_rpc() q")).rows[0].q;
    expect(Object.keys(snapshot)).toHaveLength(12);
    expect(snapshot.payments.rows[0].amount).toBe(100);
    expect(
      snapshot.receivables.rows.find((r: { id: string }) => r.id === receivable).paid_amount_xof,
    ).toBe(40);
    await expect(repair({ ...payload, buildingId: other })).rejects.toThrow("repairDenied");
    await expect(repair({ ...payload, unitId: other, buildingId: other })).rejects.toThrow(
      "repairChanged",
    );
    await expect(repair(futurePayload)).rejects.toThrow("repairCleaningConflict");
    const soldVersion = (await db.query("select updated_at::text from units where id=$1", [other]))
      .rows[0].updated_at;
    await expect(
      repair({
        unitId: other,
        buildingId: other,
        unitVersion: soldVersion,
        unitStatus: "available",
        action: "set_unit_status",
        targetStatus: "maintenance",
      }),
    ).rejects.toThrow("repairStatusConflict");
    await expect(repair({ ...payload, unitVersion: "2020-01-01T00:00:00Z" })).rejects.toThrow(
      "repairChanged",
    );
    await db.query("reset role");
    await db.query(
      "create function private.reject_audit() returns trigger language plpgsql as $$ begin raise exception 'reject_audit'; end $$; create trigger reject_audit before insert on audit_logs for each row execute function private.reject_audit()",
    );
    await login(admin);
    await expect(repair(payload)).rejects.toThrow("reject_audit");
    expect((await db.query("select count(*)::int n from cleaning_tasks")).rows[0].n).toBe(0);
    await db.query("reset role;drop trigger reject_audit on audit_logs");
    await login(admin);
    expect(await repair(payload)).toMatchObject({ success: true, idempotent: false });
    expect(await repair(payload)).toMatchObject({ success: true, idempotent: true });
    await expect(repair({ ...payload, note: "changed" })).rejects.toThrow("requestIdConflict");
    expect((await db.query("select daily_booking_id from cleaning_tasks")).rows).toEqual([
      { daily_booking_id: order },
    ]);
    expect((await db.query("select status from units where id=$1", [other])).rows[0].status).toBe(
      "available",
    );
    expect(
      (
        await db.query("select count(*)::int n from audit_logs where metadata->>'request_id'=$1", [
          req,
        ])
      ).rows[0].n,
    ).toBe(1);
  } finally {
    await cluster.close();
  }
}, 45000);
