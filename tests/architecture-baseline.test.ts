import { existsSync, readFileSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import deployed from "../supabase/baselines/deployed-20261215.json";
import manifest from "../supabase/baselines/rebuild-manifest.json";
import {
  confirmedImport,
  verifiedImports,
  legacyAssetCorrection,
} from "../src/features/asset-operations/legacy-evidence";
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

it("does not ship the retired operator client or publish its build commands", () => {
  expect(existsSync("operator-connector/mcp-server.mjs")).toBe(false);
  expect(existsSync("operator-connector/cli.mjs")).toBe(false);
  const scripts = JSON.parse(readFileSync("package.json", "utf8")).scripts;
  expect(Object.values(scripts).join(" ")).not.toMatch(
    /operator-connector|sync-operator-finance|package-(production|local)-operator/,
  );
});
