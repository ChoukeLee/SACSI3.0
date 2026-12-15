import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import { installApplicationRebuild } from "./helpers/application-rebuild";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>;
let db: Awaited<ReturnType<typeof cluster.connect>>;
const actor = randomUUID();
async function login(role = "admin") {
  await db.query("reset role");
  await db.query("update user_profiles set role=$1 where id=$2", [role, actor]);
  await db.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: actor, role: "authenticated" }),
  ]);
  await db.query("set role authenticated");
}
async function save(patch: object, id?: string, stamp?: string) {
  return (
    await db.query("select public.customer_profile_save_rpc($1,$2,$3,$4) as record", [
      id ? "update" : "create",
      id ?? null,
      patch,
      stamp ?? null,
    ])
  ).rows[0].record;
}
beforeAll(async () => {
  cluster = await createNativePaymentPostgres();
  db = await cluster.connect();
  await installApplicationRebuild(db);
  await db.query("insert into auth.users(id,email) values($1,'profile-audit@test.invalid')", [
    actor,
  ]);
  await db.query("insert into user_profiles(id,role,display_name) values($1,'admin','Synthetic')", [
    actor,
  ]);
  await login();
});
afterAll(async () => {
  await cluster?.close();
});
it("records only changed field names for the authenticated actor and rejects a stale version", async () => {
  const first = await save({ name: "Synthetic", phone: "hidden" });
  const next = await save({ name: "Revised", notes: null }, first.id, first.updated_at);
  expect(next.phone).toBe("hidden");
  expect(await save({ phone: "unwanted" }, first.id, first.updated_at)).toBeNull();
  const { rows } = await db.query(
    "select actor_id,action,metadata from audit_logs where entity_type='customer' and entity_id=$1 order by action",
    [first.id],
  );
  expect(rows).toHaveLength(2);
  expect(rows[0]).toMatchObject({
    actor_id: actor,
    action: "create",
    metadata: { updated_fields: ["name", "phone"] },
  });
  expect(rows[1]).toMatchObject({
    actor_id: actor,
    action: "update",
    metadata: { updated_fields: ["name", "notes"] },
  });
  expect(JSON.stringify(rows)).not.toContain("hidden");
  await expect(save({ is_blacklisted: true }, first.id)).rejects.toThrow("CustomerProfileInvalid");
});
it("enforces caller rights without definer elevation", async () => {
  for (const role of ["finance", "rental_sales"]) {
    await login(role);
    const c = await save({ name: "Synthetic " + role });
    expect((await save({ phone: null }, c.id, c.updated_at)).id).toBe(c.id);
  }
  for (const role of ["front_desk", "boss"]) {
    await login(role);
    await expect(save({ name: "Denied" })).rejects.toThrow("CustomerProfileAccessDenied");
  }
  await login();
});
it("rolls back insert and update when the audit cannot persist", async () => {
  const original = await save({ name: "Original" });
  await db.query("reset role");
  await db.query(
    "create function private.simulate_failed_audit() returns trigger language plpgsql as $$ begin raise exception 'audit unavailable'; end $$; create trigger simulate_failed_audit before insert on audit_logs for each row execute function private.simulate_failed_audit()",
  );
  await login();
  await expect(save({ name: "Must roll back" })).rejects.toThrow("audit unavailable");
  await expect(save({ name: "Must roll back" }, original.id)).rejects.toThrow("audit unavailable");
  expect(
    (
      await db.query("select name from customers where id=$1 or name='Must roll back'", [
        original.id,
      ])
    ).rows,
  ).toEqual([{ name: "Original" }]);
});
