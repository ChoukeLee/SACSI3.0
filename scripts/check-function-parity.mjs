// Node 24. Only use the disposable, loopback-only native test cluster here.
// Read the same query on the intended hosted project with official Supabase tools.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createNativePaymentPostgres } from "../tests/helpers/native-payment-postgres.ts";
import { installApplicationRebuild } from "../tests/helpers/application-rebuild.ts";

const [, , expected, archived] = process.argv;
assert.match(expected ?? "", /^[a-f0-9]{64}$/, "Expected deployed function fingerprint");
assert.equal(
  archived,
  "8",
  "Eight disabled routines expected on the existing SACSI production project",
);
const cluster = await createNativePaymentPostgres();
try {
  const db = await cluster.connect();
  await installApplicationRebuild(db);
  const {
    rows: [local],
  } = await db.query(readFileSync(new URL("./application-functions.sql", import.meta.url), "utf8"));
  assert.equal(local.archived, 0);
  assert.equal(local.fingerprint, expected, "Application function catalog differs from deployment");
  console.log(
    JSON.stringify({ active: local.active, archivedOnProduction: Number(archived), match: true }),
  );
} finally {
  await cluster.close();
}
