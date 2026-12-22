import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type pg from "pg";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import { installApplicationRebuild, applicationMigrationSql } from "./helpers/application-rebuild";
import manifest from "../supabase/baselines/rebuild-manifest.json";
import { verifiedImports } from "../src/features/asset-operations/legacy-evidence";
import { buildOperatingAssetDirectory } from "../src/features/asset-operations/operating-asset-directory-model";
import {
  buildAssetOperationsReport,
  assetReportPeriod,
} from "../src/features/asset-operations/asset-operations-model";

const migration = "20261222173854_unify_asset_evidence_and_customer_scope.sql";
const archiveStart = "20261222142810_sacsi_customer_archive_boundary.sql";
const actor = randomUUID(),
  project = randomUUID(),
  archived = randomUUID(),
  other = randomUUID();
const activeClient = randomUUID(),
  former = randomUUID(),
  shared = randomUUID(),
  unassigned = randomUUID(),
  legacyOnly = randomUUID();
const asset = randomUUID(),
  record = randomUUID(),
  invalid = randomUUID(),
  external = randomUUID();
const sources = verifiedImports.map((r) => `sha256:${r.sha256}|file:${r.file}|sheet:Demo|cell:A2`);
let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>;
let db: pg.Client;

async function owner(sql: string, params: unknown[] = []) {
  await db.query("reset role");
  return db.query(sql, params);
}
async function employee() {
  await db.query("set role authenticated");
}
async function addAsset(id: string, scope: string) {
  await owner(
    `insert into public.asset_operation_assets(id,project_id,source_key,source_fingerprint,code,name,asset_group,source_refs,created_by)
    values($1,$2,$1::uuid::text,repeat('f',64),'synthetic','Synthetic','office',jsonb_build_array($3::text),$4)`,
    [id, scope, sources[0], actor],
  );
}
async function addRecord(id: string, parent: string, ref: string) {
  await owner(
    `insert into public.asset_operation_entries(id,asset_id,kind,category,amount_native,currency,cash_date,verification,source_ref,recorded_by,request_id)
    values($1,$2,'income','rent',25,'XOF','2026-10-01','pending',$3,$4,gen_random_uuid())`,
    [id, parent, ref, actor],
  );
}
async function payment(client: string, unit: string) {
  await owner(
    `insert into payments(customer_id,unit_id,source_type,payment_date,amount,currency,exchange_rate_to_xof,payment_method)
    values ($1,$2,'parking_fee',current_date,70,'XOF',1,'cash')`,
    [client, unit],
  );
}
async function snapshot() {
  return (
    await owner(`select (select jsonb_agg(a order by id) from asset_operation_assets a) assets,
    (select jsonb_agg(e order by id) from asset_operation_entries e) entries,
    (select jsonb_agg(p order by id) from payments p) payments,
    (select jsonb_agg(a order by id) from audit_logs a) audit,
    (select jsonb_agg(c order by id) from customers c) customers`)
  ).rows[0];
}
async function customers() {
  await employee();
  return (await db.query("select id from customers")).rows.map((r) => r.id).sort();
}
async function read(scope = project) {
  await employee();
  return (await db.query("select asset_operations_read_rpc($1) result", [scope])).rows[0].result;
}

beforeAll(async () => {
  cluster = await createNativePaymentPostgres();
  db = await cluster.connect();
  await installApplicationRebuild(db, { beforeMigration: archiveStart });
  await db.query("insert into auth.users(id,email) values ($1,'scope@test.invalid')", [actor]);
  await db.query("insert into user_profiles(id,role,display_name) values($1,'admin','Synthetic')", [
    actor,
  ]);
  await db.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: actor, role: "authenticated" }),
  ]);
  for (const [scope, code] of [
    [project, "SACSI"],
    [archived, "CIMAC"],
    [other, "OTHER"],
  ]) {
    await db.query(
      "insert into projects(id,code,display_name,access_mode) values($1,$2,$2,'open')",
      [scope, code],
    );
    await db.query("insert into buildings(id,project_id,code,display_name) values($1,$1,$2,$2)", [
      scope,
      code,
    ]);
    await db.query(
      "insert into units(id,building_id,code,unit_no,floor_label,status) values($1,$1,$2,'201','2','available')",
      [scope, code],
    );
  }
  for (const client of [activeClient, former, shared, unassigned, legacyOnly]) {
    await db.query("insert into customers(id,name) values ($1,'Synthetic')", [client]);
  }
  await db.query(
    `insert into private.cimac_billing_requests(request_id,actor_id,customer_id,kind,input)
     values(gen_random_uuid(),$1,$2,'sample','{}'),(gen_random_uuid(),$1,$3,'sample','{}')`,
    [actor, former, shared],
  );
  await payment(activeClient, project);
  await payment(shared, project);
  await payment(legacyOnly, archived);
  await addAsset(asset, project);
  await addAsset(external, other);
  await addRecord(record, asset, sources[1]);
  await addRecord(invalid, asset, sources[1].replace(".xlsx", ".v2.xlsx"));
  await addRecord(randomUUID(), external, sources[1]);
  // Only materialize park records on the old schema. Replay the original
  // retirement in sequence before checking the evidence migration itself.
  const first = manifest.overlays.findIndex(({ file }) => file === archiveStart);
  const cutover = manifest.overlays.findIndex(({ file }) => file === migration);
  expect(first).toBeGreaterThanOrEqual(0);
  expect(cutover).toBeGreaterThan(first);
  for (const { file } of manifest.overlays.slice(first, cutover))
    await db.query(applicationMigrationSql(file));
  const initial = await snapshot();
  const original = await customers();
  expect(original).toEqual([activeClient, shared, unassigned].sort());
  expect((await read()).assets[0].verification).toBe("pending");
  await owner(applicationMigrationSql(migration));
  expect(await snapshot()).toEqual(initial);
  expect(await customers()).toEqual(original);
}, 60000);
afterAll(async () => {
  await cluster?.close();
});

