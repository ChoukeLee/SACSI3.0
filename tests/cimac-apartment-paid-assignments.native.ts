import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import { applicationMigrationSql, installApplicationRebuild } from "./helpers/application-rebuild";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
import {
  parseApartmentPaidRequest,
  verifyApartmentPaidResult,
} from "../src/features/cimac/cimac-apartment-paid-model";

type Json = Record<string, any>;
const migration = "20261130220635_cimac_apartment_paid_assignments.sql";
let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>;
let db: pg.Client, actor: string, project: string, building: string;
let originalInput: Json, originalResult: Json, originalReservation: Json, originalMove: Json;
let source203: string, target206: string, moveRequest: string, sourceStamp: string;

async function owner(sql: string, values: unknown[] = [], client = db) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claims','{}',false)");
  return client.query(sql, values);
}
async function login(client = db) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: actor, role: "authenticated" }),
  ]);
  await client.query("set role authenticated");
}
async function room(no: string) {
  return (
    await owner(
      "select u.*,to_jsonb(u)->>'updated_at' stamp,p.monthly_rent_xof,p.monthly_property_fee_xof from units u join cimac_apartment_profiles p on p.unit_id=u.id where u.building_id=$1 and u.unit_no=$2",
      [building, no],
    )
  ).rows[0];
}
async function paidInput(nos: string[], v2 = false): Promise<Json> {
  const units: Json[] = [];
  for (const no of nos) units.push(await room(no));
  const input: Json = {
    requestId: randomUUID(),
    originalInstruction: "Synthetic explicit future paid reservation without actual occupation",
    customerName: "Synthetic payer " + randomUUID(),
    agreementStartDate: "2027-01-01",
    agreementEndDate: "2028-12-31",
    paidPeriodStart: "2027-01-01",
    paidPeriodEnd: "2027-03-31",
    paymentDate: "2026-11-17",
    paymentMethod: "cash",
    currency: "XOF",
    sourceRef: "synthetic-assignment-receipt:" + randomUUID(),
    externalReceiptNo: "SYNTHETIC-" + randomUUID(),
    reason: "Synthetic independently authorized receipt and pending agreement",
    totalAmountXof: 0,
    rooms: units.map((u) => ({
      unitId: u.id,
      expectedUnitUpdatedAt: u.stamp,
      expectedHoldId: null,
      expectedHoldUpdatedAt: null,
      monthlyRentXof: Number(u.monthly_rent_xof),
      depositMonths: 2,
      rentPrepayMonths: 3,
      depositAmountXof: Number(u.monthly_rent_xof) * 2,
      rentAmountXof: Number(u.monthly_rent_xof) * 3,
      ...(v2
        ? {
            propertyFeeAmountXof: Number(u.monthly_property_fee_xof) * 12,
            propertyPeriodStart: "2027-01-01",
            propertyPeriodEnd: "2027-12-31",
          }
        : {}),
    })),
  };
  if (v2) input.schemaVersion = 2;
  input.totalAmountXof = input.rooms.reduce(
    (sum: number, r: Json) =>
      sum + r.depositAmountXof + r.rentAmountXof + (r.propertyFeeAmountXof ?? 0),
    0,
  );
  return input;
}
function verify(result: Json, input: Json) {
  return verifyApartmentPaidResult(
    result,
    parseApartmentPaidRequest(input),
    actor,
    project,
    building,
    new Map(result.data.verification.units.map((u: Json) => [u.id, u.unit_no])),
  );
}
async function post(input: Json) {
  await login();
  const result = (
    await db.query("select public.cimac_apartment_paid_receipt_execute_rpc($1) result", [input])
  ).rows[0].result;
  expect(verify(result, input).success).toBe(true);
  return result;
}
async function hold(no: string) {
  const u = await room(no);
  await login();
  await db.query("select public.cimac_apartment_reservations_execute_rpc($1)", [
    {
      requestId: randomUUID(),
      originalInstruction: "Synthetic unpaid reservation of a released effective room",
      operations: [
        {
          type: "reserve",
          unitId: u.id,
          expectedUnitUpdatedAt: u.stamp,
          expectedReservationId: null,
          expectedReservationUpdatedAt: null,
          reserverName: "Synthetic next renter",
          reason: "Synthetic authorized hold; not an actual stay or collection",
        },
      ],
    },
  ]);
  return (
    await owner(
      "select h.*,to_jsonb(h)->>'updated_at' stamp from public.cimac_apartment_reservations h where unit_id=$1 and status='reserved'",
      [u.id],
    )
  ).rows[0];
}
async function assignment(reservationId: string) {
  return (
    await owner(
      "select a.*,to_jsonb(a)->>'updated_at' stamp from private.cimac_apartment_paid_assignments a where reservation_id=$1",
      [reservationId],
    )
  ).rows[0];
}
async function move(
  requestId: string,
  reservationId: string,
  from: string,
  to: string,
  stamp: string,
  reason = "Synthetic owner-approved paid reservation room transfer; no cash change",
  client = db,
) {
  return (
    await owner(
      "select private.cimac_apartment_paid_move($1,$2,$3,$4,$5,$6) result",
      [requestId, reservationId, from, to, stamp, reason],
      client,
    )
  ).rows[0].result;
}
async function oldProof() {
  await login();
  const result = (
    await db.query("select public.cimac_apartment_paid_receipt_status_rpc($1) result", [
      originalInput.requestId,
    ])
  ).rows[0].result;
  expect(verify(result, originalInput).success).toBe(true);
  expect(result.data).toEqual(originalResult.data);
  return result;
}
async function snapshot(includeAssignments = true) {
  return (
    await owner(`select jsonb_build_object(
      'assignments',${includeAssignments ? "(select coalesce(jsonb_agg(to_jsonb(x) order by reservation_id),'[]') from private.cimac_apartment_paid_assignments x)" : "'[]'::jsonb"},
      'units',(select jsonb_agg(to_jsonb(x) order by id) from public.units x),
      'profiles',(select jsonb_agg(to_jsonb(x) order by unit_id) from public.cimac_apartment_profiles x),
      'holds',(select coalesce(jsonb_agg(to_jsonb(x) order by id),'[]') from public.cimac_apartment_reservations x),
      'receipts',(select coalesce(jsonb_agg(to_jsonb(x) order by id),'[]') from public.cimac_apartment_paid_receipts x),
      'paid',(select coalesce(jsonb_agg(to_jsonb(x) order by id),'[]') from public.cimac_apartment_paid_reservations x),
      'payments',(select coalesce(jsonb_agg(to_jsonb(x) order by id),'[]') from public.payments x),
      'ledger',(select coalesce(jsonb_agg(to_jsonb(x) order by id),'[]') from public.ledger_entries x),
      'receivables',(select coalesce(jsonb_agg(to_jsonb(x) order by id),'[]') from public.receivables x),
      'leases',(select coalesce(jsonb_agg(to_jsonb(x) order by id),'[]') from public.lease_contracts x),
      'audit',(select coalesce(jsonb_agg(to_jsonb(x) order by id),'[]') from public.audit_logs x)) value`)
  ).rows[0].value;
}
beforeAll(async () => {
  cluster = await createNativePaymentPostgres();
  db = await cluster.connect();
  await installApplicationRebuild(db, { beforeMigration: migration });
  actor = randomUUID();
  await owner("insert into auth.users(id,email) values($1,$2)", [actor, actor + "@test.invalid"]);
  await owner(
    "insert into user_profiles(id,role,display_name) values($1,'admin','Synthetic operator')",
    [actor],
  );
  project = (
    await owner(
      "insert into projects(code,display_name,allows_long_lease) values('CIMAC','Synthetic',true) returning id",
    )
  ).rows[0].id;
  building = (
    await owner(
      "insert into buildings(project_id,code,display_name) values($1,'CIMAC-B17','Synthetic') returning id",
      [project],
    )
  ).rows[0].id;
  await login();
  await db.query("select public.cimac_apartments_initialize_rpc($1)", [randomUUID()]);
  await owner("update public.units set construction_status='operational' where building_id=$1", [
    building,
  ]);
  source203 = (await room("203")).id;
  target206 = (await room("206")).id;
  // Exercise the production-shaped upgrade: receipts exist before assignment
  // schema is applied, then new receipts exercise the INSERT allocator below.
  originalInput = await paidInput(["201", "202", "203"]);
  originalResult = await post(originalInput);
  originalReservation = originalResult.data.verification.reservations.find(
    (r: Json) => r.unit_id === source203,
  );
  const beforeBackfill = await snapshot(false);
  await owner(applicationMigrationSql(migration));
  const afterBackfill = await snapshot();
  for (const key of Object.keys(beforeBackfill).filter((key) => key !== "assignments"))
    expect(afterBackfill[key]).toEqual(beforeBackfill[key]);
  expect(afterBackfill.assignments).toHaveLength(3);
  for (const row of afterBackfill.paid) {
    const mapped = afterBackfill.assignments.find((a: Json) => a.reservation_id === row.id);
    expect(mapped.unit_id).toBe(row.unit_id);
    expect(Date.parse(mapped.updated_at)).toBe(Date.parse(row.recorded_at));
  }
}, 60000);
afterAll(async () => {
  await cluster?.close();
});

