// Keep the standalone employee package self-contained, without a second hand-written parser.
import ts from "typescript";
import { readFileSync, writeFileSync } from "node:fs";
const root = new URL("../", import.meta.url);
const read = (name) => readFileSync(new URL(name, root), "utf8").replace(/\r\n/g, "\n");
const parser = read("src/features/business-actions/cimac-finance.ts");
const verifier = read("src/features/business-actions/cimac-finance-verification.ts").replace(
  /^import[\s\S]*?from\s*"\.\/cimac-finance";\s*/,
  "",
);
const compiled = ts.transpileModule(parser + "\n" + verifier, {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
}).outputText;
const prefix =
  '// Standalone mirror of the bounded HTTP finance contract and raw-row verifier.\nimport { isDeepStrictEqual } from "node:util";\nimport { createHash } from "node:crypto";\n';
const suffix =
  '\nexport function normalizeCimacFinanceRequest(value) { return parseCimacFinance({...value, protocolVersion: value?.protocolVersion ?? "1.0", connectorVersion: value?.connectorVersion ?? "0.9.0"}); }\n';
const target = "operator-connector/cimac-finance.mjs";
if (process.argv.includes("--write"))
  writeFileSync(new URL(target, root), prefix + compiled + suffix);
else if (read(target) !== prefix + compiled + suffix)
  throw new Error("Regenerate with node scripts/sync-operator-finance.mjs --write");
