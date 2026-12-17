// @vitest-environment node
import { it, expect, vi, afterEach } from "vitest";
import { existsSync, mkdtempSync, readFileSync, rmdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
// @ts-expect-error Local SDK helper used outside the Next application.
import * as personal from "../scripts/lib/personal-database.mjs";
const { publicConfig, verifyIdentity, withDatabase, signIn, signOut } = personal;

const project = "afadqifyaoixkvxywxqb",
  origin = "https://" + project + ".supabase.co";
const config = {
  NEXT_PUBLIC_SUPABASE_URL: origin,
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "sb_publishable_example",
};
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it("requires the SACSI origin and only a public key", () => {
  expect(publicConfig(config).url).toBe(origin);
  for (const key of [
    "",
    "sb_secret_test",
    "a." +
      Buffer.from(JSON.stringify({ ref: project, role: "service_role" })).toString("base64url") +
      ".x",
  ])
    expect(() => publicConfig({ ...config, NEXT_PUBLIC_SUPABASE_ANON_KEY: key })).toThrow();
  expect(() =>
    publicConfig({ ...config, NEXT_PUBLIC_SUPABASE_URL: "https://other.supabase.co" }),
  ).toThrow();
});
const email = "synthetic@example.invalid";
const user = {
  id: "11111111-1111-4111-8111-111111111111",
  email,
  role: "authenticated",
  is_anonymous: false,
};
it("does not start business work using a missing, mismatched or unrecognized profile", async () => {
  const single = vi.fn().mockResolvedValue({ data: { role: "unknown" } });
  const db = {
    auth: { getUser: vi.fn().mockResolvedValue({ data: { user } }) },
    from: () => ({ select: () => ({ eq: () => ({ single }) }) }),
  };
  await expect(verifyIdentity(db, "other@example.invalid")).rejects.toThrow();
  expect(single).not.toHaveBeenCalled();
  await expect(verifyIdentity(db, email)).rejects.toThrow();
  db.auth.getUser.mockResolvedValue({ error: {}, data: null });
  await expect(verifyIdentity(db, email)).rejects.toThrow();
  expect(single).toHaveBeenCalledTimes(1);
});
it.runIf(process.platform === "win32")(
  "uses a personal encrypted session, rechecks identity, and logs out locally with the official SDK",
  async () => {
    const home = mkdtempSync(join(tmpdir(), "sacsi-sdk-test-"));
    vi.stubEnv("LOCALAPPDATA", home);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", origin);
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", config.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    const session = join(home, "SACSI", "supabase", project, "personal.session");
    const access = "synthetic-opaque-session",
      refresh = "synthetic-secret-for-test";
    const seen: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string, init: RequestInit) => {
        const url = new URL(input);
        if (url.origin !== origin) throw Error("unexpected endpoint");
        seen.push(url.pathname);
        if (url.pathname === "/auth/v1/token")
          return Response.json({
            access_token: access,
            refresh_token: refresh,
            expires_in: 3600,
            token_type: "bearer",
            user,
          });
        if (new Headers(init.headers).get("authorization") !== "Bearer " + access)
          throw Error("missing employee identity");
        if (url.pathname === "/auth/v1/user") return Response.json(user);
        if (url.pathname === "/rest/v1/user_profiles") return Response.json({ role: "finance" });
        if (url.pathname === "/auth/v1/logout" && url.searchParams.get("scope") === "local")
          return new Response(null, { status: 204 });
        throw Error("unexpected request");
      }),
    );
    expect(await signIn(email, "synthetic")).toMatchObject({ id: user.id, role: "finance" });
    const encrypted = readFileSync(session);
    for (const value of [email, access, refresh]) expect(encrypted.includes(value)).toBe(false);
    const work = vi.fn();
    await expect(withDatabase("different@example.invalid", work)).rejects.toThrow();
    expect(work).not.toHaveBeenCalled();
    await withDatabase(email, work);
    expect(work).toHaveBeenCalledTimes(1);
    expect(seen.filter((v) => v === "/auth/v1/user").length).toBeGreaterThanOrEqual(3);
    await signOut();
    expect(existsSync(session)).toBe(false);
    expect(seen).toContain("/auth/v1/logout");
    for (const path of [
      join(home, "SACSI", "supabase", project),
      join(home, "SACSI", "supabase"),
      join(home, "SACSI"),
      home,
    ])
      rmdirSync(path);
  },
  30000,
);
