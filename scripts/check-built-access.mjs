// Exercise the built middleware and HTTP handlers with no cookies or bearer credentials.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

// A middleware response must not mask a page or export still present in the build.
const builtRoutes = JSON.parse(await readFile(".next/server/app-paths-manifest.json", "utf8"));
assert.deepEqual(
  Object.keys(builtRoutes).filter((key) =>
    /^\/(?:fr\/)?cimac(?:\/|$)|^\/api\/finance\/cimac-export(?:\/|$)/i.test(key),
  ),
  [],
  "Retired workspace routes must be absent from the application bundle",
);

const host = "127.0.0.1";
const socket = createServer().listen(0, host);
await once(socket, "listening");
const { port } = socket.address();
await new Promise((resolve) => socket.close(resolve));
const base = "http://" + host + ":" + port;
const app = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "start", "--hostname", host, "-p", String(port)],
  {
    windowsHide: true,
    stdio: "ignore",
    env: {
      ...process.env,
      NODE_ENV: "production",
      NEXT_TELEMETRY_DISABLED: "1",
      NEXT_PUBLIC_SUPABASE_URL: "https://placeholder.supabase.co",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "placeholder-anon-key",
      SUPABASE_SERVICE_ROLE_KEY: "placeholder-service-role",
      NEXT_PUBLIC_SENTRY_DSN: "",
      SENTRY_DSN: "",
    },
  },
);
const stopped = once(app, "exit");
const get = (path) => fetch(base + path, { redirect: "manual", signal: AbortSignal.timeout(8000) });
try {
  let login;
  for (let i = 0; i < 100 && !login; i++) {
    assert.equal(app.exitCode, null, "Run npm run build before the access check");
    await sleep(150);
    login = await get("/login").catch(() => null);
  }
  assert.equal(login?.status, 200);
  assert.ok((await login.text()).includes('type="password"'));
  const pages = [
    "/operator",
    "/management",
    "/leases",
    "/sales",
    "/daily-rentals",
    "/finance",
    "/reports",
    "/asset-operations",
    "/customers",
    "/settings/audit-logs",
  ];
  for (const locale of ["", "/fr"]) {
    for (const path of pages) {
      const response = await get(locale + path);
      assert.equal(response.status, 307, locale + path);
      const location = new URL(response.headers.get("location"), base);
      assert.equal(location.pathname, "/login");
      assert.equal(location.searchParams.get("redirect"), locale + path);
      await response.body?.cancel();
    }
  }
  const retiredWorkspacePaths = [
    "/cimac",
    "/fr/cimac",
    "/cimac/apartments?room=216",
    "/fr/cimac/contracts",
    "/api/finance/cimac-export",
  ];
  for (const path of retiredWorkspacePaths) {
    const response = await get(path);
    assert.equal(response.status, 410, path);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    await response.body?.cancel();
  }
  const retiredRoutes = [
    ["GET", "/api/operator/v1/booking-operations/status"],
    ["GET", "/api/operator/v1/native-collections/status"],
    ["GET", "/api/operator/inbox"],
    ["POST", "/api/operator/v1/actions"],
    ["POST", "/api/operator/v1/booking-cancellations"],
    ["GET", "/api/operator/v1/booking-cancellations"],
    [
      "POST",
      "/api/operator/v1/booking-operations/confirmations/11111111-1111-4111-8111-111111111111",
    ],
    ["POST", "/api/operator/v1/booking-operations/drafts"],
    ["POST", "/api/operator/v1/booking-operations/execute"],
    ["POST", "/api/operator/v1/booking-operations/options"],
    ["POST", "/api/operator/v1/booking-operations/prepare"],
    ["POST", "/api/operator/v1/booking-operations/preview"],
    ["POST", "/api/operator/v1/bookings/confirmations/11111111-1111-4111-8111-111111111111"],
    ["POST", "/api/operator/v1/bookings/drafts"],
    ["POST", "/api/operator/v1/bookings/execute"],
    ["POST", "/api/operator/v1/bookings/plan"],
    ["POST", "/api/operator/v1/bookings/prepare"],
    ["POST", "/api/operator/v1/bookings/search"],
    ["GET", "/api/operator/v1/bookings/status"],
    ["GET", "/api/operator/v1/capabilities"],
    ["POST", "/api/operator/v1/cimac-apartment-reservations/execute"],
    ["POST", "/api/operator/v1/cimac-apartment-reservations/query"],
    ["GET", "/api/operator/v1/cimac-apartment-reservations/status"],
    ["POST", "/api/operator/v1/cimac-finance/execute"],
    ["POST", "/api/operator/v1/cimac-finance/prepare"],
    ["POST", "/api/operator/v1/cimac-finance/query"],
    ["GET", "/api/operator/v1/cimac-finance/status"],
    ["POST", "/api/operator/v1/cimac-maintenance/execute"],
    ["POST", "/api/operator/v1/cimac-maintenance/prepare"],
    ["POST", "/api/operator/v1/cimac-maintenance/query"],
    ["GET", "/api/operator/v1/cimac-maintenance/status"],
    ["POST", "/api/operator/v1/collections/11111111-1111-4111-8111-111111111111"],
    ["POST", "/api/operator/v1/collections/drafts"],
    ["POST", "/api/operator/v1/collections/execute"],
    ["POST", "/api/operator/v1/collections/prepare"],
    ["POST", "/api/operator/v1/collections/query"],
    ["GET", "/api/operator/v1/collections/status"],
    ["POST", "/api/operator/v1/confirmations/11111111-1111-4111-8111-111111111111"],
    ["POST", "/api/operator/v1/confirmations/drafts"],
    ["POST", "/api/operator/v1/confirmations/execute"],
    ["POST", "/api/operator/v1/confirmations/prepare"],
    ["GET", "/api/operator/v1/confirmations/status"],
    ["POST", "/api/operator/v1/native-collections/execute"],
    ["POST", "/api/operator/v1/native-collections/prepare"],
    ["POST", "/api/operator/v1/native-collections/query"],
  ];
  for (const [method, path] of retiredRoutes) {
    const r = await fetch(base + path, {
      method,
      redirect: "manual",
      headers: { Authorization: "Bearer synthetic-retired-client" },
      signal: AbortSignal.timeout(8000),
    });
    assert.equal(r.status, 410);
    assert.match(r.headers.get("cache-control") || "", /no-store/);
    assert.equal((await r.json()).code, "operator_retired");
  }
  const inbox = await get("/api/tasks");
  assert.equal(inbox.status, 401);
  console.log(
    JSON.stringify({
      login: 200,
      protectedPaths: 2 * pages.length,
      retired: 410,
      retiredWorkspacePaths: retiredWorkspacePaths.length,
      endpoints: retiredRoutes.length,
      inbox: 401,
    }),
  );
} finally {
  if (app.exitCode === null) app.kill();
  await stopped;
}
