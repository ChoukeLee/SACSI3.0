// A standard Supabase client for the signed-in employee. No business endpoints,
// background process, tool protocol, shared service key or automatic write replay.
import { createClient } from "@supabase/supabase-js";
import { spawnSync } from "node:child_process";
import {
  readFileSync,
  writeFileSync,
  renameSync,
  mkdirSync,
  unlinkSync,
  existsSync,
  rmdirSync,
} from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";

const project = "afadqifyaoixkvxywxqb";
const sessionKey = "sacsi-auth";
const url = "https://" + project + ".supabase.co";
export function publicConfig(env) {
  const key = env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  if (env.NEXT_PUBLIC_SUPABASE_URL !== url) throw Error("Unexpected SACSI database");
  if (!/^sb_publishable_[\w-]+$/.test(key)) {
    let claims;
    try {
      claims = JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString());
    } catch {}
    if (claims?.role !== "anon" || claims?.ref !== project)
      throw Error("Public SACSI key required");
  }
  return { url, key };
}

// Use the interactive Windows account's DPAPI. No secret appears on the command line.
function transform(value, protect) {
  const script =
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;" +
    "$v=[Convert]::FromBase64String([Console]::In.ReadToEnd());" +
    "$r=[Security.Cryptography.ProtectedData]::" +
    (protect ? "Protect" : "Unprotect") +
    "($v,$null,[Security.Cryptography.DataProtectionScope]::CurrentUser);" +
    "[Console]::Out.Write([Convert]::ToBase64String($r))";
  const result = spawnSync(
    join(process.env.SystemRoot, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
    ["-NoProfile", "-NonInteractive", "-Command", script],
    { windowsHide: true, encoding: "utf8", input: Buffer.from(value).toString("base64") },
  );
  if (result.status !== 0 || !result.stdout) throw Error("Session protection failed");
  return Buffer.from(result.stdout, "base64");
}
export function sessionStorage(directory) {
  const file = join(directory, "personal.session"),
    tmp = file + ".tmp";
  return {
    getItem(key = sessionKey) {
      return key !== sessionKey
        ? null
        : existsSync(file)
          ? transform(readFileSync(file), false).toString("utf8")
          : null;
    },
    setItem(key, value) {
      if (key !== sessionKey) throw Error("Unexpected Supabase auth storage key");
      const data = transform(Buffer.from(value, "utf8"), true);
      writeFileSync(tmp, data, { mode: 0o600 });
      renameSync(tmp, file);
    },
    removeItem(key = sessionKey) {
      if (key === sessionKey && existsSync(file)) unlinkSync(file);
    },
  };
}
// Each receipt has one immutable, employee-bound file. A torn write blocks
// submission and can never be mistaken for permission to reissue a payment.
export function paymentJournal(actorId, requestId) {
  if (
    process.platform !== "win32" ||
    !process.env.LOCALAPPDATA ||
    ![actorId, requestId].every(
      (id) => typeof id === "string" && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id),
    )
  )
    throw Error("Invalid personal payment journal");
  const directory = join(
    process.env.LOCALAPPDATA,
    "SACSI",
    "supabase",
    project,
    "rent-periods",
    actorId,
  );
  const file = join(directory, requestId + ".dpapi");
  function read() {
    if (!existsSync(file)) return null;
    const content = JSON.parse(transform(readFileSync(file), false).toString("utf8"));
    if (
      content.project !== project ||
      content.kind !== "rent-periods-v1" ||
      content.prepared?.actorId !== actorId ||
      content.prepared?.request?.requestId !== requestId
    )
      throw Error("Invalid personal payment evidence");
    return content.prepared;
  }
  return {
    read,
    save(prepared) {
      if (prepared?.actorId !== actorId || prepared?.request?.requestId !== requestId)
        throw Error("Invalid payment identity");
      const bytes = Buffer.from(JSON.stringify({ project, kind: "rent-periods-v1", prepared }));
      const sealed = transform(bytes, true);
      mkdirSync(directory, { recursive: true });
      writeFileSync(file, sealed, { flag: "wx", flush: true, mode: 0o600 });
      if (JSON.stringify(read()) !== JSON.stringify(prepared))
        throw Error("Personal payment evidence not verified");
    },
  };
}
export async function verifyIdentity(db, expectedEmail) {
  const { data, error } = await db.auth.getUser();
  const user = data?.user;
  if (
    error ||
    !user?.id ||
    !user.email ||
    user.is_anonymous ||
    user.role !== "authenticated" ||
    user.email.toLowerCase() !== expectedEmail?.trim().toLowerCase()
  )
    throw Error("SACSI login required or account mismatch");
  const profile = await db.from("user_profiles").select("role").eq("id", user.id).single();
  if (
    profile.error ||
    !["admin", "boss", "front_desk", "finance", "rental_sales"].includes(profile.data?.role)
  )
    throw Error("SACSI profile unavailable");
  return { id: user.id, role: profile.data.role };
}

async function localClient(run) {
  if (process.platform !== "win32" || !process.env.LOCALAPPDATA)
    throw Error("Windows account required for DPAPI");
  const env = existsSync(".env.local") ? parseEnv(readFileSync(".env.local", "utf8")) : process.env;
  const { key } = publicConfig(env);
  const directory = join(process.env.LOCALAPPDATA, "SACSI", "supabase", project);
  mkdirSync(directory, { recursive: true });
  // Keep rotating refresh tokens serialized across Codex processes.
  const lock = join(directory, "active.lock");
  mkdirSync(lock);
  try {
    const storage = sessionStorage(directory);
    const db = createClient(url, key, {
      auth: {
        storageKey: sessionKey,
        storage,
        persistSession: true,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: { fetch: (input, init) => fetch(input, { ...init, redirect: "error" }) },
    });
    return await run(db, storage);
  } finally {
    rmdirSync(lock);
  }
}

export function withDatabase(expectedEmail, run) {
  return localClient(async (db) => {
    const actor = await verifyIdentity(db, expectedEmail);
    return run(db, actor);
  });
}
export function signIn(email, password) {
  return localClient(async (db, storage) => {
    if (storage.getItem()) throw Error("Sign out the existing profile before changing accounts");
    const { error } = await db.auth.signInWithPassword({ email, password });
    if (error) throw Error("SACSI login failed");
    try {
      return await verifyIdentity(db, email);
    } catch (err) {
      await db.auth.signOut({ scope: "local" }).catch(() => {});
      storage.removeItem();
      throw err;
    }
  });
}
export function signOut() {
  return localClient(async (db, storage) => {
    try {
      const { error } = await db.auth.signOut({ scope: "local" });
      if (error) throw Error("Session revocation not verified");
    } finally {
      storage.removeItem();
    }
  });
}
