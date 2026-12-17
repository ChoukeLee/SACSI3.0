import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  parseNativeCollection,
  parseNativeSelector,
} from "@/features/business-actions/operator-native-collection";
import { verifyNativeCollectionResult } from "@/features/business-actions/operator-native-collection-verification";
import { installApplicationRebuild } from "./helpers/application-rebuild";
import { createNativePaymentPostgres } from "./helpers/native-payment-postgres";
type Fields = Record<string, unknown>;
let cluster: Awaited<ReturnType<typeof createNativePaymentPostgres>>;
let db: pg.Client;
let actorId: string;
async function login(client = db) {
  await client.query("reset role");
  await client.query("select set_config('request.jwt.claims',$1,false)", [
    JSON.stringify({ sub: actorId, role: "authenticated", email: "native-direct@test.invalid" }),
  ]);
  await client.query("set role authenticated");
}

beforeAll(async () => {
  cluster = await createNativePaymentPostgres();
  db = await cluster.connect();
  await installApplicationRebuild(db);
}, 45000);

afterAll(async () => {
  await cluster?.close();
});
async function owner(sql: string, parameters: unknown[] = []) {
  await db.query("reset role");
  return db.query(sql, parameters);
}

async function seed(currency: "USD" | "CNY" = "USD") {
  const f = {
    actor: randomUUID(),
    project: randomUUID(),
    building: randomUUID(),
    unit: randomUUID(),
    customer: randomUUID(),
    contract: randomUUID(),
    first: randomUUID(),
    second: randomUUID(),
    property: randomUUID(),
    currency,
  };
  const dates = (
    await owner(`select current_date::text today,(current_date-60)::text start,
      (current_date-61)::text paid,(current_date+365)::text finish,(current_date-10)::text due`)
  ).rows[0] as { today: string; start: string; paid: string; finish: string; due: string };
  await owner("insert into auth.users(id,email) values($1,'native-direct@test.invalid')", [
    f.actor,
  ]);
  await owner(
    "insert into user_profiles(id,role,display_name) values($1,'admin','Synthetic native operator')",
    [f.actor],
  );
  await owner(
    "insert into projects(id,code,display_name,allows_long_lease) values($1::uuid,$1::text,'Synthetic native integration',true)",
    [f.project],
  );
  await owner(
    "insert into buildings(id,project_id,code,display_name) values($1::uuid,$2,$1::text,'Synthetic native integration')",
    [f.building, f.project],
  );
  await owner(
    "insert into units(id,building_id,code,unit_no,floor_label,status) values($1::uuid,$2,$1::text,'408','4','leased')",
    [f.unit, f.building],
  );
  await owner("insert into customers(id,name) values($1,'Synthetic native customer')", [
    f.customer,
  ]);
  await owner(
    "insert into lease_contracts(id,unit_id,customer_id,contract_no,start_date,expected_end_date,paid_through_date,payment_cycle,payment_day,monthly_rent_xof,rent_currency,monthly_rent_amount,status,commencement_state,expected_end_confirmed) values($1::uuid,$2,$3,$1::text,$4,$5,$6,'monthly',1,0,$7,10,'active','started',true)",
    [f.contract, f.unit, f.customer, dates.start, dates.finish, dates.paid, currency],
  );
  for (const [id, nativeAmount] of [
    [f.first, "10.00"],
    [f.second, "20.00"],
  ])
    await owner(
      "insert into receivables(id,building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,paid_amount_xof,currency,amount_native,paid_amount_native,status) values($1,$2,$3,$4,'lease_contract',$5,'lease_rent','Synthetic original-currency bill',$6,0,0,$7,$8,0,'pending')",
      [id, f.building, f.unit, f.customer, f.contract, dates.due, currency, nativeAmount],
    );
  await owner(
    "insert into receivables(id,building_id,unit_id,customer_id,source_type,source_id,category,title,due_date,amount_xof,currency,status) values($1,$2,$3,$4,'lease_contract',$5,'property_fee','Synthetic untouched XOF bill',$6,40000,'XOF','pending')",
    [f.property, f.building, f.unit, f.customer, f.contract, dates.due],
  );
  actorId = f.actor;
  return { ...f, ...dates };
}
type Fixture = Awaited<ReturnType<typeof seed>>;

function receipt(f: Fixture, extra: Fields = {}) {
  return {
    protocolVersion: "1.0",
    connectorVersion: "0.7.0",
    requestId: randomUUID(),
    originalInstruction: "Explicit synthetic original-currency rent receipt; never convert to XOF",
    inputSource: "natural_language",
    contractId: f.contract,
    currency: f.currency,
    amount: "4.25",
    paymentDate: f.today,
    paymentMethod: "bank_transfer",
    allocations: [
      { receivableId: f.first, amount: "1.10" },
      { receivableId: f.second, amount: "3.15" },
    ],
    ...extra,
  };
}

