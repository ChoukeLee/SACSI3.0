// Exercise the built middleware and HTTP handlers with no cookies or bearer credentials.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:net";
import { setTimeout as sleep } from "node:timers/promises";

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
    "/management",
    "/leases",
    "/sales",
    "/daily-rentals",
    "/finance",
    "/reports",
    "/asset-operations",
    "/customers",
    "/cimac",
    "/cimac/apartments",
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
  const api = await get("/api/operator/v1/capabilities");
  assert.equal(api.status, 401);
  assert.match(api.headers.get("cache-control") || "", /no-store/);
  assert.equal((await api.json()).code, "missing_or_invalid_session");
  console.log(JSON.stringify({ login: 200, protectedPaths: 2 * pages.length, operator: 401 }));
} finally {
  if (app.exitCode === null) app.kill();
  await stopped;
}
