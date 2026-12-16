// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DailyBookingRow } from "@/types/database";

const { header, current, rpc, invalidate } = vi.hoisted(() => ({
  header: vi.fn(),
  current: vi.fn(),
  rpc: vi.fn(),
  invalidate: vi.fn(),
}));
vi.mock("next/cache", () => ({ revalidatePath: invalidate }));
vi.mock("next/headers", () => ({ headers: header }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: current }));
vi.mock("@/lib/supabase/server", () => ({ createClient: async () => ({ rpc }) }));
vi.mock("@/components/ui/date-input", () => ({
  DateInput: ({
    value,
    onChangeValue,
  }: {
    value: string;
    onChangeValue: (date: string) => void;
  }) => <input type="date" value={value} onChange={(e) => onChangeValue(e.target.value)} />,
}));

import {
  prepareCheckoutCorrection,
  confirmCheckoutCorrection,
} from "@/features/daily-rentals/checkout-correction-actions";
import { BookingCheckoutCorrection } from "@/features/daily-rentals/booking-checkout-correction";

const person = { id: crypto.randomUUID(), role: "admin", displayName: "Administrator" };
const identity = { bookingId: crypto.randomUUID(), requestId: crypto.randomUUID() };
const input = {
  ...identity,
  reason: "提前退房未登记",
  expectedCheckOut: "2025-04-05",
  actualCheckOut: "2025-04-03",
  discountAmountXof: 10000,
};
const confirm = {
  ...identity,
  confirmationId: crypto.randomUUID(),
  factsChecked: true,
  settlementChecked: true,
};
const snapshot = {
  snapshot: { booking: { checkout_mode: "fixed" }, payments: [{ receipt: "sensitive" }] },
  plan: {
    operation: "correct_checkout",
    inputSource: "web",
    bookingId: identity.bookingId,
    unitCode: "11#101",
    guestName: "Client",
    bookingAgent: "Agent",
    checkInBefore: "2025-04-01",
    actualCheckOutBefore: input.expectedCheckOut,
    actualCheckOutAfter: input.actualCheckOut,
    discountBefore: 10000,
    discountAfter: 10000,
    adjustmentBefore: 0,
    priceAfter: 40000,
    totalBefore: 150000,
    totalAfter: 70000,
    paidAfter: 40000,
    outstandingAfter: 30000,
  },
};
const result = { ...identity, operation: "correct_checkout", status: "completed", verified: true };
const version = `web-checkout-v1:${process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "local"}`;
const draft = {
  id: confirm.confirmationId,
  actor_id: person.id,
  request_id: input.requestId,
  deployment: version,
  status: "pending",
  request_data: { ...identity, operation: "correct_checkout", inputSource: "web" },
};

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  header.mockResolvedValue(new Headers());
  current.mockResolvedValue(person);
});
afterEach(() => vi.unstubAllGlobals());

it("requires the live cookie admin, real dates, complete facts and both acknowledgments", async () => {
  header.mockResolvedValueOnce(new Headers({ authorization: "Bearer test" }));
  expect(await prepareCheckoutCorrection(input)).toMatchObject({ error: "operationForbidden" });
  current.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...person, role: "front_desk" });
  expect(await prepareCheckoutCorrection(input)).toMatchObject({ error: "operationForbidden" });
  expect(await confirmCheckoutCorrection(confirm)).toMatchObject({ error: "operationForbidden" });
  for (const invalid of [
    { reason: " " },
    { requestId: "invalid" },
    { actualCheckOut: "2025-02-30" },
    { actualCheckOut: input.expectedCheckOut },
  ]) {
    expect(await prepareCheckoutCorrection({ ...input, ...invalid })).toMatchObject({ ok: false });
  }
  for (const missing of [{ factsChecked: false }, { settlementChecked: false }]) {
    expect(await confirmCheckoutCorrection({ ...confirm, ...missing })).toMatchObject({
      error: "operationInvalidRequest",
    });
  }
  expect(rpc).not.toHaveBeenCalled();
});

it("only prepares the reviewed fixed checkout and never accepts submitted actor, price, operation or deployment", async () => {
  rpc.mockResolvedValueOnce({ data: snapshot }).mockResolvedValueOnce({ data: draft });
  const forged = {
    ...input,
    actor_id: crypto.randomUUID(),
    operation: "refund",
    inputSource: "natural_language",
    finalAmountXof: 1,
    deployment: "fake",
  };
  const prepared = await prepareCheckoutCorrection(forged);
  expect(prepared).toMatchObject({
    ok: true,
    review: { ...identity, actor: person.displayName, confirmationId: draft.id, totalAfter: 70000 },
  });
  expect(JSON.stringify(prepared)).not.toContain("sensitive");
  const request = rpc.mock.calls[0][1].p_request;
  expect(request).toMatchObject({ ...identity, operation: "correct_checkout", inputSource: "web" });
  expect(request).not.toHaveProperty("actor_id");
  expect(request).not.toHaveProperty("finalAmountXof");
  expect(rpc.mock.calls[1][1]).toMatchObject({
    p_mode: "create",
    p_request: request,
    p_snapshot: snapshot,
    p_deployment: version,
  });
  expect(rpc).toHaveBeenCalledTimes(2);
  rpc.mockResolvedValueOnce({ data: snapshot });
  expect(await prepareCheckoutCorrection({ ...input, discountAmountXof: 0 })).toMatchObject({
    error: "operationChanged",
  });
  expect(rpc).toHaveBeenCalledTimes(3);
});

