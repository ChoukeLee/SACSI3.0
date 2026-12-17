import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import * as retired from "@/app/api/operator/[[...path]]/route";
import { GET } from "@/app/api/tasks/route";
import { POST } from "@/app/api/tasks/[kind]/[id]/route";
import { confirmationDeployment } from "@/features/business-actions/task-confirmation";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), client: vi.fn(), rpc: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.auth }));
vi.mock("@/lib/supabase/server", () => ({ createClient: mocks.client }));
vi.mock("@/features/business-actions/operator-inbox-read", () => ({ readOperatorInbox: vi.fn() }));
const origin = "https://sacsi.invalid";
const id = "11111111-1111-4111-8111-111111111111";
function confirm(kind: string, headers: Record<string, string> = { origin }, value = id) {
  return POST(
    new Request(origin + "/api/tasks/" + kind + "/" + value, { method: "POST", headers }),
    { params: Promise.resolve({ kind, id: value }) },
  );
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv("SACSI_WEB_ORIGIN", origin);
  mocks.auth.mockResolvedValue({ id: "actor" });
  mocks.client.mockResolvedValue({ rpc: mocks.rpc });
});
afterEach(() => {
  vi.unstubAllEnvs();
});
it("never passes retired requests through to auth, the request body or the DB", async () => {
  for (const method of ["GET", "POST", "PUT", "PATCH", "OPTIONS", "HEAD", "DELETE"] as const) {
    const reply = retired[method]();
    expect(reply.status).toBe(410);
    expect(reply.headers.get("cache-control")).toContain("no-store");
    expect(await reply.json()).toEqual({ code: "operator_retired" });
  }
  expect(mocks.auth).not.toHaveBeenCalled();
  expect(mocks.client).not.toHaveBeenCalled();
});
it("rejects bearer tokens for task reads even with a login", async () => {
  expect(
    (
      await GET(
        new NextRequest(origin + "/api/tasks", { headers: { authorization: "Bearer old" } }),
      )
    ).status,
  ).toBe(403);
  expect(mocks.auth).not.toHaveBeenCalled();
});
it.each(["confirmations", "collections", "daily-workflows", "booking-operations"])(
  "requires same-origin browser identity and UUID for %s",
  async (kind) => {
    for (const headers of [
      { origin: "https://other.invalid" },
      {},
      { origin, authorization: "Bearer old" },
    ] as Record<string, string>[])
      expect((await confirm(kind, headers)).status).toBe(403);
    expect((await confirm(kind, { origin }, "mismatch")).status).toBe(400);
    expect(mocks.auth).not.toHaveBeenCalled();
    mocks.auth.mockResolvedValue(null);
    expect((await confirm(kind)).status).toBe(401);
    expect(mocks.rpc).not.toHaveBeenCalled();
  },
);
it("does not pass arbitrary operations to Supabase", async () => {
  expect((await confirm("execute")).status).toBe(404);
  expect(mocks.rpc).not.toHaveBeenCalled();
});
it.each(["daily-workflows", "collections", "confirmations"])(
  "fails closed for deployment changes on %s",
  async (kind) => {
    mocks.rpc.mockResolvedValue({
      data: { deployment: "stale", request: { confirmationDeployment: "stale" } },
    });
    expect((await confirm(kind)).status).toBe(409);
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  },
);
it("keeps booking confirmations bound to their original deployment and account", async () => {
  mocks.rpc
    .mockResolvedValueOnce({ error: { message: "operationForbidden" } })
    .mockResolvedValueOnce({ data: { status: "completed_previously" } });
  expect((await confirm("booking-operations")).status).toBe(403);
  expect((await confirm("booking-operations")).status).toBe(200);
  expect(mocks.rpc).toHaveBeenCalledWith("operator_booking_operation", {
    p_id: id,
    p_mode: "confirm",
    p_deployment: confirmationDeployment(),
  });
});
it("does not report success when the daily collection amount changed", async () => {
  mocks.rpc
    .mockResolvedValueOnce({
      data: {
        deployment: confirmationDeployment(),
        request_id: id,
        request_data: { amountXof: 123 },
      },
    })
    .mockResolvedValueOnce({ data: { verified: true, requestId: id, amountXof: 456 } });
  expect((await confirm("daily-workflows")).status).toBe(503);
});