async function businessCounts(contractId: string) {
  return (
    await owner(
      `select (select count(*)::int from payments where source_id=$1) payments,
      (select count(*)::int from private.operator_native_collection_requests where contract_id=$1) requests,
      (select count(*)::int from audit_logs where entity_type='lease_collection' and entity_id=$1) audits`,
      [contractId],
    )
  ).rows[0] as { payments: number; requests: number; audits: number };
}

async function preview(request: Fields) {
  const input = parseNativeCollection(request);
  await login();
  const snapshot = (
    await db.query("select public.preview_operator_native_collection($1) v", [input])
  ).rows[0].v;
  return { input, snapshot };
}

async function execute({ input, snapshot }: Awaited<ReturnType<typeof preview>>) {
  await login();
  const result = (
    await db.query(
      "select public.execute_operator_native_collection($1,$2,clock_timestamp()+interval '5 minutes','synthetic-native-direct') v",
      [input, snapshot],
    )
  ).rows[0].v;
  if (result.status === "completed")
    expect(verifyNativeCollectionResult(result, input, actorId)).toBe(true);
  return result;
}

async function find(requestId: string, client = db) {
  await login(client);
  return (await client.query("select public.find_operator_native_collection($1) v", [requestId]))
    .rows[0].v;
}

it.each([
  {
    currency: "USD" as const,
    source: "natural_language",
    amount: "4.25",
    first: "1.10",
    second: "3.15",
  },
  {
    currency: "CNY" as const,
    source: "excel_screenshot",
    amount: "0.3",
    first: "0.1",
    second: "0.20",
  },
])(
  "executes $currency by direct SQL with original-currency and allocation evidence",
  async ({ currency, source, amount, first, second }) => {
    const f = await seed(currency);
    await login();
    const selector = parseNativeSelector({ buildingCode: f.building, unitNo: "408" });
    const found = (
      await db.query("select public.query_operator_native_collection($1) v", [selector])
    ).rows[0].v;
    expect(found.status).toBe("found");
    expect(found.contract).toMatchObject({ id: f.contract, rent_currency: currency });
    expect(found.receivables.map((row: { id: string }) => row.id).sort()).toEqual(
      [f.first, f.second].sort(),
    );
    expect(await businessCounts(f.contract)).toEqual({ payments: 0, requests: 0, audits: 0 });
    const request = receipt(f, {
      inputSource: source,
      amount,
      actualCollector: "Synthetic cashier",
      collectorBasis: "Explicit synthetic receipt names the cashier",
      allocations: [
        { receivableId: f.first, amount: first },
        { receivableId: f.second, amount: second },
      ],
    });
    const prepared = await preview(request);
    expect(await businessCounts(f.contract)).toEqual({ payments: 0, requests: 0, audits: 0 });
    const result = await execute(prepared);
    const canonicalAmount = currency === "CNY" ? "0.30" : "4.25";
    expect(result).toMatchObject({
      status: "completed",
      verified: true,
      requestId: request.requestId,
      currency,
      amount: canonicalAmount,
      contractId: f.contract,
      paidThroughBefore: f.paid,
      paidThroughAfter: f.paid,
    });
    expect(await businessCounts(f.contract)).toEqual({ payments: 1, requests: 1, audits: 1 });
    const payment = (
      await owner(
        "select amount::text,currency::text,native_settlement,exchange_rate_to_xof,recorded_by,request_id,actual_collector from payments where source_id=$1",
        [f.contract],
      )
    ).rows[0];
    expect(payment).toEqual({
      amount: canonicalAmount,
      currency,
      native_settlement: true,
      exchange_rate_to_xof: null,
      recorded_by: f.actor,
      request_id: request.requestId,
      actual_collector: "Synthetic cashier",
    });
    expect(
      (
        await owner(
          "select l.amount_xof::text,l.amount_native::text,l.currency::text from ledger_entries l join payments p on p.id=l.payment_id where p.source_id=$1",
          [f.contract],
        )
      ).rows,
    ).toEqual([{ amount_xof: "0.00", amount_native: canonicalAmount, currency }]);
    const expectedPieces = [
      { receivable_id: f.first, amount_native: currency === "CNY" ? "0.10" : "1.10", currency },
      { receivable_id: f.second, amount_native: currency === "CNY" ? "0.20" : "3.15", currency },
    ].sort((a, b) => a.receivable_id.localeCompare(b.receivable_id));
    expect(
      (
        await owner(
          "select receivable_id,amount_native::text,currency::text from lease_native_payment_allocations where request_id=$1 order by receivable_id",
          [request.requestId],
        )
      ).rows,
    ).toEqual(expectedPieces);
    expect(
      (
        await owner(
          "select amount_xof::text,paid_amount_xof::text,currency::text from receivables where id=$1",
          [f.property],
        )
      ).rows[0],
    ).toEqual({ amount_xof: "40000.00", paid_amount_xof: "0.00", currency: "XOF" });
    const audit = (
      await owner(
        "select actor_id,metadata from audit_logs where entity_type='lease_collection' and entity_id=$1",
        [f.contract],
      )
    ).rows[0];
    expect(audit.actor_id).toBe(f.actor);
    expect(audit.metadata).toMatchObject({
      channel: "external_codex",
      authorization: "explicit_instruction",
      original_instruction: request.originalInstruction,
      input_source: source,
      connector_version: "0.7.0",
      protocol_version: "1.0",
    });
  },
);

