import { readFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  asCaller,
  createPaymentDatabase,
  ids,
  recordPayment,
  seedPaymentDatabase,
} from "./helpers/operator-payment-database";
import { previewRequest } from "./fixtures/operator-preview";
import { confirmWebTask } from "@/features/business-actions/confirm-web-task";
import { confirmationDeployment } from "@/features/business-actions/task-confirmation";
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ id: actor, role: "admin" }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
let db: PGlite;
let actor: string;
let loseResponse: boolean;
beforeAll(async () => {
  db = await createPaymentDatabase();
  await db.exec(
    readFileSync(
      "supabase/migrations/20260915162247_add_operator_payment_confirmations.sql",
      "utf8",
    ),
  );
  await db.exec(
    readFileSync(
      "supabase/migrations/20260915222405_add_operator_confirmation_reprepare.sql",
      "utf8",
    ),
  );
}, 30000);
afterAll(async () => {
  await db?.close();
});
afterEach(() => vi.unstubAllEnvs());
beforeEach(async () => {
  await db.exec(
    "truncate private.operator_payment_confirmations,public.ledger_entries,public.payments,public.receivables,public.audit_logs,public.daily_bookings,public.units,public.customers,public.buildings,private.operator_action_grants,public.user_profiles,auth.users cascade",
  );
  await seedPaymentDatabase(db);
  actor = ids.actor;
  loseResponse = false;
  vi.stubEnv("SACSI_WEB_ORIGIN", "http://localhost");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic.invalid");
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "synthetic");
});
async function rpc(name: string, args: Record<string, unknown> = {}) {
  const calls: Record<string, [string, unknown[]]> = {
    get_operator_payment_confirmation: [
      "select public.get_operator_payment_confirmation($1) result",
      [args.p_id],
    ],
    confirm_operator_payment: ["select public.confirm_operator_payment($1) result", [args.p_id]],
  };
  const call = calls[name];
  if (!call) throw new Error("Unexpected RPC");
  let data;
  try {
    data = (await asCaller(db, () => db.query<{ result: unknown }>(...call), { actor })).rows[0]
      .result;
  } catch (error) {
    return { data: null, error: { message: (error as Error).message } };
  }
  // Drop the response only after asCaller has committed the real SQL transaction.
  if (name === "confirm_operator_payment" && loseResponse) {
    loseResponse = false;
    throw new Error("synthetic lost response");
  }
  return { data, error: null };
}
// Seed a pre-existing personal task using only the authenticated database RPCs.
async function seedTask(previousId?: string, amount = 10000) {
  const body = previewRequest();
  body.input.amountXof = amount;
  const payload = JSON.stringify({ ...body, confirmationDeployment: confirmationDeployment() });
  return asCaller(
    db,
    async () => {
      const snapshot = await db.query<{ value: unknown }>(
        "select public.daily_booking_operation_snapshot($1) value",
        [ids.booking],
      );
      const args = [payload, JSON.stringify(snapshot.rows[0].value)];
      const query = previousId
        ? "select public.reprepare_operator_payment_confirmation($3,$1,$2,clock_timestamp()+interval '5 minutes') result"
        : "select public.create_operator_payment_confirmation($1,$2,clock_timestamp()+interval '5 minutes') result";
      const seeded = await db.query<{ result: { id: string; status: string; expiresAt: string } }>(
        query,
        previousId ? [...args, previousId] : args,
      );
      return seeded.rows[0].result;
    },
    { actor },
  );
}
async function draft() {
  return (await seedTask()).id;
}
function execute(id: string, headers: Record<string, string> = {}) {
  const request = new Request(`http://localhost/api/tasks/confirmations/${id}`, {
    method: "POST",
    headers: { origin: "http://localhost", ...headers },
  });
  return confirmWebTask(request, "confirmations", id);
}
async function counts() {
  return (
    await db.query(
      "select (select count(*)::int from public.payments) payments,(select count(*)::int from public.audit_logs) audits,(select count(*)::int from private.operator_payment_confirmations where status='completed') completed",
    )
  ).rows[0];
}
it("confirms a pre-existing personal web task and verifies payment evidence without double entry", async () => {
  const id = await draft();
  expect(await counts()).toEqual({ payments: 0, audits: 0, completed: 0 });
  expect(await (await execute(id)).json()).toEqual({ status: "completed", requestId: ids.request });
  expect((await execute(id)).status).toBe(200);
  expect(await counts()).toEqual({ payments: 1, audits: 2, completed: 1 });
});
it("rejects bearer clients, cross-origin requests and obsolete deployments before posting payment", async () => {
  const id = await draft();
  expect((await execute(id, { authorization: "Bearer synthetic" })).status).toBe(403);
  expect((await execute(id, { origin: "https://foreign.invalid" })).status).toBe(403);
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "another-release");
  expect(await (await execute(id)).json()).toMatchObject({
    code: "confirmation_deployment_changed",
  });
  expect(await counts()).toEqual({ payments: 0, audits: 0, completed: 0 });
});
it("recovers a committed payment after response loss using the same confirmation", async () => {
  const id = await draft();
  loseResponse = true;
  expect(await (await execute(id)).json()).toMatchObject({ code: "confirmation_outcome_unknown" });
  expect(await counts()).toEqual({ payments: 1, audits: 2, completed: 1 });
  expect((await execute(id)).status).toBe(200);
  expect(await counts()).toEqual({ payments: 1, audits: 2, completed: 1 });
});
it("returns a safe ownership error with no entry for a different account", async () => {
  const id = await draft();
  actor = ids.otherActor;
  expect((await execute(id)).status).toBe(404);
  expect(await counts()).toEqual({ payments: 0, audits: 0, completed: 0 });
});
it("refuses stale data through the real HTTP to SQL path", async () => {
  const id = await draft();
  await asCaller(db, () => recordPayment(db, { requestId: ids.secondRequest }));
  expect(await (await execute(id)).json()).toMatchObject({ code: "confirmationSnapshotChanged" });
  expect(await counts()).toEqual({ payments: 1, audits: 1, completed: 0 });
});
it("refuses expiry through the real HTTP to SQL path", async () => {
  const id = await draft();
  await db.query(
    "update private.operator_payment_confirmations set expires_at=clock_timestamp()-interval '1 second' where id=$1",
    [id],
  );
  expect(await (await execute(id)).json()).toMatchObject({ code: "confirmationExpired" });
  expect(await counts()).toEqual({ payments: 0, audits: 0, completed: 0 });
});
it("reprepares an expired proposal using the same payment request, preserving the old record", async () => {
  const id = await draft();
  await db.query(
    "update private.operator_payment_confirmations set expires_at=clock_timestamp()-interval '1 second' where id=$1",
    [id],
  );
  const changed = await seedTask(id, 12000);
  expect(changed.status).toBe("pending");
  const successor = changed.id;
  expect(successor).not.toBe(id);
  expect(await (await execute(id)).json()).toMatchObject({ code: "confirmationSuperseded" });
  expect((await execute(successor)).status).toBe(200);
  expect(await counts()).toEqual({ payments: 1, audits: 3, completed: 1 });
  const history = (
    await db.query<{ previous_record: { request_data: { input: { amountXof: number } } } }>(
      "select previous_record from private.operator_confirmation_history where id=$1",
      [id],
    )
  ).rows[0];
  expect(history.previous_record.request_data.input.amountXof).toBe(10000);
  expect((await db.query("select request_id,amount::int from public.payments")).rows[0]).toEqual({
    request_id: ids.request,
    amount: 12000,
  });
});
it("deduplicates reprepare retries and does not extend the new proposal's expiry", async () => {
  const id = await draft();
  const first = await seedTask(id);
  const second = await seedTask(id);
  expect(second).toEqual(first);
  expect(await counts()).toEqual({ payments: 0, audits: 1, completed: 0 });
});
it("will not replace another account's proposal", async () => {
  const id = await draft();
  actor = ids.otherActor;
  await expect(seedTask(id)).rejects.toThrow("confirmationNotFound");
  expect(await counts()).toEqual({ payments: 0, audits: 0, completed: 0 });
});
it("rejects changing an already replaced proposal a second time", async () => {
  const id = await draft();
  expect((await seedTask(id, 12000)).status).toBe("pending");
  await expect(seedTask(id, 15000)).rejects.toThrow("confirmationRequestConflict");
  expect(await counts()).toEqual({ payments: 0, audits: 1, completed: 0 });
});
it("does not expose historical proposals to another account or direct table reads", async () => {
  const id = await draft();
  await seedTask(id);
  await expect(
    asCaller(db, () => db.query("select * from private.operator_confirmation_history")),
  ).rejects.toThrow(/permission denied/);
  await expect(
    asCaller(
      db,
      () =>
        db.query("select public.reprepare_operator_payment_confirmation($1,'{}','{}',now())", [id]),
      { actor: null, role: "anon" },
    ),
  ).rejects.toThrow(/permission denied/);
  actor = ids.otherActor;
  expect((await execute(id)).status).toBe(404);
});
it("rolls reprepare history and identity back if audit insertion fails", async () => {
  const id = await draft();
  await db.exec(`create or replace function public.synthetic_reprepare_failure() returns trigger language plpgsql as $$
    begin if new.action='reprepare_operator_payment' then raise exception 'syntheticFailure'; end if; return new; end $$;
    create trigger synthetic_reprepare_failure before insert on public.audit_logs for each row execute function public.synthetic_reprepare_failure();`);
  try {
    await expect(seedTask(id)).rejects.toThrow("syntheticFailure");
    expect(
      (await db.query("select count(*)::int n from private.operator_confirmation_history")).rows[0],
    ).toEqual({ n: 0 });
    expect((await execute(id)).status).toBe(200);
    expect(await counts()).toEqual({ payments: 1, audits: 2, completed: 1 });
  } finally {
    await db.exec("drop trigger synthetic_reprepare_failure on public.audit_logs");
  }
});
