import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import {
  asCaller,
  createPaymentDatabase,
  ids,
  recordPayment,
  seedPaymentDatabase,
  verifyPayment,
} from "./helpers/operator-payment-database";
import { verifyOperatorPaymentEvidence } from "@/features/business-actions/operator-payment-verification";

let db: PGlite;
beforeAll(async () => {
  db = await createPaymentDatabase();
}, 30000);
afterAll(async () => {
  await db?.close();
});
beforeEach(async () => {
  await db.exec(`reset role; truncate public.ledger_entries, public.payments, public.receivables, public.audit_logs,
    public.daily_bookings, public.units, public.customers, public.buildings,
    private.operator_action_grants, public.user_profiles, auth.users cascade;`);
  await seedPaymentDatabase(db);
});

async function counts() {
  return (
    await db.query(`select
    (select count(*)::int from public.payments) payments,
    (select count(*)::int from public.ledger_entries) ledger,
    (select count(*)::int from public.audit_logs) audits`)
  ).rows[0];
}

it("recovers a lost direct payment response by reading the original request without posting again", async () => {
  const post = async () => {
    await asCaller(db, () => recordPayment(db));
    throw new Error("Synthetic response loss after commit");
  };
  await expect(post()).rejects.toThrow("Synthetic response loss after commit");
  const committed = { payments: 1, ledger: 1, audits: 1 };
  expect(await counts()).toEqual(committed);
  const evidence = await asCaller(db, () => verifyPayment(db, ids.request));
  expect(
    verifyOperatorPaymentEvidence(evidence, {
      bookingId: ids.booking,
      requestId: ids.request,
      actorId: ids.actor,
      amountXof: 10000,
      paymentDate: "2026-09-15",
      receiptNo: "TEST-RECEIPT",
    }),
  ).toEqual({ verified: true, issues: [] });
  expect(await counts()).toEqual(committed);
});

it("prevents a direct write against an inconsistent customer and receivable", async () => {
  await db.exec("update public.receivables set customer_id=null");
  await expect(asCaller(db, () => recordPayment(db))).rejects.toThrow("bookingFinanceInconsistent");
  expect(await counts()).toEqual({ payments: 0, ledger: 0, audits: 0 });
});