it("returns only historical completion for repeated UUIDs and rejects conflicting instructions", async () => {
  const f = await seed();
  const prepared = await preview(receipt(f));
  const result = await execute(prepared);
  expect(result.status).toBe("completed");
  expect(await execute(prepared)).toMatchObject({
    status: "completed_previously",
    verified: false,
    result: { paymentIds: result.paymentIds },
  });
  await expect(
    execute({
      ...prepared,
      input: { ...prepared.input, originalInstruction: "Conflicting synthetic receipt" },
    }),
  ).rejects.toThrow();
  expect(await businessCounts(f.contract)).toEqual({ payments: 1, requests: 1, audits: 1 });
});

it("keeps the validated request and persisted identity aligned after decimal, UUID and text normalization", async () => {
  const f = await seed();

  const id = randomUUID();
  const request = receipt(f, {
    requestId: id.toUpperCase(),
    contractId: f.contract.toUpperCase(),
    amount: "4.2",
    originalInstruction: "  Explicit synthetic normalized original-currency receipt  ",
    actualCollector: "  Synthetic cashier  ",
    collectorBasis: "  Explicit synthetic cashier evidence  ",
    notes: "  Synthetic preserved note  ",
    allocations: [
      { receivableId: f.first.toUpperCase(), amount: "1" },
      { receivableId: f.second.toUpperCase(), amount: "3.2" },
    ],
  });
  expect(await execute(await preview(request))).toMatchObject({
    status: "completed",
    verified: true,
    requestId: id,
    contractId: f.contract,
    amount: "4.20",
  });
  const saved = (
    await owner(
      "select request_data from private.operator_native_collection_requests where request_id=$1",
      [id],
    )
  ).rows[0].request_data;
  expect(saved).toMatchObject({
    requestId: id,
    contractId: f.contract,
    amount: "4.20",
    originalInstruction: "Explicit synthetic normalized original-currency receipt",
    actualCollector: "Synthetic cashier",
    collectorBasis: "Explicit synthetic cashier evidence",
    notes: "Synthetic preserved note",
    allocations: [
      { receivableId: f.first, amount: "1.00" },
      { receivableId: f.second, amount: "3.20" },
    ],
  });
  expect(await businessCounts(f.contract)).toEqual({ payments: 1, requests: 1, audits: 1 });
});

it("recovers a committed CNY receipt by original UUID on a fresh database session without resubmitting", async () => {
  const f = await seed("CNY");
  const prepared = await preview(receipt(f));
  await execute(prepared);
  const reopened = await cluster.connect();
  try {
    const recovered = await find(prepared.input.requestId, reopened);
    expect(recovered).toMatchObject({
      status: "completed_previously",
      verified: false,
      result: {
        requestId: prepared.input.requestId,
        currency: "CNY",
        amount: "4.25",
        contractId: f.contract,
      },
    });
  } finally {
    await reopened.end();
  }
  expect(await businessCounts(f.contract)).toEqual({ payments: 1, requests: 1, audits: 1 });
});

it("checks an undelivered request without posting it, then accepts an explicit same-UUID execution", async () => {
  const f = await seed();
  const prepared = await preview(receipt(f));
  expect(await find(prepared.input.requestId)).toMatchObject({ status: "not_found" });
  expect(await businessCounts(f.contract)).toEqual({ payments: 0, requests: 0, audits: 0 });
  expect(await execute(prepared)).toMatchObject({
    status: "completed",
    verified: true,
    requestId: prepared.input.requestId,
  });
  expect(await businessCounts(f.contract)).toEqual({ payments: 1, requests: 1, audits: 1 });
});

it("rejects a changed native snapshot before posting any payment", async () => {
  const f = await seed();
  const prepared = await preview(receipt(f));
  await owner("update receivables set notes='Synthetic changed fact after preview' where id=$1", [
    f.first,
  ]);
  await expect(execute(prepared)).rejects.toThrow();
  expect(await businessCounts(f.contract)).toEqual({ payments: 0, requests: 0, audits: 0 });
});

it("rechecks the current database role on execution after preview", async () => {
  const f = await seed();
  const prepared = await preview(receipt(f));
  await owner("update user_profiles set role='boss' where id=$1", [f.actor]);
  await expect(execute(prepared)).rejects.toThrow("nativeCollectionForbidden");
  expect(await businessCounts(f.contract)).toEqual({ payments: 0, requests: 0, audits: 0 });
});
