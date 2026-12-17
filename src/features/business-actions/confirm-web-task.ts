import { getCurrentUser } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { parseRecordDailyPaymentInput } from "./operator-action-contract";
import { verifyOperatorPaymentEvidence } from "./operator-payment-verification";
import { collectionFeedback } from "./operator-batch";
import {
  confirmationReply as reply,
  confirmationError,
  confirmationDeployment,
  confirmationIdValid,
  confirmationBrowserOriginMatches,
} from "./task-confirmation";
function collectionError(error: { message?: string }, unknownOutcome = false) {
  const code = error.message?.match(
    /\b(collection[A-Za-z]+|invalidCollection[A-Za-z]+|duplicateCollection[A-Za-z]+|invalid_batch_[a-z_]+|duplicate_batch_[a-z_]+|row_total_mismatch|batch_total_mismatch)\b/,
  )?.[0];
  return reply(
    {
      code: code || (unknownOutcome ? "collection_outcome_unknown" : "collection_unavailable"),
      message: collectionFeedback(code || ""),
    },
    code === "collectionForbidden"
      ? 403
      : code === "collectionDuplicateCheckUnavailable"
        ? 503
        : code
          ? 409
          : 503,
  );
}

async function confirmCollection(auth: WebActor, id: string) {
  try {
    const draft = await auth.supabase.rpc("get_operator_collection", { p_id: id });
    if (draft.error) return collectionError(draft.error);
    if (draft.data.deployment !== confirmationDeployment())
      return reply({ code: "confirmation_deployment_changed" }, 409);
    const result = await auth.supabase.rpc("confirm_operator_collection", { p_id: id });
    if (result.error) return collectionError(result.error, true);
    if (
      result.data?.verified !== true ||
      result.data.requestId !== draft.data.request_id ||
      result.data.totalXof !== draft.data.request_data.totalXof
    )
      return collectionError({ message: "collectionResultInvalid" }, true);
    return reply(result.data, 200);
  } catch {
    return collectionError({}, true);
  }
}

function workflowFeedback(code: string) {
  const messages: Record<string, string> = {
    workflowForbidden: "请使用创建本单的账号，并确认仍有房间及业务操作权限。",
    workflowChanged: "订单或账务已变化，请保留原请求号，重新核对后替换旧确认单。",
    workflowExpired: "确认单已过期或被替换，请保留原请求号重新准备。",
    workflowRequestConflict: "原请求已被使用或内容不同，请先查原单，不能换号重录。",
    workflowRoomConflict: "房间存在住期或其他业务冲突，请先核对。",
    workflowSpecialPricingOrState: "订单状态或计价不适用，请联系维护者协助核算。",
    workflowFinanceMismatch: "订单、应收与付款不一致，需要先对账。",
    workflowOverpayment: "付款超过调整后的应收，可能涉及退款，请先核对。",
    workflowInvalidDate: "请重新核对住期和付款日期。",
    workflowInvalidRequest: "确认资料不完整或格式有误。",
    confirmation_deployment_changed: "服务器版本已变化，请用原请求号重新准备确认单。",
  };
  return messages[code] ?? "操作结果尚未核实，请保留原请求号查询或联系维护者，切勿换号重录。";
}
function confirmDailyWorkflowError(error: { message?: string }) {
  const code = error.message?.match(/\bworkflow[A-Za-z]+\b/)?.[0] ?? "workflow_unavailable";
  return reply(
    { code, message: workflowFeedback(code) },
    code === "workflowForbidden" ? 403 : code === "workflow_unavailable" ? 503 : 409,
  );
}

async function confirmDailyWorkflow(auth: WebActor, id: string) {
  try {
    const current = await auth.supabase.rpc("get_daily_workflow", { p_id: id });
    if (current.error) return confirmDailyWorkflowError(current.error);
    if (current.data.deployment !== confirmationDeployment())
      return reply({ code: "confirmation_deployment_changed" }, 409);
    const result = await auth.supabase.rpc("confirm_daily_workflow", { p_id: id });
    if (result.error) return confirmDailyWorkflowError(result.error);
    if (
      result.data?.verified !== true ||
      result.data.requestId !== current.data.request_id ||
      result.data.amountXof !== current.data.request_data.amountXof
    )
      return reply({ code: "workflow_unknown_outcome" }, 503);
    return reply(result.data, 200);
  } catch {
    return reply({ code: "workflow_unknown_outcome" }, 503);
  }
}