it("unifies the visible asset and cash status without changing source facts or inventing a reviewer", async () => {
  await db.query("set timezone='Asia/Shanghai'");
  const operations = await read();
  expect(operations.assets[0]).toMatchObject({
    verification: "verified",
    sourceVerification: "pending",
    verifiedBy: null,
    verifiedAt: null,
    confirmationBasis: "sacsi-inventory-v1",
  });
  const directory = buildOperatingAssetDirectory(operations, { sacsiProjectId: project });
  expect(directory.entries.find((e) => e.id === record)).toMatchObject({
    verification: "verified",
    status: "verified",
    sourceVerification: "pending",
    verifiedBy: null,
    verifiedAt: null,
    confirmationBasis: "sacsi-cutoff-v1",
  });
  expect(directory.entries.find((e) => e.id === invalid)).toMatchObject({
    verification: "pending",
    status: "pending",
  });
  const report = buildAssetOperationsReport(
    operations.assets,
    operations.entries,
    assetReportPeriod("month", "2026-10"),
  );
  expect(report.pendingEntryCount).toBe(1);
  expect(report.currencies[0].cashIncome).toBe(25);
  expect((await read(other)).assets[0]).toMatchObject({
    verification: "pending",
    confirmationBasis: null,
  });
  expect((await read(other)).entries[0]).toMatchObject({
    verification: "pending",
    confirmationBasis: null,
  });
  await expect(read(archived)).rejects.toMatchObject({ code: "42501" });
  await expect(db.query("delete from private.asset_import_evidence")).rejects.toMatchObject({
    code: "42501",
  });
});

it("rejects copies and changes after cutover, preserves verification through rent-only changes", async () => {
  const copy = randomUUID();
  await addAsset(copy, project);
  await addRecord(randomUUID(), copy, sources[1]);
  await owner(
    "update asset_operation_assets set monthly_rent_native=30,rent_currency='XOF',updated_at=now() where id=$1",
    [asset],
  );
  await db.query("update asset_operation_entries set amount_native=88 where id=$1", [record]);
  const result = buildOperatingAssetDirectory(await read(), { sacsiProjectId: project });
  expect(result.assets.find((a) => a.id === asset)?.verification).toBe("verified");
  expect(result.assets.find((a) => a.id === copy)?.verification).toBe("pending");
  expect(result.entries.every((x) => x.verification === "pending")).toBe(true);
});

it("isolates archived customer IDs even on later generic links and reflects live shared-link reassignment", async () => {
  await employee();
  await expect(db.query("select * from private.customer_archive_evidence")).rejects.toMatchObject({
    code: "42501",
  });
  await expect(db.query("select * from private.customer_project_evidence")).rejects.toMatchObject({
    code: "42501",
  });
  expect(
    (await db.query("update customers set name='Changed' where id=$1", [former])).rowCount,
  ).toBe(0);
  const newClient = randomUUID();
  const created = await db.query("insert into customers(id,name) values ($1,'new') returning id", [
    newClient,
  ]);
  expect(created.rows).toEqual([{ id: newClient }]);
  expect(await customers()).toEqual([activeClient, shared, unassigned, newClient].sort());
  expect(
    (await db.query("update customers set name='Edited' where id=$1 returning id", [shared])).rows,
  ).toEqual([{ id: shared }]);
  await payment(former, project);
  await payment(newClient, project);
  expect(await customers()).toEqual([activeClient, shared, unassigned, newClient].sort());
  await owner("update payments set customer_id=$1 where customer_id=$2", [newClient, shared]);
  expect(await customers()).toEqual([activeClient, unassigned, newClient].sort());
  await payment(shared, project);
  expect(await customers()).toEqual([activeClient, shared, unassigned, newClient].sort());
  await owner("update projects set access_mode='restricted' where id=$1", [project]);
  expect(await customers()).toEqual([]);
  await expect(
    db.query("insert into customers(id,name) values ($1,'blocked') returning id", [randomUUID()]),
  ).rejects.toMatchObject({ code: "42501" });
  expect(
    (await db.query("update customers set name='Changed' where id=$1", [activeClient])).rowCount,
  ).toBe(0);
  await expect(read()).rejects.toMatchObject({ code: "42501" });
  await owner("update projects set access_mode='open' where id=$1", [project]);
  expect(await customers()).toEqual([activeClient, shared, unassigned, newClient].sort());
  await owner("update user_profiles set role='front_desk' where id=$1", [actor]);
  expect(await customers()).toEqual([activeClient, shared, unassigned, newClient].sort());
  await expect(read()).rejects.toMatchObject({ code: "42501" });
  expect(
    (await db.query("select count(*)::int n from private.asset_import_evidence")).rows[0].n,
  ).toBe(0);
  await owner("update user_profiles set role='admin' where id=$1", [actor]);
});