it("moves only the effective assignment, preserving the original receipt, amounts, references and normal old proof", async () => {
  const before = await snapshot();
  sourceStamp = (await assignment(originalReservation.id)).stamp;
  moveRequest = randomUUID();
  originalMove = await move(moveRequest, originalReservation.id, source203, target206, sourceStamp);
  const after = await snapshot();
  expect(originalMove).toMatchObject({
    requestId: moveRequest,
    reservationId: originalReservation.id,
    fromUnitId: source203,
    toUnitId: target206,
    idempotent: false,
  });
  expect((await assignment(originalReservation.id)).unit_id).toBe(target206);
  for (const key of [
    "units",
    "profiles",
    "holds",
    "receipts",
    "paid",
    "payments",
    "ledger",
    "receivables",
    "leases",
  ])
    expect(after[key]).toEqual(before[key]);
  const audit = after.audit.filter(
    (a: Json) => a.entity_type === "cimac_apartment_paid_assignment" && a.entity_id === moveRequest,
  );
  expect(audit).toHaveLength(1);
  expect(audit[0].action).toBe("transfer");
  expect(audit[0].actor_id).toBeNull();
  expect(audit[0].actor_role).toBe(
    (await owner("select current_user as db_actor")).rows[0].db_actor,
  );
  expect(audit[0].before_data.unit_id).toBe(source203);
  expect(audit[0].after_data.unit_id).toBe(target206);
  expect(audit[0].metadata.recordsMoney).toBe(false);
  expect(audit[0].metadata.source).toBe("database_maintenance");
  expect(await oldProof()).toEqual({ ...originalResult, idempotent: true });
});

