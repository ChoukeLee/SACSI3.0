import { afterAll, beforeAll, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import type { PGlite } from "@electric-sql/pglite";
import {
  asCaller,
  createPaymentDatabase,
  ids,
  recordPayment,
  seedPaymentDatabase,
} from "./helpers/operator-payment-database";
import { previewRequest } from "./fixtures/operator-preview";

let db: PGlite;
beforeAll(async () => {
  db = await createPaymentDatabase();
  await db.exec(
    readFileSync(
      "supabase/migrations/20260915162247_add_operator_payment_confirmations.sql",
      "utf8",
    ),
  );
  await seedPaymentDatabase(db);
}, 30000);
afterAll(async () => {
  await db?.close();
});

async function snapshot() {
  return (
    await asCaller(db, () =>
      db.query<{ result: unknown }>("select public.daily_booking_operation_snapshot($1) result", [
        ids.booking,
      ]),
    )
  ).rows[0].result;
}

async function counts() {
  return (
    await db.query(`select
    (select count(*)::int from public.payments) payments,
    (select count(*)::int from public.audit_logs) audits,
    (select count(*)::int from private.operator_payment_confirmations) drafts`)
  ).rows[0];
}

it("keeps preview reads side-effect free and rejects a stale snapshot before creating any draft", async () => {
  const before = await snapshot();
  expect(before).toMatchObject({ booking: { id: ids.booking }, payments: [] });
  expect(await counts()).toEqual({ payments: 0, audits: 0, drafts: 0 });
  await asCaller(db, () => recordPayment(db, { requestId: ids.secondRequest }));
  const after = await snapshot();
  expect(after).toMatchObject({
    booking: { id: ids.booking },
    payments: [{ request_id: ids.secondRequest }],
  });
  await expect(
    asCaller(db, () =>
      db.query(
        "select public.create_operator_payment_confirmation($1,$2,clock_timestamp()+interval '5 minutes')",
        [JSON.stringify(previewRequest()), JSON.stringify(before)],
      ),
    ),
  ).rejects.toThrow("confirmationSnapshotChanged");
  expect(await counts()).toEqual({ payments: 1, audits: 1, drafts: 0 });
});
