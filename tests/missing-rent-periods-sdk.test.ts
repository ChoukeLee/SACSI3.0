import { expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, readdirSync, unlinkSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
// @ts-expect-error Windows SDK helper is plain ESM.
import * as personal from "../scripts/lib/personal-database.mjs";
import {
  submitPersonalRentPeriods,
  verifyPersonalRentPeriods,
  // @ts-expect-error Windows SDK helper is plain ESM.
} from "../scripts/lib/personal-rent-periods.mjs";
import {
  parseMissingRentPeriods,
  MissingRentPeriodsClient,
  // @ts-expect-error SDK helper is plain ESM.
} from "../scripts/lib/missing-rent-periods.mjs";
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
function database(
  handler: (name: string) => Promise<unknown>,
  role = "admin",
  email = "synthetic@test.invalid",
) {
  return {
    auth: {
      getUser: async () => ({
        data: { user: { id: actor, email, role: "authenticated", is_anonymous: false } },
        error: null,
      }),
    },
    rpc: async (name: string) => (name === "current_user_role" ? response(role) : handler(name)),
  };
}
const review = {
  periodsProtocolVersion: 1,
  actorId: actor,
  contractId: request.contractId,
  token: "a".repeat(32),
  contract: { id: request.contractId, monthly_rent_xof: 950000, paid_through_date: "2026-08-31" },
};
const response = (data: unknown) => ({ data, error: null });
it.runIf(process.platform === "win32")(
  "persists an encrypted receipt before the first attempt and never replays a lost response",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "sacsi-offline-test-"));
    vi.stubEnv("LOCALAPPDATA", home);
    const email = "synthetic@test.invalid";
    let attempts = 0;
    const db = database(async (name) => {
      if (name === "missing_rent_periods_status_rpc")
        return response({ requestId: request.requestId, status: "not_found" });
      if (name === "missing_rent_periods_review_rpc") return response(review);
      if (name === "collect_missing_rent_periods_rpc") {
        attempts++;
        expect(personal.paymentJournal(actor, request.requestId).read().request).toEqual(request);
        throw Error("network");
      }
      throw Error("unexpected");
    });
    const stub = vi
      .spyOn(personal, "withDatabase")
      .mockImplementation(async (_email: unknown, fn: unknown) =>
        (fn as (client: unknown, user: unknown) => unknown)(db, { id: actor }),
      );
    try {
      await expect(submitPersonalRentPeriods(email, request)).rejects.toThrow("outcome_unknown");
      expect((await submitPersonalRentPeriods(email, request)).status).toBe("not_found");
      expect((await verifyPersonalRentPeriods(email, request.requestId)).status).toBe("not_found");
      await expect(
        submitPersonalRentPeriods(email, { ...request, paymentDate: "2026-12-09" }),
      ).rejects.toThrow("changed");
      expect(attempts).toBe(1);
      expect(() => personal.paymentJournal(actor, "../")).toThrow();
      const folder = join(home, "SACSI", "supabase", "afadqifyaoixkvxywxqb", "rent-periods", actor);
      const file = join(folder, request.requestId + ".dpapi");
      expect(readFileSync(file).includes(request.reason)).toBe(false);
      expect(readdirSync(folder)).toHaveLength(1);
      unlinkSync(file);
      for (const dir of [
        folder,
        join(folder, ".."),
        join(folder, "../.."),
        join(folder, "../../.."),
        join(home, "SACSI"),
        home,
      ])
        rmdirSync(dir);
    } finally {
      stub.mockRestore();
      vi.unstubAllEnvs();
    }
  },
  30000,
);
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
  const c = new MissingRentPeriodsClient(database(transport), "synthetic@test.invalid", actor),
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
    new MissingRentPeriodsClient(
      database(transport, "finance"),
      "synthetic@test.invalid",
      actor,
    ).prepare(request),
  ).rejects.toThrow("missing_rent_periods_permission_denied");
  expect(transport).not.toHaveBeenCalled();
  await expect(
    new MissingRentPeriodsClient(database(transport), "synthetic@test.invalid", actor).prepare(
      request,
    ),
  ).rejects.toThrow("missing_rent_periods_protocol_not_available");
});
it("sends one mutation and never retries an unknown outcome", async () => {
  const transport = vi.fn(async (url: string) => {
    if (url.endsWith("collect_missing_rent_periods_rpc")) throw Error("network");
    return response(
      url.endsWith("status_rpc") ? { status: "not_found", requestId: request.requestId } : review,
    );
  });
  const c = new MissingRentPeriodsClient(database(transport), "synthetic@test.invalid", actor),
    p = await c.prepare(request);
  await expect(c.execute(p, async () => {})).rejects.toThrow(
    "missing_rent_periods_outcome_unknown_keep_original_request_id",
  );
  expect(
    transport.mock.calls.filter(([url]) => url.endsWith("collect_missing_rent_periods_rpc")),
  ).toHaveLength(1);
  await c.status(p);
  await expect(c.execute(p, async () => {})).rejects.toThrow(
    "missing_rent_periods_outcome_unknown_keep_original_request_id",
  );
  expect(
    transport.mock.calls.filter(([url]) => url.endsWith("collect_missing_rent_periods_rpc")),
  ).toHaveLength(1);
  await expect(c.rpc("arbitrary_rpc", {})).rejects.toThrow(
    "unsupported_missing_rent_periods_operation",
  );
});
it("requires durable submission state before a write and does not write if journaling fails", async () => {
  const transport = vi.fn(async (name: string) =>
    response(
      name.endsWith("status_rpc") ? { status: "not_found", requestId: request.requestId } : review,
    ),
  );
  const c = new MissingRentPeriodsClient(database(transport), "synthetic@test.invalid", actor),
    p = await c.prepare(request);
  await expect(c.execute(p)).rejects.toThrow("missing_rent_periods_journal_required");
  await expect(
    c.execute(p, async () => {
      throw Error("journal_failed");
    }),
  ).rejects.toThrow("journal_failed");
  expect(
    transport.mock.calls.filter(([name]) => name === "collect_missing_rent_periods_rpc"),
  ).toHaveLength(0);
});
it("rejects an email mismatch before querying role or business records", async () => {
  const transport = vi.fn();
  await expect(
    new MissingRentPeriodsClient(
      database(transport, "admin", "another@test.invalid"),
      "synthetic@test.invalid",
      actor,
    ).prepare(request),
  ).rejects.toThrow("missing_rent_periods_identity_mismatch");
  expect(transport).not.toHaveBeenCalled();
});