it("permits a new unpaid hold and a separately paid new customer on released 203 without polluting the old receipt proof", async () => {
  const newHold = await hold("203");
  await oldProof();
  await login();
  const replay = (
    await db.query("select public.cimac_apartment_paid_receipt_execute_rpc($1) result", [
      originalInput,
    ])
  ).rows[0].result;
  expect(replay.idempotent).toBe(true);
  expect(replay.data).toEqual(originalResult.data);
  const next = await paidInput(["203"], true);
  next.rooms[0].expectedHoldId = newHold.id;
  next.rooms[0].expectedHoldUpdatedAt = newHold.stamp;
  const before = await snapshot(),
    result = await post(next),
    after = await snapshot();
  expect(result.data.receiptId).not.toBe(originalResult.data.receiptId);
  expect(result.data.paymentIds).toHaveLength(3);
  expect(after.payments).toHaveLength(before.payments.length + 3);
  expect(after.ledger).toHaveLength(before.ledger.length + 3);
  expect(after.paid.filter((r: Json) => r.unit_id === source203)).toHaveLength(2);
  expect((await assignment(originalReservation.id)).unit_id).toBe(target206);
  expect((await assignment(result.data.reservationIds[0])).unit_id).toBe(source203);
  await oldProof();
});

it("keeps historical receipt proof valid when the database read timezone changes", async () => {
  await owner("set timezone='Asia/Shanghai'");
  try {
    await login();
    const result = (
      await db.query("select public.cimac_apartment_paid_receipt_status_rpc($1) result", [
        originalInput.requestId,
      ])
    ).rows[0].result;
    expect(verify(result, originalInput).success).toBe(true);
    const actual = result.data.verification,
      original = originalResult.data.verification;
    for (const key of ["receipt", "reservations", "units", "profiles", "unpaidReservations"])
      expect(actual[key]).toEqual(original[key]);
    for (const key of ["payments", "ledger"]) {
      for (const row of actual[key]) {
        const old = original[key].find((x: Json) => x.id === row.id);
        const withoutTime = (x: Json) =>
          Object.fromEntries(Object.entries(x).filter(([field]) => field !== "created_at"));
        expect(withoutTime(row)).toEqual(withoutTime(old));
        expect(Date.parse(row.created_at)).toBe(Date.parse(old.created_at));
      }
    }
  } finally {
    await owner("set timezone='UTC'");
  }
});

