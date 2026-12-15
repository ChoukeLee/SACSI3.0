import { readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import deployed from "../supabase/baselines/deployed-20261215.json";
import manifest from "../supabase/baselines/rebuild-manifest.json";
import {
  confirmedImport,
  verifiedImports,
  legacyAssetCorrection,
} from "../src/features/asset-operations/legacy-evidence";
// @ts-expect-error standalone employee client
import { instructions, tools } from "../operator-connector/mcp-tools.mjs";

it("pins the November to December release by migration content, including differently stamped files", () => {
  const dir = "supabase/migrations/";
  const files = readdirSync(dir).filter((file) => file.endsWith(".sql"));
  const scope = files.filter((f) => f >= deployed.since && f.slice(0, 14) <= deployed.through);
  expect(scope.length).toEqual(Object.keys(deployed.versions).length);
  for (const item of Object.values(deployed.versions)) {
    const matching = scope.filter((file) => file.slice(15) === item.name + ".sql");
    expect(matching, item.name).toHaveLength(1);
    const sql = readFileSync(dir + matching[0], "utf8")
      .replace(/\r\n/g, "\n")
      .replace(/^[ \t\n\r]+|[ \t\n\r]+$/g, "");
    expect(createHash("sha256").update(sql).digest("hex"), item.name).toBe(item.sha256);
  }
  const planned = [...manifest.overlays, ...manifest.excluded].map((item) => item.file);
  for (const file of files.filter((f) => f >= deployed.since)) expect(planned).toContain(file);
});

it("keeps the exact reviewed imports separate from new files and unrelated projects", () => {
  for (const v of verifiedImports) {
    const key = `sha256:${v.sha256}|file:${v.file}|sheet:sample`;
    expect(confirmedImport(key)?.id).toBe(v.id);
    expect(confirmedImport(key.replace(v.file, "replacement.xlsx"))).toBeUndefined();
    expect(confirmedImport(key.replace(v.sha256, "0".repeat(64)))).toBeUndefined();
  }
  const asset = { projectId: "sacsi", sourceKey: "warehouse:guoji" };
  expect(legacyAssetCorrection(asset, "sacsi")?.category).toBe("land");
  expect(legacyAssetCorrection(asset, "other")).toBeUndefined();
  expect(legacyAssetCorrection(asset)).toBeUndefined();
});

it("keeps global connector guidance concise and financial exceptions attached to their own tools", () => {
  expect(instructions.length).toBeLessThan(550);
  expect(instructions).not.toMatch(/231|电梯|CIMAC|老仓库/);
  expect(instructions).toContain("verified=true");
  expect(instructions).toContain("不猜金额");
  const entries = new Map<string, string>(
    tools.map((tool: { name: string; description: string }) => [tool.name, tool.description]),
  );
  expect(entries.get("execute_cimac_finance")).toContain("受保护铺位");
  expect(entries.get("execute_native_collection")).toContain("不跨币抵账");
  expect(entries.get("execute_cimac_apartment_reservations")).toContain("未收款");
});
