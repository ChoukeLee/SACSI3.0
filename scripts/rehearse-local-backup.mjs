// Read-only archive check. Restore only into a newly generated, offline, memory-backed DB.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { backupInput, docker } from "./lib/dr-local-runtime.mjs";
import { digest, quoteIdentifier, tableDigests, unseal } from "./lib/dr-archive.mjs";

let phase = "archive",
  id;
const name = "sacsi-rehearsal-" + randomUUID();
const schemas = ["public", "private", "auth", "storage", "supabase_migrations"];
const exec = (args, input) => docker(["exec", "-i", id, ...args], input);
const sql = (query) =>
  exec(
    ["psql", "-X", "-U", "supabase_admin", "-d", "postgres", "-qAt", "-v", "ON_ERROR_STOP=1"],
    query,
  ).trim();
const normalize = (sqlText) =>
  sqlText
    .split(/\r?\n/)
    .filter((line) => line.trim() && !/^(--|\\(?:un)?restrict)/.test(line))
    .join("\n");
try {
  const { directory, manifest, key, dump } = backupInput(process.argv[2] ?? "");
  assert.deepEqual(manifest.schemas, schemas);
  assert.equal(manifest.image, "public.ecr.aws/supabase/postgres:17.6.1.167");
  assert.equal(manifest.storage.entries.length, manifest.storage.objects);
  for (const entry of manifest.storage.entries) {
    assert.match(entry.file, /^storage-\d{6}\.aes$/);
    const bytes = readFileSync(join(directory, entry.file));
    assert.equal(digest(bytes), entry.cipherSha256);
    const raw = unseal(bytes, key);
    assert.equal(raw.length, entry.bytes);
    assert.equal(digest(raw), entry.sha256);
  }
  phase = "fresh container";
  id = docker([
    "run",
    "--detach",
    "--rm",
    "--pull=never",
    "--log-driver=none",
    "--network",
    "none",
    "--name",
    name,
    "--tmpfs",
    "/var/lib/postgresql/data:rw,size=1400m",
    "--tmpfs",
    "/tmp:rw,size=256m",
    "--env",
    "POSTGRES_USER=supabase_admin",
    "--env",
    "POSTGRES_HOST=/var/run/postgresql",
    "--env",
    "POSTGRES_DB=postgres",
    "--env",
    "POSTGRES_PASSWORD=" + randomUUID(),
    "--env",
    "POSTGRES_INITDB_ARGS=--allow-group-access --locale-provider=icu --encoding=UTF-8 --icu-locale=en_US.UTF-8",
    "--entrypoint",
    "docker-entrypoint.sh",
    manifest.image,
    "postgres",
    "-D",
    "/etc/postgresql",
  ]).trim();
  assert.match(id, /^[a-f0-9]{64}$/);
  const [info] = JSON.parse(docker(["inspect", id]));
  assert.equal(info.Name, "/" + name);
  assert.equal(info.HostConfig.NetworkMode, "none");
  assert.ok(info.HostConfig.Tmpfs["/var/lib/postgresql/data"]);
  assert.equal(info.Mounts.filter((m) => m.Type !== "tmpfs").length, 0);
  phase = "database startup";
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    await sleep(1000);
    try {
      if (
        ["postgres", ".postgres-wrapp"].includes(exec(["cat", "/proc/1/comm"]).trim()) &&
        sql("select 1") === "1"
      ) {
        ready = true;
        break;
      }
    } catch {
      /* Initial bootstrap may briefly start a temporary server. */
    }
  }
  assert.ok(ready);
  phase = "isolation";
  assert.equal(sql("show data_directory"), "/var/lib/postgresql/data");
  assert.equal(sql("select count(*) from pg_tables where schemaname='public'"), "0");
  const roles = new Set(sql("select rolname from pg_roles").split(/\r?\n/));
  for (const { rolname } of manifest.roles) {
    if (!roles.has(rolname) && !rolname.startsWith("pg_"))
      sql("create role " + quoteIdentifier(rolname) + " nologin;");
  }
  phase = "schema check";
  const expected = exec(
    [
      "sh",
      "-c",
      "umask 077; cat > /tmp/restore.dump && pg_restore --schema-only --file=- /tmp/restore.dump",
    ],
    dump,
  );
  assert.ok(
    !/CREATE\s+(?:FOREIGN\s+TABLE|SERVER|SUBSCRIPTION|EVENT\s+TRIGGER)|\b(?:http_post|http_get|dblink_connect|cron\.schedule)\s*\(/i.test(
      expected,
    ),
  );
  assert.ok(!expected.includes("REVOKE USAGE ON SCHEMA public FROM PUBLIC;"));
  phase = "restore";
  sql("DROP SCHEMA IF EXISTS public, private, auth, storage, supabase_migrations CASCADE;");
  exec([
    "pg_restore",
    "--single-transaction",
    "--exit-on-error",
    "-U",
    "supabase_admin",
    "-d",
    "postgres",
    "/tmp/restore.dump",
  ]);
  sql("GRANT USAGE ON SCHEMA public TO PUBLIC;");
  phase = "table hashes";
  const actual = await tableDigests(
    {
      async query(q, args) {
        if (args) {
          assert.deepEqual(args, [schemas]);
          q = q.replace("$1", "ARRAY[" + schemas.map((s) => "'" + s + "'").join(",") + "]");
        }
        return {
          rows: JSON.parse(
            sql(
              "SET timezone='UTC'; SET datestyle='ISO, MDY'; select coalesce(json_agg(r),'[]'::json) from (" +
                q +
                ") r;",
            ),
          ),
        };
      },
    },
    schemas,
  );
  assert.deepEqual(actual, manifest.tables);
  phase = "structure";
  const restored = exec([
    "pg_dump",
    "-U",
    "supabase_admin",
    "-d",
    "postgres",
    "--schema-only",
    "--no-publications",
    "--no-subscriptions",
    ...schemas.flatMap((s) => ["--schema", s]),
  ]);
  assert.equal(digest(normalize(expected)), digest(normalize(restored)));
  console.log(
    JSON.stringify({
      snapshot: manifest.snapshotAt,
      database: "restored",
      tables: actual.length,
      schemaAndDataMatch: true,
      storageFiles: manifest.storage.objects,
      servicesTested: false,
    }),
  );
} catch (error) {
  // Never include data, credentials, SQL or server diagnostics.
  console.error(JSON.stringify({ failed: true, phase, code: error.code ?? "rehearsal_failed" }));
  process.exitCode = 1;
} finally {
  if (id && /^[a-f0-9]{64}$/.test(id)) {
    try {
      docker(["rm", "-f", id]);
    } catch {
      if (docker(["ps", "-aq", "--filter", "id=" + id]).trim()) {
        console.error("Cleanup required for " + name);
        process.exitCode = 1;
      }
    }
  }
}