it("rejects an occupied effective 206, stale assignment CAS and altered request replay atomically", async () => {
  const otherInput = await paidInput(["209"]),
    otherReceipt = await post(otherInput);
  const otherReservation = otherReceipt.data.reservationIds[0],
    otherAssignment = await assignment(otherReservation);
  const before = await snapshot();
  await expect(hold("206")).rejects.toThrow(/PaidAlreadyReserved/);
  await expect(post(await paidInput(["206"]))).rejects.toThrow(/BusinessConflict/);
  await expect(
    move(randomUUID(), otherReservation, otherAssignment.unit_id, target206, otherAssignment.stamp),
  ).rejects.toThrow();
  await expect(
    move(randomUUID(), originalReservation.id, source203, target206, sourceStamp),
  ).rejects.toThrow();
  await expect(
    move(moveRequest, originalReservation.id, source203, target206, sourceStamp, "Altered reason"),
  ).rejects.toThrow();
  expect(await snapshot()).toEqual(before);
  const replay = await move(moveRequest, originalReservation.id, source203, target206, sourceStamp);
  expect(replay.idempotent).toBe(true);
  expect(await snapshot()).toEqual(before);
});

it("retains application denial and original paid-money/audit immutability", async () => {
  const before = await snapshot(),
    current = await assignment(originalReservation.id);
  await login();
  await expect(
    db.query("select private.cimac_apartment_paid_move($1,$2,$3,$4,$5,$6)", [
      randomUUID(),
      originalReservation.id,
      target206,
      source203,
      current.stamp,
      "Synthetic direct application call",
    ]),
  ).rejects.toThrow(/permission denied|Denied/);
  await expect(
    db.query(
      "update private.cimac_apartment_paid_assignments set unit_id=$1 where reservation_id=$2",
      [source203, originalReservation.id],
    ),
  ).rejects.toThrow(/permission denied|Denied/);
  await expect(
    db.query("update public.payments set unit_id=$1 where id=$2", [
      target206,
      originalReservation.deposit_payment_id,
    ]),
  ).rejects.toThrow(/Immutable|Denied/);
  await expect(
    db.query(
      "insert into public.audit_logs(actor_id,actor_role,action,entity_type,entity_id,before_data,after_data,metadata) values($1,'admin','transfer','cimac_apartment_paid_assignment',$2,'{}','{}','{}')",
      [actor, randomUUID()],
    ),
  ).rejects.toThrow(/Immutable|Denied|Protected/);
  await expect(
    owner("update public.cimac_apartment_paid_reservations set unit_id=$1 where id=$2", [
      target206,
      originalReservation.id,
    ]),
  ).rejects.toThrow(/Immutable|Denied/);
  await expect(
    owner(
      "delete from public.audit_logs where entity_type='cimac_apartment_paid_assignment' and entity_id=$1",
      [moveRequest],
    ),
  ).rejects.toThrow(/Immutable|Denied|Protected/);
  expect(await snapshot()).toEqual(before);
  await oldProof();
});

it("rolls an assignment back when its immutable audit cannot be written", async () => {
  const available = (
    await owner(
      "select u.id from units u join cimac_apartment_profiles p on p.unit_id=u.id where u.building_id=$1 and p.monthly_rent_xof=350000 and not exists(select 1 from private.cimac_apartment_paid_assignments a where a.unit_id=u.id) and not exists(select 1 from cimac_apartment_reservations h where h.unit_id=u.id and h.status='reserved') order by u.unit_no limit 1",
      [building],
    )
  ).rows[0].id;
  const current = await assignment(originalReservation.id),
    before = await snapshot();
  await owner(
    "create function private.synthetic_assignment_failure() returns trigger language plpgsql as $$ begin if new.entity_type='cimac_apartment_paid_assignment' then raise exception 'SyntheticAssignmentAuditFailure'; end if; return new; end $$; create trigger synthetic_assignment_failure before insert on audit_logs for each row execute function private.synthetic_assignment_failure()",
  );
  try {
    await expect(
      move(randomUUID(), originalReservation.id, target206, available, current.stamp),
    ).rejects.toThrow(/SyntheticAssignmentAuditFailure/);
  } finally {
    await owner(
      "drop trigger synthetic_assignment_failure on audit_logs; drop function private.synthetic_assignment_failure()",
    );
  }
  expect(await snapshot()).toEqual(before);
});
