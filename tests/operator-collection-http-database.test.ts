import { beforeAll, afterAll, it, expect, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { installCollectionDatabase } from "./helpers/operator-collection-database";
import { seedPaymentDatabase, asCaller, ids } from "./helpers/operator-payment-database";
import { confirmWebTask } from "@/features/business-actions/confirm-web-task";
import { confirmationDeployment } from "@/features/business-actions/task-confirmation";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: async () => ({ id: ids.actor }) }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));

let db: PGlite;
let loseResponse = false;

beforeAll(async () => {
  db = await PGlite.create();
  await installCollectionDatabase(db);
  await seedPaymentDatabase(db);
  vi.stubEnv("SACSI_WEB_ORIGIN", "http://localhost");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://synthetic.invalid");
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "synthetic");
}, 30000);
afterAll(async () => {
  vi.unstubAllEnvs();
  await db?.close();
});

async function rpc(name: string, { p_id }: { p_id: string }) {
  const query =
    name === "get_operator_collection"
      ? "select public.get_operator_collection($1) result"
      : name === "confirm_operator_collection"
        ? "select public.confirm_operator_collection($1) result"
        : null;
  if (!query) throw new Error("Unexpected web task RPC");
  const result = await asCaller(db, () => db.query<{ result: unknown }>(query, [p_id]));
  if (name === "confirm_operator_collection" && loseResponse) {
    loseResponse = false;
    throw new Error("Synthetic lost response after commit");
  }
  return { data: result.rows[0].result, error: null };
}

async function existingCollection() {
  const receivable = (
    await db.query<{ id: string }>("select id from public.receivables where source_id=$1", [
      ids.booking,
    ])
  ).rows[0].id;
  const body = JSON.stringify({
    requestId: ids.request,
    protocolVersion: "1.0",
    connectorVersion: "0.2.0",
    originalInstruction: "Synthetic E2E receipt",
    totalXof: 10000,
    rows: [
      {
        lineId: "1",
        sourceText: "TEST",
        domain: "daily",
        targetId: ids.booking,
        totalXof: 10000,
        paymentDate: "2026-09-22",
        paymentMethod: "cash",
        allocations: [{ receivableId: receivable, amountXof: 10000 }],
      },
    ],
  });
  return asCaller(db, async () => {
    const preview = await db.query<{ value: unknown }>(
      "select public.preview_operator_collection($1) value",
      [body],
    );
    const draft = await db.query<{ value: { id: string } }>(
      "select public.create_operator_collection($1,$2,clock_timestamp()+interval '5 minutes',$3,null) value",
      [body, JSON.stringify(preview.rows[0].value), confirmationDeployment()],
    );
    return draft.rows[0].value.id;
  });
}

async function paymentCount() {
  return (await db.query<{ n: number }>("select count(*)::int n from public.payments")).rows[0].n;
}

it("recovers a committed collection on the same personal web task after the response is lost", async () => {
  const id = await existingCollection();
  const confirm = (headers: Record<string, string> = {}) =>
    confirmWebTask(
      new Request(`http://localhost/api/tasks/collections/${id}`, {
        method: "POST",
        headers: { origin: "http://localhost", ...headers },
      }),
      "collections",
      id,
    );
  expect((await confirm({ authorization: "Bearer unavailable" })).status).toBe(403);
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "another-release");
  expect(await (await confirm()).json()).toMatchObject({ code: "confirmation_deployment_changed" });
  vi.stubEnv("VERCEL_GIT_COMMIT_SHA", "synthetic");
  expect(await paymentCount()).toBe(0);
  loseResponse = true;
  const unknown = await confirm();
  expect(unknown.status).toBe(503);
  expect((await unknown.json()).code).toBe("collection_outcome_unknown");
  expect(await paymentCount()).toBe(1);
  const recovered = await confirm();
  expect(recovered.status).toBe(200);
  expect(await recovered.json()).toMatchObject({
    verified: true,
    requestId: ids.request,
    totalXof: 10000,
  });
  expect(await paymentCount()).toBe(1);
});
