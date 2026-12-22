import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type pg from "pg";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import { installApplicationRebuild } from "./helpers/application-rebuild";
import { readCashSnapshot } from "@/features/finance/finance-actual-cash-snapshot";

let db: pg.Client;
let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>;
const projectId = randomUUID(),
  a = randomUUID(),
  b = randomUUID(),
  actor = randomUUID(),
  customer = randomUUID();
const booking = randomUUID(),
  split = randomUUID(),
  rent = randomUUID(),
  partial = randomUUID(),
  income = randomUUID();
const reversed = randomUUID(),
  ledger = randomUUID(),
  asset = randomUUID(),
  independent = randomUUID();

beforeAll(async () => {
  cluster = await createNativePaymentPostgres();
  db = await cluster.connect();
  await installApplicationRebuild(db);
  await db.query(`
    insert into auth.users(id,email) values ('${actor}','test@cash.invalid');
    insert into user_profiles(id,role,display_name) values ('${actor}','admin','Cash test');
    select set_config('request.jwt.claims','{"sub":"${actor}","role":"authenticated"}',false);
    insert into projects(id,code,display_name,access_mode) values ('${projectId}','SACSI','Test','open');
    insert into customers(id,name) values ('${customer}','Example');
    insert into buildings(id,project_id,code,display_name) values
      ('${a}','${projectId}','A','One'),('${b}','${projectId}','B','Two');
    insert into units(id,building_id,code,unit_no,floor_label,status) values
      ('${a}','${a}','A101','101','1','available'),('${b}','${b}','B101','101','1','available');
    insert into payments(id,customer_id,unit_id,source_id,source_type,payment_date,amount,currency,exchange_rate_to_xof,payment_method,request_kind) values
      ('${split}','${customer}',null,'${booking}','lease_contract','2026-12-01',300,'XOF',1,'cash',null),
      ('${rent}','${customer}','${a}','${booking}','lease_rent','2026-12-02',70,'XOF',1,'cash',null),
      ('${income}','${customer}','${a}','${booking}','daily_booking','2026-11-30',100,'XOF',1,'cash','daily_payment'),
      ('${reversed}','${customer}','${a}','${booking}','daily_booking','2026-11-30',40,'XOF',1,'cash','daily_payment');
    insert into payments(id,customer_id,unit_id,source_id,source_type,payment_date,amount,currency,exchange_rate_to_xof,payment_method,request_kind,reversal_of_payment_id) values
      ('${partial}','${customer}','${a}','${booking}','daily_booking','2026-12-01',-30,'XOF',1,'cash','daily_partial_refund','${income}'),
      (gen_random_uuid(),'${customer}','${a}','${booking}','daily_booking','2026-12-01',-40,'XOF',1,'cash','daily_reversal','${reversed}');
    insert into ledger_entries(id,building_id,unit_id,payment_id,entry_date,direction,category,amount_xof) values
      (gen_random_uuid(),'${a}','${a}','${split}','2026-12-01','income','lease_rent',120),
      (gen_random_uuid(),'${b}','${b}','${split}','2026-12-01','income','lease_rent',180),
      ('${ledger}',null,'${a}','${rent}','2026-11-30','income','lease_rent',70),
      (gen_random_uuid(),'${a}','${a}','${income}','2026-11-30','income','daily_rental',100),
      (gen_random_uuid(),'${a}','${a}','${reversed}','2026-11-30','income','daily_rental',40),
      (gen_random_uuid(),'${a}','${a}','${partial}','2026-12-01','expense','daily_rental',30),
      (gen_random_uuid(),'${a}','${a}',null,'2026-12-01','expense','other',22);
    insert into ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof)
      select '${a}','${a}',id,'2026-12-01','expense','daily_rental',40 from payments where request_kind='daily_reversal';
    insert into asset_operation_assets(id,project_id,unit_id,source_key,source_fingerprint,code,name,asset_group,source_refs,verification,created_by,verified_by,verified_at) values
      ('${asset}','${projectId}','${a}','test-bound',repeat('a',64),'A','Bound','Sites','["sample"]','verified','${actor}','${actor}',now()),
      ('${independent}','${projectId}',null,'test-other',repeat('b',64),'LAND','Land','Sites','["sample"]','verified','${actor}','${actor}',now());
    insert into asset_operation_entries(asset_id,kind,category,amount_native,currency,cash_date,verification,source_ref,payment_id,ledger_entry_id,recorded_by,request_id,verified_by,verified_at) values
      ('${asset}','income','rent',70,'XOF','2026-12-02','verified','same receipt','${rent}','${ledger}','${actor}',gen_random_uuid(),'${actor}',now()),
      ('${asset}','income','rent',90,'XOF','2026-12-02','verified','bound',null,null,'${actor}',gen_random_uuid(),'${actor}',now()),
      ('${independent}','income','rent',80,'XOF','2026-12-02','verified','independent',null,null,'${actor}',gen_random_uuid(),'${actor}',now());
    set role authenticated;
  `);
});
afterAll(async () => {
  await cluster?.close();
});
async function read(period: string, buildingId?: string, summary = false) {
  const scope = {
    projectId,
    buildingId,
    dateFrom: period + "-01",
    dateTo: period + (period.endsWith("11") ? "-30" : "-31"),
  };
  const data = (
    await db.query("select finance_actual_cash_evidence_rpc($1,$2,$3,$4,$5) doc", [
      scope.projectId,
      scope.dateFrom,
      scope.dateTo,
      buildingId,
      summary,
    ])
  ).rows[0].doc;
  return { data, ...readCashSnapshot(data, scope, summary) };
}
it("keeps the original before a cross-month partial refund, but removes the corrected receipt", async () => {
  const { cash } = await read("2026-11");
  expect(cash.rows.map((row) => row.paymentId)).toEqual([income]);
  expect(cash.expenseReceiptCount).toBe(0);
  expect(cash.costCoverageComplete).toBe(false);
});
it("scopes by payment date, matches one duplicate by identity, and counts expenses with evidence only", async () => {
  const { cash } = await read("2026-12");
  expect(cash).toMatchObject({
    incomeXof: 540,
    rentReceiptCount: 4,
    expenseXof: 30,
    expenseReceiptCount: 1,
    duplicateOperatingCount: 1,
  });
  expect(cash.rows.find((row) => row.paymentId === partial)?.dailyRefund).toBe(
    "daily_partial_refund",
  );
  expect(cash.rows.find((row) => row.paymentId === split)?.bookedAmountXof).toBe(300);
});
it("excludes cross-building bundles and independent sites from a single building view", async () => {
  const { cash, evidence } = await read("2026-12", a);
  expect(evidence?.ambiguousPaymentIds).toContain(split);
  expect(cash).toMatchObject({ incomeXof: 160, expenseXof: 30, duplicateOperatingCount: 1 });
  expect((await read("2026-12", b)).cash.rows).toEqual([]);
});
it("rejects unavailable scope and anonymous access", async () => {
  await expect(read("2026-12", randomUUID())).rejects.toThrow("ActualCashScopeUnavailable");
  const result = await db.query(
    "select has_function_privilege('anon','public.finance_actual_cash_evidence_rpc(uuid,date,date,uuid,boolean)','execute') allowed",
  );
  expect(result.rows[0].allowed).toBe(false);
});
it("matches the detailed proof model after folding ordinary receipts for the dashboard", async () => {
  await db.query(`reset role;
    with added as (
      insert into payments(customer_id,unit_id,source_type,source_id,payment_date,amount,currency,exchange_rate_to_xof,payment_method)
      select '${customer}','${a}','lease_rent','${booking}','2026-12-01',100,'XOF',1,'cash'
      from generate_series(1,201) returning id)
    insert into ledger_entries(building_id,unit_id,payment_id,entry_date,direction,category,amount_xof)
      select '${a}','${a}',id,'2026-12-01','income','lease_rent',100 from added;
    set role authenticated;`);
  const sequence = await db.query(`
    select (regexp_match(receipt_no,'-([0-9]+)$'))[1] suffix
    from payments where source_type='lease_rent' and payment_date='2026-12-01'
    order by ((regexp_match(receipt_no,'-([0-9]+)$'))[1])::integer`);
  expect(sequence.rows.map((row) => row.suffix)).toEqual(
    Array.from({ length: 201 }, (_, i) => String(i + 1).padStart(2, "0")),
  );
  for (const building of [undefined, a, b]) {
    const detail = await read("2026-12", building);
    const compact = await read("2026-12", building, true);
    expect(compact.cash).toEqual({ ...detail.cash, rows: [] });
    if (building !== b) {
      expect(compact.data.rentCount).toBe(201);
      expect(compact.data.ledger.length).toBe(detail.data.ledger.length - 201);
    }
  }
});
