import { isDeepStrictEqual } from "node:util";
import { paymentJournal, withDatabase } from "./personal-database.mjs";
import { MissingRentPeriodsClient, parseMissingRentPeriods } from "./missing-rent-periods.mjs";

// A submission is always initiated by a person. A previously attempted request,
// including one with a lost response, can only be looked up, never replayed.
export function submitPersonalRentPeriods(email, request) {
  const r = parseMissingRentPeriods(request);
  return withDatabase(email, async (db, actor) => {
    const client = new MissingRentPeriodsClient(db, email, actor.id);
    const journal = paymentJournal(actor.id, r.requestId);
    const stored = journal.read();
    if (stored) {
      if (!isDeepStrictEqual(stored.request, r))
        throw Error("missing_rent_periods_prepared_request_changed");
      return client.status(stored);
    }
    const prepared = await client.prepare(r);
    return client.execute(prepared, () => journal.save(prepared));
  });
}

export function verifyPersonalRentPeriods(email, requestId) {
  return withDatabase(email, async (db, actor) => {
    const stored = paymentJournal(actor.id, requestId).read();
    if (!stored) throw Error("missing_rent_periods_journal_required");
    return new MissingRentPeriodsClient(db, email, actor.id).status(stored);
  });
}
