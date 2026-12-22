import { describe, expect, it } from "vitest";
import {
  isUnsupportedContractScope,
  resolveContractProjectLink,
} from "@/features/contracts/project-link";
describe("contract project navigation", () => {
  const buildings = [{ project_id: "allowed", project: { code: "SACSI" } }];
  it("resolves UUID or visible project code without inferring project from building code", () => {
    expect(resolveContractProjectLink(buildings, "allowed")).toBe("allowed");
    expect(resolveContractProjectLink(buildings, "sacsi")).toBe("allowed");
    expect(resolveContractProjectLink(buildings)).toBeUndefined();
  });
  it("rejects duplicate, missing or unauthorized project targets instead of silently falling back", () => {
    expect(() => resolveContractProjectLink(buildings, "forbidden")).toThrow(
      "ContractProjectUnavailable",
    );
    expect(() => resolveContractProjectLink(buildings, ["allowed", "forbidden"])).toThrow(
      "ContractProjectUnavailable",
    );
    expect(() => resolveContractProjectLink([], "allowed")).toThrow("ContractProjectUnavailable");
  });
});

it.each([
  { project: "  cIMac " },
  { project: "33c1528b-6c2f-45fd-bbf1-92863765809a" },
  { project: ["SACSI", "CIMAC"] },
  { workspace: "cimac" },
  { workspace: ["sacsi", "cimac"] },
])("rejects retired or ambiguous contract bookmarks before defaults %j", (scope) => {
  expect(isUnsupportedContractScope(scope)).toBe(true);
});
it("allows SACSI bookmarks and omitted scopes", () => {
  expect(isUnsupportedContractScope({})).toBe(false);
  expect(isUnsupportedContractScope({ project: "SACSI", workspace: "sacsi" })).toBe(false);
});
