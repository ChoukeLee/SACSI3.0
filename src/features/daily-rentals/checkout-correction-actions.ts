"use server";

import { revalidatePath } from "next/cache";
import { headers } from "next/headers";
import { getCurrentUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { businessDate } from "./receipt-analysis-query";

const transaction = "operator_booking_operation";
const deployment = `web-checkout-v1:${process.env.VERCEL_DEPLOYMENT_ID || process.env.VERCEL_GIT_COMMIT_SHA || "local"}`;
const uuid = (v: unknown): v is string =>
  typeof v === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
const date = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;

type Identity = { bookingId: string; requestId: string };
type Correction = Identity & {
  actualCheckOut: string;
  expectedCheckOut: string;
  discountAmountXof: number;
  reason: string;
};
type Confirmation = Identity & {
  confirmationId: string;
  factsChecked: boolean;
  settlementChecked: boolean;
};

async function currentAdmin() {
  if ((await headers()).has("authorization")) return null;
  const user = await getCurrentUser();
  return user?.role === "admin" ? user : null;
}

function validIdentity(input: Identity) {
  return uuid(input?.requestId) && input.requestId[14] === "4" && uuid(input.bookingId);
}

// Do not return raw database messages, booking snapshots or payment records.
function failure(message?: string, confirming = false) {
  switch (message) {
    case "operationForbidden":
    case "operationExpired":
    case "operationChanged":
    case "operationAssistanceRequired":
    case "operationInvalidDate":
    case "operationInvalidRequest":
    case "operationFinanceMismatch":
    case "operationRefundReviewRequired":
      return { ok: false, error: message } as const;
    case "operationRequestConflict":
      return { ok: false, error: "requestIdConflict" } as const;
    default:
      return {
        ok: false,
        error: confirming ? "checkoutResultUnknown" : "checkoutUnavailable",
      } as const;
  }
}

export async function prepareCheckoutCorrection(input: Correction) {
  const admin = await currentAdmin();
  if (!admin) return failure("operationForbidden");
  if (
    !validIdentity(input) ||
    !Number.isSafeInteger(input.discountAmountXof) ||
    input.discountAmountXof < 0 ||
    typeof input.reason !== "string" ||
    Array.from(input.reason.trim()).length < 5 ||
    Array.from(input.reason.trim()).length > 1000
  )
    return failure("operationInvalidRequest");
  if (
    !date(input.actualCheckOut) ||
    !date(input.expectedCheckOut) ||
    input.actualCheckOut >= input.expectedCheckOut ||
    input.actualCheckOut > businessDate()
  ) {
    return failure("operationInvalidDate");
  }
  const request = {
    operation: "correct_checkout",
    inputSource: "web",
    requestId: input.requestId,
    bookingId: input.bookingId,
    actualCheckOut: input.actualCheckOut,
    discountAmountXof: input.discountAmountXof,
    reason: input.reason.trim(),
    originalInstruction: `日租网页更正实际退房日期为 ${input.actualCheckOut}，保留原日价、优惠与收款。`,
  };
  const db = await createClient();
  const preview = await db.rpc(transaction, { p_mode: "preview", p_request: request });
  if (preview.error) return failure(preview.error.message);
  const plan = preview.data?.plan;
  if (
    plan?.operation !== request.operation ||
    plan.inputSource !== request.inputSource ||
    plan.bookingId !== request.bookingId ||
    plan.actualCheckOutBefore !== input.expectedCheckOut ||
    plan.actualCheckOutAfter !== request.actualCheckOut ||
    plan.discountBefore !== request.discountAmountXof ||
    plan.discountAfter !== request.discountAmountXof ||
    plan.adjustmentBefore !== 0 ||
    preview.data?.snapshot?.booking?.checkout_mode !== "fixed"
  )
    return failure("operationChanged");

  // The database compares this exact snapshot on creation and on confirmation
  // under locks. The browser receives just the facts needed for review.
  const { data, error } = await db.rpc(transaction, {
    p_mode: "create",
    p_request: request,
    p_snapshot: preview.data,
    p_deployment: deployment,
    p_expires_at: new Date(Date.now() + 10 * 60_000).toISOString(),
  });
  if (error) return failure(error.message);
  if (
    !uuid(data?.id) ||
    data.actor_id !== admin.id ||
    data.request_id !== request.requestId ||
    data.deployment !== deployment ||
    data.status !== "pending"
  )
    return failure("operationChanged");
  return {
    ok: true,
    review: {
      confirmationId: String(data.id),
      requestId: request.requestId,
      bookingId: request.bookingId,
      actor: admin.displayName,
      unit: String(plan.unitCode),
      guest: String(plan.guestName ?? "—"),
      agent: String(plan.bookingAgent ?? "—"),
      arrival: String(plan.checkInBefore),
      before: input.expectedCheckOut,
      after: request.actualCheckOut,
      price: Number(plan.priceAfter),
      discount: request.discountAmountXof,
      totalBefore: Number(plan.totalBefore),
      totalAfter: Number(plan.totalAfter),
      paid: Number(plan.paidAfter),
      outstanding: Number(plan.outstandingAfter),
      reason: request.reason,
    },
  } as const;
}

export async function confirmCheckoutCorrection(input: Confirmation) {
  const admin = await currentAdmin();
  if (!admin) return failure("operationForbidden");
  if (
    !validIdentity(input) ||
    !uuid(input.confirmationId) ||
    input.factsChecked !== true ||
    input.settlementChecked !== true
  )
    return failure("operationInvalidRequest");
  const db = await createClient();
  const lookup = await db.rpc(transaction, { p_mode: "get", p_id: input.confirmationId });
  if (lookup.error) return failure(lookup.error.message, true);
  const draft = lookup.data;
  const request = draft?.request_data;
  // Never use an arbitrary operation ID as a generic confirmation endpoint.
  if (
    draft?.id !== input.confirmationId ||
    draft.actor_id !== admin.id ||
    draft.request_id !== input.requestId ||
    request?.requestId !== input.requestId ||
    request.bookingId !== input.bookingId ||
    request.operation !== "correct_checkout" ||
    request.inputSource !== "web"
  )
    return failure("operationForbidden");
  if (draft.deployment !== deployment) return failure("operationExpired");

  const { data, error } = await db.rpc(transaction, {
    p_mode: "confirm",
    p_id: input.confirmationId,
    p_deployment: deployment,
  });
  if (error) return failure(error.message, true);
  const completed = data?.status === "completed" && data.verified === true;
  const previous = data?.status === "completed_previously" && data.verified === false;
  if (
    (!completed && !previous) ||
    data.requestId !== input.requestId ||
    data.bookingId !== input.bookingId ||
    data.operation !== "correct_checkout"
  )
    return failure(undefined, true);
  for (const path of ["/", "/daily-rentals", "/management", "/finance", "/reports"]) {
    revalidatePath(path);
    revalidatePath(path === "/" ? "/fr" : `/fr${path}`);
  }
  return { ok: true, previous } as const;
}
