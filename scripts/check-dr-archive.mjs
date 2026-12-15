import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { seal, unseal, digest, quoteIdentifier, normalizeDumpSchema } from "./lib/dr-archive.mjs";
const key = randomBytes(32),
  input = randomBytes(1024 * 1024);
const blob = seal(input, key);
assert.deepEqual(unseal(blob, key), input);
assert.equal(digest(unseal(blob, key)), digest(input));
assert.notDeepEqual(seal(input, key), blob);
assert.throws(() => unseal(blob, randomBytes(32)));
const corrupt = Buffer.from(blob);
corrupt[30] ^= 1;
assert.throws(() => unseal(corrupt, key));
assert.throws(() => unseal(blob.subarray(0, 15), key));
assert.throws(() => unseal(Buffer.concat([blob, Buffer.from("x")]), key));
assert.equal(quoteIdentifier('a"b'), '"a""b"');
assert.deepEqual(unseal(seal(Buffer.alloc(0), key), key), Buffer.alloc(0));
const grouped = `CREATE TABLE public.cimac_apartment_reservations (
    CONSTRAINT cimac_apartment_reservations_reserver_name_check CHECK ((((length(btrim(reserver_name)) >= 1) AND (length(btrim(reserver_name)) <= 200)) AND (reserver_name = btrim(reserver_name)) AND (reserver_name !~ '[[:cntrl:]]'::text))),
    CONSTRAINT unrelated CHECK (true)
);`;
const flat = grouped.replace("((((length", "(((length").replace("200))", "200)");
assert.equal(normalizeDumpSchema(grouped), flat);
for (const [from, to] of [
  ["200", "201"],
  [">= 1", "> 1"],
  ["!~", "~"],
  [" AND ", " OR "],
  ["true", "false"],
]) {
  assert.notEqual(normalizeDumpSchema(grouped.replace(from, to)), normalizeDumpSchema(flat));
}
const otherTable = grouped.replace(
  "TABLE public.cimac_apartment_reservations",
  "TABLE public.other",
);
assert.equal(normalizeDumpSchema(otherTable), otherTable);
console.log(
  "PASS: archive roundtrip, hash, random nonce, wrong key, corruption, truncation, appended data, identifiers, empty payload",
);