function confirmBookingOperationError(error: { message?: string }) {
  const code = error.message?.match(/\boperation[A-Za-z]+\b/)?.[0] ?? "operation_unavailable";
  const messages: Record<string, string> = {
    operationForbidden: "账号或业务权限不匹配，请使用本单的实际操作账号。",
    operationChanged: "业务记录已经变化，请保留原请求号，重新核对并替换旧确认单。",
    operationExpired: "确认单已过期、已替换或服务器版本变化，请用原请求号重新准备。",
    operationAssistanceRequired: "该情况不适用当前快捷流程，请联系 Chucke 核对，不能拆单绕过。",
    operationFinanceMismatch: "订单与账务不一致，请先对账，不要重复录入。",
    operationRefundReviewRequired:
      "请核对已退房订单的最终应收、已收和实际退款；不能超额退款或把冲正当退款。",
    operationInvalidDate: "实际退房日期须符合当前业务允许的日期范围，且不能晚于业务当天。",
    operationRoomConflict: "房间存在冲突、清洁或不可用状态，请核对后处理。",
    operationRequestConflict: "请求号已用于其他业务，请核对原单，勿换号重录。",
  };
  return reply(
    {
      code,
      message: messages[code] ?? "结果尚未核实，请保留原请求号查询；如需协助，请联系 Chucke。",
    },
    code === "operationForbidden" ? 403 : code === "operation_unavailable" ? 503 : 409,
  );
}

async function confirmBookingOperation(auth: WebActor, id: string) {
  try {
    const result = await auth.supabase.rpc("operator_booking_operation", {
      p_mode: "confirm",
      p_id: id,
      p_deployment: confirmationDeployment(),
    });
    if (result.error) return confirmBookingOperationError(result.error);
    if (!["completed", "completed_previously"].includes(result.data?.status))
      return reply({ code: "operation_unknown_outcome" }, 503);
    return reply(result.data, 200);
  } catch {
    return reply({ code: "operation_unknown_outcome" }, 503);
  }
}

async function confirmPayment(auth: WebActor, id: string) {
  try {
    const draft = await auth.supabase.rpc("get_operator_payment_confirmation", { p_id: id });
    if (draft.error) return confirmationError(draft.error);
    const data = draft.data;
    if (data?.status === "superseded") return reply({ code: "confirmationSuperseded" }, 409);
    if (data?.request?.confirmationDeployment !== confirmationDeployment())
      return reply({ code: "confirmation_deployment_changed" }, 409);
    const input = parseRecordDailyPaymentInput(data.request.input);
    if (!input.success) return reply({ code: "invalid_confirmation_record" }, 409);
    let result;
    try {
      result = await auth.supabase.rpc("confirm_operator_payment", { p_id: id });
    } catch {
      return confirmationError({}, true);
    }
    if (result.error) return confirmationError(result.error, true);
    const evidence = verifyOperatorPaymentEvidence(result.data?.verification, {
      ...input.data,
      requestId: data.request.requestId,
      actorId: auth.user.id,
    });
    if (!evidence.verified)
      return reply(
        {
          code: "confirmation_result_unverified",
          requestId: data.request.requestId,
          message: "结果复查未通过，请保留原确认单，不要新建付款。",
        },
        503,
      );
    return reply({ status: "completed", requestId: data.request.requestId }, 200);
  } catch {
    return confirmationError({});
  }
}

type WebActor = { user: { id: string }; supabase: Awaited<ReturnType<typeof createClient>> };
// Outstanding browser confirmations remain bound to their original author and deployment.
export async function confirmWebTask(request: Request, kind: string, id: string) {
  if (request.headers.has("authorization") || !confirmationBrowserOriginMatches(request))
    return reply({ code: "browser_confirmation_required" }, 403);
  if (!confirmationIdValid(id)) return reply({ code: "invalid_confirmation_id" }, 400);
  const user = await getCurrentUser();
  if (!user) return reply({ code: "missing_or_invalid_session" }, 401);
  const auth = { user, supabase: await createClient() };
  switch (kind) {
    case "confirmations":
      return confirmPayment(auth, id);
    case "collections":
      return confirmCollection(auth, id);
    case "daily-workflows":
      return confirmDailyWorkflow(auth, id);
    case "booking-operations":
      return confirmBookingOperation(auth, id);
    default:
      return reply({ code: "invalid_task_type" }, 404);
  }
}
