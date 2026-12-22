import { beforeEach, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  assertContractWorkspaceBoundary,
  contractBuildingsForWorkArea,
} from "@/features/contracts/workspace-boundary";
import { parseWorkspaceQuery } from "@/features/contracts/workspace-model";
import {
  workspaceFixture,
  workspaceProject,
  workspaceBuilding,
} from "./fixtures/contract-workspace";

const parkProject = "88888888-8888-4888-8888-888888888888";
const parkBuilding = "99999999-9999-4999-8999-999999999999";
const buildings = [
  workspaceFixture().buildings[0],
  {
    id: parkBuilding,
    code: "CIMAC-B01",
    display_name: "Park",
    project_id: parkProject,
    project: { id: parkProject, code: "CIMAC", display_name: "Park" },
  },
];
const order = vi.fn();
const chain = { select: vi.fn(), eq: vi.fn(), order };
const client = { from: vi.fn(() => chain) } as unknown as Pick<SupabaseClient, "from">;
beforeEach(() => {
  vi.clearAllMocks();
  chain.select.mockReturnValue(chain);
  chain.eq.mockReturnValue(chain);
  order.mockResolvedValue({ data: buildings, error: null });
});

it("exposes only SACSI and rejects retired selectors even from older clients", () => {
  expect(contractBuildingsForWorkArea(buildings, "sacsi").map((b) => b.id)).toEqual([
    workspaceBuilding,
  ]);
  expect(() => contractBuildingsForWorkArea(buildings, "cimac" as never)).toThrow();
});
it.each([
  ["", ""],
  [parkProject, ""],
  ["", parkBuilding],
  [parkProject, workspaceBuilding],
  [workspaceProject, parkBuilding],
])("rejects invalid scope project=%s building=%s", async (projectId, buildingId) => {
  await expect(
    assertContractWorkspaceBoundary(
      client,
      parseWorkspaceQuery({ projectId, buildingId }),
      "sacsi",
    ),
  ).rejects.toMatchObject({ status: 403 });
  if (!projectId && !buildingId) expect(client.from).not.toHaveBeenCalled();
});
it.each([workspaceProject, ""])("accepts the authorized building under %s", async (projectId) => {
  const result = await assertContractWorkspaceBoundary(
    client,
    parseWorkspaceQuery({ projectId, buildingId: workspaceBuilding }),
    "sacsi",
  );
  expect(result.map((b) => b.id)).toEqual([workspaceBuilding]);
  expect(chain.eq).toHaveBeenCalledWith("project.is_active", true);
});
it("does not broaden failed reads", async () => {
  order.mockResolvedValue({ data: null, error: { message: "offline" } });
  await expect(
    assertContractWorkspaceBoundary(
      client,
      parseWorkspaceQuery({ projectId: workspaceProject }),
      "sacsi",
    ),
  ).rejects.toMatchObject({ status: 503 });
});
