import type { PendingDailyPaymentIdentity } from "./daily-payment-request";

const databaseName = "sacsi-daily-payment-identities-v1";
const storeName = "pending";

/** A read/write transaction reserves one canonical request across tabs without Web Locks.
 * Store only request identity and a digest, never financial values or credentials.
 * No timeout or automatic expiry may discard an uncertain financial request.
 */
async function transact<T>(
  apply: (store: IDBObjectStore, complete: (value: T) => void) => void,
): Promise<T> {
  return new Promise((resolve, reject) => {
    if (!globalThis.indexedDB) {
      reject(Error("dailyPaymentStorageUnavailable"));
      return;
    }
    const open = indexedDB.open(databaseName, 1);
    let blocked = false;
    open.onupgradeneeded = () => open.result.createObjectStore(storeName);
    open.onblocked = () => {
      blocked = true;
      reject(Error("dailyPaymentStorageUnavailable"));
    };
    open.onerror = () => reject(Error("dailyPaymentStorageUnavailable"));
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) return db.close();
      db.onversionchange = () => db.close();
      const tx = db.transaction(storeName, "readwrite");
      let result: T;
      tx.oncomplete = () => {
        db.close();
        resolve(result);
      };
      tx.onabort = () => {
        db.close();
        reject(Error("dailyPaymentStorageUnavailable"));
      };
      tx.onerror = () => {
        /* onabort handles the failed transaction. */
      };
      try {
        apply(tx.objectStore(storeName), (value) => {
          result = value;
        });
      } catch {
        tx.abort();
      }
    };
  });
}

export async function reserveDailyPaymentIdentity(
  key: string,
  candidate: PendingDailyPaymentIdentity,
  read: () => PendingDailyPaymentIdentity | null,
  write: (value: PendingDailyPaymentIdentity) => void,
) {
  return transact<{ identity: PendingDailyPaymentIdentity; created: boolean }>((store, done) => {
    const request = store.get(key);
    request.onsuccess = () => {
      try {
        const stored = request.result as
          { identity: PendingDailyPaymentIdentity; contended: boolean } | undefined;
        const local = read();
        const identity = stored?.identity ?? local ?? candidate;
        // Validate stored records too; damage must never be treated as a fresh request.
        if (
          !identity ||
          typeof identity !== "object" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
            identity.requestId,
          ) ||
          !/^[0-9a-f]{64}$/.test(identity.fingerprint) ||
          !/^\d{4}-\d{2}-\d{2}$/.test(identity.paymentDate) ||
          (local &&
            (local.requestId !== identity.requestId ||
              local.fingerprint !== identity.fingerprint ||
              local.paymentDate !== identity.paymentDate))
        )
          throw Error("identityChanged");
        if (!stored) store.add({ identity, contended: false }, key);
        else store.put({ identity, contended: true }, key);
        write(identity);
        done({ identity, created: !stored && !local });
      } catch {
        store.transaction.abort();
      }
    };
  });
}

/** Called only after verified completion or a definitive first rejection. */
export async function releaseDailyPaymentIdentity(
  key: string,
  requestId: string,
  releaseLocal: () => boolean,
  verified: boolean,
) {
  return transact<boolean>((store, done) => {
    const request = store.get(key);
    request.onsuccess = () => {
      try {
        if (
          request.result?.identity?.requestId !== requestId ||
          (!verified && request.result.contended) ||
          !releaseLocal()
        )
          return done(false);
        store.delete(key);
        done(true);
      } catch {
        store.transaction.abort();
      }
    };
  });
}
