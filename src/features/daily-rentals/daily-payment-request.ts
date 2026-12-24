import {
  reserveDailyPaymentIdentity,
  releaseDailyPaymentIdentity,
} from "./daily-payment-identity-store";
import type { recordSupplementaryPayment, verifyDailyPayment } from "./actions";

type Payment = { amount: number; paymentDate: string };
type Scope = { bookingId: string; viewerId: string };
export type PendingDailyPaymentIdentity = {
  requestId: string;
  fingerprint: string;
  paymentDate: string;
};
type Pending = PendingDailyPaymentIdentity;
type Result = Awaited<ReturnType<typeof recordSupplementaryPayment>>;

export const paymentKey = (scope: Scope) =>
  `sacsi:daily-payment:v1:${scope.viewerId}:${scope.bookingId}`;

// Survives reloads and closing the browser. No names, amounts or credentials on disk.
export function readPending(storage: Storage, key: string): Pending | null {
  const raw = storage.getItem(key);
  if (raw === null) return null;
  const row = JSON.parse(raw);
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
      row?.requestId,
    ) ||
    !/^[0-9a-f]{64}$/.test(row?.fingerprint) ||
    !/^\d{4}-\d{2}-\d{2}$/.test(row?.paymentDate)
  )
    throw Error("dailyPaymentStorageUnavailable");
  return row;
}

async function fingerprint(key: string, requestId: string, input: Payment) {
  const bytes = new TextEncoder().encode(
    JSON.stringify([key, requestId, input.amount, input.paymentDate]),
  );
  const buffer = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(buffer), (b) => b.toString(16).padStart(2, "0")).join("");
}

const failure = (error: string) => ({ success: false, error });
const unresolved = failure("dailyPaymentUnknown");
const activeSubmissions = new Set<string>();

// Older secure browser contexts provide Web Crypto before randomUUID/Web Locks.
// Keep UUID v4 request IDs backed by the browser CSPRNG, never Math.random.
function newRequestId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// A null input is strictly read-only. Retrying a payment requires an explicit
// submission of the same values and uses the database's original request lock.
export async function submitDailyPayment(
  scope: Scope,
  input: Payment | null,
  record: typeof recordSupplementaryPayment,
  verify: typeof verifyDailyPayment,
): Promise<Result> {
  if (!scope.viewerId || !scope.bookingId) return failure("dailySessionChanged");
  if (input && (!Number.isSafeInteger(input.amount) || input.amount <= 0))
    return failure("invalidPaymentAmount");
  const key = paymentKey(scope);
  async function run(reservation?: { identity: Pending; created: boolean }): Promise<Result> {
    const storage = window.localStorage;
    const pending = reservation
      ? reservation.created
        ? null
        : reservation.identity
      : readPending(storage, key);
    if (pending === null && input === null) return failure("dailyPaymentRefresh");
    const requestId = reservation?.identity.requestId ?? pending?.requestId ?? newRequestId();
    const identity = { ...scope, requestId };
    const releaseLocal = () => {
      if (readPending(storage, key)?.requestId !== requestId) return false;
      storage.removeItem(key);
      return storage.getItem(key) === null;
    };
    const release = (verified: boolean) =>
      reservation
        ? releaseDailyPaymentIdentity(key, requestId, releaseLocal, verified)
        : Promise.resolve(releaseLocal());
    if (pending) {
      const check = await verify(identity).catch(() => null);
      if (check?.state === "verified") {
        if (pending.fingerprint !== (await fingerprint(key, requestId, check))) return unresolved;
        // Even if the typed amount changed, never book another payment as a
        // side-effect of recovering an earlier success.
        if (input && pending.fingerprint !== (await fingerprint(key, requestId, input)))
          return failure("dailyPaymentRecovered");
        return (await release(true)) ? { success: true } : unresolved;
      }
      if (check?.state !== "missing") return unresolved;
      if (!input || pending.fingerprint !== (await fingerprint(key, requestId, input)))
        return failure("dailyPaymentRetryOriginal");
    }
    if (!input) return unresolved;
    const digest = await fingerprint(key, requestId, input);
    if (!pending && !reservation) {
      if (storage.getItem(key) !== null) return unresolved;
      storage.setItem(
        key,
        JSON.stringify({ requestId, fingerprint: digest, paymentDate: input.paymentDate }),
      );
    }
    if (readPending(storage, key)?.requestId !== requestId) return unresolved;
    try {
      const result = await record({ ...identity, ...input });
      if (!result.success && result.rejected && !pending) {
        return (await release(false)) ? result : unresolved;
      }
      const check = await verify(identity);
      if (check.state !== "verified" || digest !== (await fingerprint(key, requestId, check)))
        return unresolved;
      if (!(await release(true))) return unresolved;
      return { success: true, data: result.success ? result.data : undefined };
    } catch {
      return unresolved;
    }
  }
  if (activeSubmissions.has(key)) return failure("dailyPaymentBusy");
  activeSubmissions.add(key);
  try {
    // Never enqueue a second tab behind a successful write: by the time its
    // callback runs the first identity could already have been cleared.
    const reserveAndRun = async () => {
      const storage = window.localStorage;
      const local = readPending(storage, key);
      if (!local && !input) return failure("dailyPaymentRefresh");
      const requestId = local?.requestId ?? newRequestId();
      const candidate = local ?? {
        requestId,
        paymentDate: input!.paymentDate,
        fingerprint: await fingerprint(key, requestId, input!),
      };
      const reservation = await reserveDailyPaymentIdentity(
        key,
        candidate,
        () => readPending(storage, key),
        (identity) => storage.setItem(key, JSON.stringify(identity)),
      );
      return await run(reservation);
    };
    if (!navigator.locks) return await reserveAndRun();
    return await navigator.locks.request(key, { ifAvailable: true }, (lock) =>
      lock ? reserveAndRun() : Promise.resolve(failure("dailyPaymentBusy")),
    );
  } catch {
    return failure("dailyPaymentStorageUnavailable");
  } finally {
    activeSubmissions.delete(key);
  }
}
