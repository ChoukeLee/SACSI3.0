import { beforeEach, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";

const state = vi.hoisted(() => ({
  render: 0,
  actor: "viewer-1",
  allow: true,
  rpc: vi.fn(),
  select: vi.fn(),
  readEvidence: vi.fn(),
  readWorkspace: vi.fn(),
  resolveProject: vi.fn(),
  rooms: vi.fn(),
  records: vi.fn(),
}));
vi.mock("server-only", () => ({}));
// Node's default React export has no RSC request context. Model argument
// identity and the per-render lifetime here. A fresh object as a cache key
// would cause the two reads below to miss each other.
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  cache: <A extends unknown[], R>(read: (...args: A) => R) => {
    const lookups: { args: A; value: R; render: number }[] = [];
    return (...args: A) => {
      const hit = lookups.find(
        (v) =>
          v.render === state.render &&
          v.args.length === args.length &&
          args.every((arg, i) => Object.is(arg, v.args[i])),
      );
      if (hit) return hit.value;
      const value = read(...args);
      lookups.push({ args, value, render: state.render });
      return value;
    };
  },
}));
vi.mock("@/lib/auth", () => ({
  getCurrentUser: async () => ({ id: state.actor, role: "finance" }),
  hasPermission: () => true,
  requireRole: async (...roles: string[]) => {
    if (!state.allow || !roles.includes("finance")) throw new Error("Role required");
    return { id: state.actor };
  },
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    rpc: state.rpc,
    from: (table: string) => ({
      select: (columns: string) => {
        state.select(table, columns);
        return {
          eq() {
            return this;
          },
          order() {
            return this;
          },
          range() {
            return this;
          },
          single: state.resolveProject,
          overrideTypes: () =>
            columns.includes("lease:") ? state.readEvidence() : { data: [], count: 0, error: null },
        };
      },
    }),
  }),
}));
vi.mock("@/features/contracts/workspace-service", () => ({ readWorkspace: state.readWorkspace }));
vi.mock("@/features/leases/lease-room-overview-model", () => ({
  buildLeaseRoomOverview: state.rooms,
  buildLeaseRecordOverview: state.records,
}));
import { fetchAssetOperations } from "@/features/asset-operations/asset-operations-server";
import {
  loadApartmentLeaseOverview,
  loadUnifiedLeaseCollections,
} from "@/features/leases/unified-lease-collections-page";

const projectId = "11111111-1111-4111-8111-111111111111";
const otherId = "22222222-2222-4222-8222-222222222222";
const request = { project: projectId, locale: "fr" as const, viewerId: "viewer-1" };
beforeEach(() => {
  vi.resetAllMocks();
  state.render++;
  state.actor = request.viewerId;
  state.allow = true;
  state.rpc.mockImplementation(
    async (_name: string, { p_project_id }: { p_project_id: string }) => ({
      data: { projectId: p_project_id, assets: [], entries: [], canWrite: false },
      error: null,
    }),
  );
  state.resolveProject.mockResolvedValue({ data: { id: projectId }, error: null });
  state.readWorkspace.mockResolvedValue({ today: "2026-12-15", roomReceivables: [] });
  state.readEvidence.mockResolvedValue({ data: [], count: 0, error: null });
  state.rooms.mockReturnValue([]);
  state.records.mockReturnValue([]);
});

it("shares one RPC across follow-ups and cash while keeping their projections separate", async () => {
  const [collections, cash] = await Promise.all([
    loadUnifiedLeaseCollections(request),
    fetchAssetOperations({ projectId }),
  ]);
  expect(collections.unavailable).toEqual({ apartments: false, operatingAssets: false });
  expect(cash.leaseEvidence).toBeUndefined();
  expect(state.rpc).toHaveBeenCalledExactlyOnceWith("asset_operations_read_rpc", {
    p_project_id: projectId,
  });
  expect(state.resolveProject).toHaveBeenCalledOnce();
  expect(state.readEvidence).toHaveBeenCalledOnce();
  expect(state.records).toHaveBeenCalledOnce();
  expect(state.rooms).not.toHaveBeenCalled();
  await loadApartmentLeaseOverview(request);
  expect(state.rooms).toHaveBeenCalledOnce();
  expect(state.records).toHaveBeenCalledOnce();
  expect(state.readWorkspace).toHaveBeenCalledOnce();
});

it("never reuses RPC data across projects, verified actors or React requests", async () => {
  await fetchAssetOperations({ projectId });
  await fetchAssetOperations({ projectId: otherId });
  state.actor = "viewer-2";
  await fetchAssetOperations({ projectId });
  state.render++;
  await fetchAssetOperations({ projectId });
  expect(state.rpc).toHaveBeenCalledTimes(4);
  state.allow = false;
  await expect(fetchAssetOperations({ projectId })).rejects.toThrow("Role required");
  expect(state.rpc).toHaveBeenCalledTimes(4);
});

it("does not read either source when viewer or SACSI scope mismatches", async () => {
  for (const params of [
    { ...request, viewerId: "other" },
    { ...request, project: otherId },
    { ...request, project: "CIMAC" },
  ]) {
    expect((await loadUnifiedLeaseCollections(params)).unavailable).toEqual({
      apartments: true,
      operatingAssets: true,
    });
  }
  expect(state.rpc).not.toHaveBeenCalled();
  expect(state.readWorkspace).not.toHaveBeenCalled();
});

it("partitions the room projection by verified viewer and by render", async () => {
  await loadApartmentLeaseOverview(request);
  state.actor = "viewer-2";
  await loadApartmentLeaseOverview({ ...request, viewerId: state.actor });
  state.render++;
  await loadApartmentLeaseOverview({ ...request, viewerId: state.actor });
  expect(state.readWorkspace).toHaveBeenCalledTimes(3);
});

it("rejects a mismatched asset result and retains the apartment branch", async () => {
  state.rpc.mockResolvedValue({
    data: { projectId: otherId, assets: [], entries: [], canWrite: false },
    error: null,
  });
  const result = await loadUnifiedLeaseCollections(request);
  expect(result.unavailable).toEqual({ apartments: false, operatingAssets: true });
  expect(state.readEvidence).not.toHaveBeenCalled();
});

it("does not poison the cash projection when lease evidence is unavailable", async () => {
  state.readEvidence.mockResolvedValue({ data: null, error: { message: "private backend" } });
  const [collections, cash] = await Promise.all([
    loadUnifiedLeaseCollections(request),
    fetchAssetOperations({ projectId }),
  ]);
  expect(collections.unavailable).toEqual({ apartments: false, operatingAssets: true });
  expect(cash.projectId).toBe(projectId);
  expect(state.rpc).toHaveBeenCalledOnce();
  expect(JSON.stringify([collections, cash])).not.toContain("private backend");
});

it("keeps operating follow-ups if the apartment projection fails", async () => {
  state.records.mockImplementation(() => {
    throw new Error("bad apartment input");
  });
  const result = await loadUnifiedLeaseCollections(request);
  expect(result.unavailable).toEqual({ apartments: true, operatingAssets: false });
});

it("preserves framework interruptions through nested collection reads", async () => {
  state.readWorkspace.mockImplementation(async () => redirect("/login"));
  await expect(loadUnifiedLeaseCollections(request)).rejects.toThrow("NEXT_REDIRECT");
  await expect(loadApartmentLeaseOverview(request)).rejects.toThrow("NEXT_REDIRECT");
});
