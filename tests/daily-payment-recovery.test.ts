// @vitest-environment jsdom
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  paymentKey,
  readPending,
  submitDailyPayment,
} from "@/features/daily-rentals/daily-payment-request";
import { recordSupplementaryPayment, verifyDailyPayment } from "@/features/daily-rentals/actions";

const { rpc, role } = vi.hoisted(() => ({ rpc: vi.fn(), role: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/audit", () => ({ writeAuditLog: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireRole: role }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/features/finance/finance-operation-service", () => ({
  submitFinanceOperation: vi.fn(),
}));
const scope = { bookingId: "synthetic-booking", viewerId: "actor" };
const payment = { amount: 30127, paymentDate: "2026-12-22" };
const key = paymentKey(scope);
const send = (input: typeof payment | null = payment) =>
  submitDailyPayment(scope, input, recordSupplementaryPayment, verifyDailyPayment);
const lock = vi.fn();
const confirmations = new Map<string, typeof payment>();
function verified(requestId: string) {
  const item = confirmations.get(requestId);
  return {
    data: {
      evidenceVersion: 2,
      verified: !!item,
      checks: {
        payment: !!item,
        bookingFinance: true,
        receivables: true,
        ledger: !!item,
        audit: !!item,
      },
      booking: { id: scope.bookingId, prepaidAmountXof: item?.amount ?? 0, finalAmountXof: 100000 },
      receivables: [
        {
          id: "receivable",
          amountXof: 100000,
          paidAmountXof: item?.amount ?? 0,
          status: item ? "partial" : "pending",
        },
      ],
      audit: item
        ? { id: "audit", actorId: scope.viewerId, action: "supplementary_payment" }
        : null,
      payment: item
        ? {
            id: "payment",
            request_id: requestId,
            source_type: "daily_booking",
            receipt_no: null,
            exchange_rate_to_xof: 1,
            source_id: scope.bookingId,
            request_kind: "daily_payment",
            currency: "XOF",
            amount: item.amount,
            payment_date: item.paymentDate,
          }
        : null,
    },
  };
}
const writes = () => rpc.mock.calls.filter(([name]) => name === "daily_record_payment_rpc");
beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal("navigator", { locks: { request: lock } });
  lock.mockReset().mockImplementation((_key, _options, fn) => fn({}));
  role.mockReset().mockResolvedValue({ id: scope.viewerId, role: "front_desk" });
  localStorage.clear();
  confirmations.clear();
  rpc.mockReset().mockImplementation(async (name, params) => {
    const id = params.p_request_id;
    if (name === "verify_operator_daily_payment") return verified(id);
    if (name !== "daily_record_payment_rpc") throw Error("unexpected write");
    expect(readPending(localStorage, key)?.requestId).toBe(id);
    confirmations.set(id, { amount: params.p_amount, paymentDate: params.p_payment_date });
    return { data: { booking: { id: scope.bookingId } } };
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("persists before transmission, checks the actor's original receipt after a lost reply and allows a later genuine equal amount", async () => {
  rpc.mockImplementationOnce(async (_name, params) => {
    confirmations.set(params.p_request_id, payment);
    throw Error("reply lost");
  });
  expect(await send()).toMatchObject({ success: false, error: "dailyPaymentUnknown" });
  const pending = readPending(localStorage, key)!;
  expect(pending.requestId).toBe(writes()[0][1].p_request_id);
  expect(Object.keys(pending).sort()).toEqual(["fingerprint", "paymentDate", "requestId"]);
  expect(await send({ ...payment, amount: 10 })).toMatchObject({
    success: false,
    error: "dailyPaymentRecovered",
  });
  expect(readPending(localStorage, key)).toEqual(pending);
  expect(await send(null)).toEqual({ success: true });
  expect(writes()).toHaveLength(1);
  expect(localStorage.getItem(key)).toBeNull();
  expect(await send()).toMatchObject({ success: true });
  expect(writes()).toHaveLength(2);
  expect(writes()[1][1].p_request_id).not.toEqual(pending.requestId);
  expect(confirmations.size).toBe(2);
});

it("never retries a missing payment automatically or with a different amount or date", async () => {
  rpc.mockRejectedValueOnce(Error("offline"));
  await send();
  const pending = readPending(localStorage, key)!;
  for (const input of [
    null,
    { ...payment, amount: 2 },
    { ...payment, paymentDate: "2026-12-23" },
  ]) {
    expect(await send(input)).toMatchObject({ success: false, error: "dailyPaymentRetryOriginal" });
    expect(readPending(localStorage, key)).toEqual(pending);
  }
  expect(writes()).toHaveLength(1);
  expect(await send()).toMatchObject({ success: true });
  expect(writes()[1][1].p_request_id).toBe(pending.requestId);
  expect(confirmations.size).toBe(1);
});

it("does not change request after transport errors, mismatched evidence, session switch or permission failure", async () => {
  rpc.mockResolvedValueOnce({ error: { message: "network disconnected", code: "" } });
  await send();
  const pending = readPending(localStorage, key)!;
  confirmations.set(pending.requestId, { ...payment, amount: 123 });
  expect(await send()).toMatchObject({ success: false });
  confirmations.set(pending.requestId, payment);
  const evidence = verified(pending.requestId);
  evidence.data.audit!.actorId = "different";
  rpc.mockResolvedValueOnce(evidence);
  expect(await send(null)).toMatchObject({ success: false });
  const noLedger = verified(pending.requestId);
  noLedger.data.checks.ledger = false;
  rpc.mockResolvedValueOnce(noLedger);
  expect(await send(null)).toMatchObject({ success: false });
  rpc.mockResolvedValueOnce({ error: { code: "42501" } });
  expect(await send()).toMatchObject({ success: false });
  role.mockResolvedValue({ id: "different", role: "front_desk" });
  expect(await send()).toMatchObject({ success: false });
  expect(readPending(localStorage, key)).toEqual(pending);
  expect(readPending(localStorage, paymentKey({ ...scope, viewerId: "different" }))).toBeNull();
  expect(writes()).toHaveLength(1);
});

it("releases a definitive first rejection only, blocks conflicting duplicate identities and concurrent tabs", async () => {
  rpc.mockResolvedValueOnce({ error: { code: "P0001", message: "paymentExceedsOutstanding" } });
  expect(await send()).toMatchObject({ success: false, error: "paymentExceedsOutstanding" });
  expect(localStorage.getItem(key)).toBeNull();
  lock.mockImplementationOnce((_key, _options, fn) => fn(null));
  expect(await send()).toMatchObject({ success: false, error: "dailyPaymentBusy" });
  expect(lock).toHaveBeenLastCalledWith(key, { ifAvailable: true }, expect.any(Function));
  rpc.mockResolvedValueOnce({ error: { code: "P0001", message: "requestIdConflict" } });
  expect(await send()).toMatchObject({ success: false });
  expect(readPending(localStorage, key)).not.toBeNull();
  expect(writes()).toHaveLength(2);
});

it("fails closed on invalid storage, changed actor, fractional amounts, or unsupported locks", async () => {
  localStorage.setItem(key, "not json");
  expect(await send()).toMatchObject({ success: false, error: "dailyPaymentStorageUnavailable" });
  expect(localStorage.getItem(key)).toBe("not json");
  localStorage.clear();
  expect(await send({ ...payment, amount: 1.7 })).toMatchObject({
    success: false,
    error: "invalidPaymentAmount",
  });
  role.mockResolvedValue({ id: "other" });
  expect(await send()).toMatchObject({ success: false, error: "dailySessionChanged" });
  vi.stubGlobal("navigator", {});
  expect(await send()).toMatchObject({ success: false, error: "dailyPaymentStorageUnavailable" });
  expect(writes()).toHaveLength(0);
});