it("rejects other actors, operations, channels, versions, bookings and request IDs before confirmation", async () => {
  for (const mismatch of [
    { actor_id: crypto.randomUUID() },
    { deployment: "old" },
    { request_id: crypto.randomUUID() },
    ...[
      { operation: "refund" },
      { inputSource: "excel_screenshot" },
      { bookingId: crypto.randomUUID() },
      { requestId: crypto.randomUUID() },
    ].map((fields) => ({ request_data: { ...draft.request_data, ...fields } })),
  ]) {
    rpc.mockResolvedValueOnce({ data: { ...draft, ...mismatch } });
    expect(await confirmCheckoutCorrection(confirm)).toMatchObject({ ok: false });
  }
  expect(rpc.mock.calls.every(([, arg]) => arg.p_mode === "get")).toBe(true);
});

it("requires the exact verified result and preserves uncertainty on transport failure", async () => {
  for (const response of [
    { data: { ...result, verified: false } },
    { data: { ...result, requestId: crypto.randomUUID() } },
    { error: { message: "db connection details" } },
  ]) {
    rpc.mockResolvedValueOnce({ data: draft }).mockResolvedValueOnce(response);
    expect(await confirmCheckoutCorrection(confirm)).toEqual({
      ok: false,
      error: "checkoutResultUnknown",
    });
  }
  expect(invalidate).not.toHaveBeenCalled();
  rpc.mockResolvedValueOnce({ data: draft }).mockResolvedValueOnce({ data: result });
  expect(await confirmCheckoutCorrection(confirm)).toEqual({ ok: true, previous: false });
  expect(invalidate).toHaveBeenCalledWith("/fr/daily-rentals");
});

it.each(["zh", "fr"] as const)(
  "keeps the %s confirmation in the booking drawer and retries with the original ID",
  async (locale) => {
    const host = document.createElement("div"),
      root = createRoot(host),
      changed = vi.fn(),
      fail = vi.fn();
    document.body.append(host);
    const booking = {
      id: input.bookingId,
      check_in: "2025-04-01",
      actual_check_out: input.expectedCheckOut,
      checkout_mode: "fixed",
      nightly_price_xof: 40000,
      manual_discount_amount_xof: 10000,
    } as DailyBookingRow;
    let original: string;
    let attempts = 0;
    rpc.mockImplementation(async (_name, params) => {
      switch (params.p_mode) {
        case "preview":
          original = params.p_request.requestId;
          return { data: snapshot };
        case "create":
          return { data: { ...draft, request_id: original } };
        case "get":
          return {
            data: {
              ...draft,
              request_id: original,
              request_data: { ...draft.request_data, requestId: original },
            },
          };
        case "confirm":
          if (++attempts === 1) throw new Error("transport");
          return {
            data: {
              ...result,
              requestId: original,
              status: "completed_previously",
              verified: false,
            },
          };
        default:
          throw new Error("unexpected mode");
      }
    });
    try {
      await act(async () =>
        root.render(
          <BookingCheckoutCorrection
            booking={booking}
            locale={locale}
            setActionError={fail}
            totalPaid={40000}
            onChanged={changed}
          />,
        ),
      );
      const set = async (el: HTMLInputElement, value: string) =>
        act(async () => {
          Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
            el,
            value,
          );
          el.dispatchEvent(new Event("input", { bubbles: true }));
        });
      const [dateField, reasonField] = host.querySelectorAll("input");
      await set(dateField, input.actualCheckOut);
      await set(reasonField, input.reason);
      await act(async () => host.querySelector("button")!.click());
      expect(host.textContent).toContain("11#101");
      expect(host.textContent).toContain("Administrator");
      const [a, b] = host.querySelectorAll<HTMLInputElement>("input[type=checkbox]");
      const [back, apply] = host.querySelectorAll("button");
      await act(async () => a.click());
      expect(apply.disabled).toBe(true);
      await act(async () => b.click());
      await act(async () => apply.click());
      expect(back.disabled).toBe(true);
      expect(host.querySelector("[role=alert]")?.textContent).toContain(original!);
      expect(changed).not.toHaveBeenCalled();
      await act(async () => apply.click());
      expect(changed).toHaveBeenCalledTimes(1);
      expect(host.textContent).toContain(locale === "zh" ? "未重复更正" : "Aucun doublon");
      expect(
        rpc.mock.calls.filter(([, arg]) => arg.p_mode === "confirm").map(([, arg]) => arg.p_id),
      ).toEqual([draft.id, draft.id]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  },
);
