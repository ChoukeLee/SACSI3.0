import { expect, it, vi } from "vitest";
import {
  parseMissingRentPeriods,
  MissingRentPeriodsClient,
  // @ts-expect-error Separately distributed connector is plain ESM.
} from "../operator-connector/missing-rent-periods.mjs";
const actor = "11111111-1111-4111-8111-111111111111";
const request = {
  requestId: "22222222-2222-4222-8222-222222222222",
  contractId: "33333333-3333-4333-8333-333333333333",
  periods: [
    { start: "2026-10-01", end: "2026-10-31", paidXof: 950000 },
    { start: "2026-11-01", end: "2026-11-30", paidXof: 850000 },
  ],
  amountXof: 1800000,
  paymentDate: "2026-12-08",
  paymentMethod: "cash",
  reason: "Explicit two month receipt, October and November; leave 100000 outstanding.",
  inputSource: "natural_language",
};
function operator(role = "admin") {
  return {
    capabilities: async () => ({ identity: { userId: actor, role } }),
    token: async () => "synthetic",
    config: { supabaseUrl: "https://synthetic.invalid", publishableKey: "synthetic" },
  };
}
const review = {
  periodsProtocolVersion: 1,
  actorId: actor,
  contractId: request.contractId,
  token: "a".repeat(32),
  contract: { id: request.contractId, monthly_rent_xof: 950000, paid_through_date: "2026-08-31" },
};
const response = (data: unknown) => ({ ok: true, json: async () => data });
it("preserves exact facts and source", () => {
  expect(parseMissingRentPeriods(request)).toEqual(request);
  expect(parseMissingRentPeriods({ ...request, inputSource: "excel_screenshot" }).inputSource).toBe(
    "excel_screenshot",
  );
});
it.each([
  { amountXof: 1900000 },
  { amountXof: 0 },
  { periods: [] },
  { periods: [{ start: "2026-10-02", end: "2026-10-31", paidXof: 1800000 }] },
  {
    periods: [
      { start: "2026-10-01", end: "2026-10-31", paidXof: 950000 },
      { start: "2026-12-01", end: "2026-12-31", paidXof: 850000 },
    ],
  },
  { currency: "USD" },
  { actualCollector: "invented" },
  { reason: "" },
])("rejects malformed data before transport: %j", (patch) => {
  expect(() => parseMissingRentPeriods({ ...request, ...patch })).toThrow();
});
it("freezes the snapshot and contract monthly price before execution", async () => {
  const transport = vi.fn(async (url: string) =>
    response(
      url.endsWith("status_rpc") ? { status: "not_found", requestId: request.requestId } : review,
    ),
  );
  const c = new MissingRentPeriodsClient(operator(), transport),
    p = await c.prepare(request);
  expect(p.input.expectedToken).toBe(review.token);
  expect(p.request).toEqual(request);
  expect(transport).toHaveBeenCalledTimes(2);
  await expect(
    c.prepare({
      ...request,
      periods: [
        { ...request.periods[0], paidXof: 850000 },
        { ...request.periods[1], paidXof: 950000 },
      ],
    }),
  ).rejects.toThrow("missing_rent_periods_contract_requires_review");
  await expect(
    c.execute({ ...p, request: { ...p.request, paymentDate: "2026-12-07" } }),
  ).rejects.toThrow("missing_rent_periods_prepared_request_changed");
});
it("does not submit on changed identity or unavailable protocol", async () => {
  const transport = vi.fn(async (url: string) =>
    response(
      url.endsWith("status_rpc")
        ? { status: "not_found", requestId: request.requestId }
        : { ...review, periodsProtocolVersion: 0 },
    ),
  );
  await expect(
    new MissingRentPeriodsClient(operator("finance"), transport).prepare(request),
  ).rejects.toThrow("missing_rent_periods_permission_denied");
  expect(transport).not.toHaveBeenCalled();
  await expect(
    new MissingRentPeriodsClient(operator(), transport).prepare(request),
  ).rejects.toThrow("missing_rent_periods_protocol_not_available");
});
it("sends one mutation and never retries an unknown outcome", async () => {
  const transport = vi.fn(async (url: string) => {
    if (url.endsWith("collect_missing_rent_periods_rpc")) throw Error("network");
    return response(
      url.endsWith("status_rpc") ? { status: "not_found", requestId: request.requestId } : review,
    );
  });
  const c = new MissingRentPeriodsClient(operator(), transport),
    p = await c.prepare(request);
  await expect(c.execute(p)).rejects.toThrow(
    "missing_rent_periods_outcome_unknown_keep_original_request_id",
  );
  expect(
    transport.mock.calls.filter(([url]) => url.endsWith("collect_missing_rent_periods_rpc")),
  ).toHaveLength(1);
  await c.status(p);
  expect(
    transport.mock.calls.filter(([url]) => url.endsWith("collect_missing_rent_periods_rpc")),
  ).toHaveLength(1);
  await expect(c.rpc("arbitrary_rpc", {})).rejects.toThrow(
    "unsupported_missing_rent_periods_operation",
  );
});
