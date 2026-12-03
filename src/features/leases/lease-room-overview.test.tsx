// @vitest-environment jsdom

import { act } from "react";
import { APARTMENT_RENT_PERIOD_REVIEW } from "./lease-display-model";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { LeaseContractRow, ReceivableRow } from "@/types/database";
import type { WorkspaceUnit } from "@/features/contracts/workspace-model";
import { workspaceFixture } from "../../../tests/fixtures/contract-workspace";
import {
  buildLeaseRoomOverview,
  buildLeaseRecordOverview,
  type LeaseRecordOverviewRow,
  type LeaseRoomOverviewRow,
} from "./lease-room-overview-model";
import {
  LeaseRoomOverview,
  leaseRoomFloorLabel,
  type LeaseBuildingFilter,
  type LeaseRoomFilter,
} from "./lease-room-overview";

let host: HTMLDivElement;
let root: Root;
const fixture = workspaceFixture();
const record = fixture.contracts[0] as LeaseContractRow;
const sourceUnit = fixture.units[0];
const rows = (): LeaseRoomOverviewRow[] =>
  buildLeaseRoomOverview({
    units: [
      { ...sourceUnit, floor_label: "一层", occupancy_verified: true },
      {
        ...sourceUnit,
        id: "empty",
        unit_no: "201",
        floor_label: "二层",
        status: "available",
        occupancy_verified: true,
      },
    ],
    contracts: [
      {
        ...record,
        contract_no: "",
        attachment_url: null,
        expected_end_date: "2026-01-31",
        paid_through_date: "2026-12-01",
      },
    ],
    customers: fixture.customers,
    buildings: fixture.buildings,
    today: "2026-11-07",
    receivables: [
      {
        id: "paid-bill",
        source_type: "lease_contract",
        source_id: record.id,
        unit_id: sourceUnit.id,
        building_id: sourceUnit.building_id,
        customer_id: record.customer_id,
        category: "lease_rent",
        currency: "XOF",
        amount_xof: 100,
        paid_amount_xof: 100,
        amount_native: null,
        paid_amount_native: null,
        due_date: "2026-10-01",
        status: "paid",
        management_status: "managed",
      } as ReceivableRow,
    ],
  });

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
async function render(
  value: LeaseRoomOverviewRow[],
  onSelect = vi.fn(),
  state: {
    loading?: boolean;
    error?: boolean;
    onRetry?: () => void;
    records?: LeaseRecordOverviewRow[];
    onSelectRecord?: (record: LeaseRecordOverviewRow) => void;
    embedded?: { search: string; filter: LeaseRoomFilter };
    locale?: "zh" | "fr";
  } = {},
) {
  await act(async () =>
    root.render(
      <LeaseRoomOverview
        rows={value}
        records={
          state.records ??
          value.flatMap((row) =>
            row.records.map((contract): LeaseRecordOverviewRow => ({
              id: `${contract.id}/${row.unit.id}`,
              contract,
              unit: row.unit,
              building: row.building,
              customer: row.customer,
              historical: ["terminated", "expired"].includes(contract.status),
              occupancy: row.occupancy,
              conflict: row.conflict,
              reviewReasons: row.reviewReasons,
              paidThrough: row.paidThrough,
              attention: row.attention,
              balances: [],
            })),
          )
        }
        locale={state.locale ?? "zh"}
        embedded={state.embedded}
        loading={state.loading ?? false}
        error={state.error ?? false}
        onSelectUnit={onSelect}
        onSelectRecord={state.onSelectRecord ?? vi.fn()}
        onRetry={state.onRetry ?? vi.fn()}
      />,
    ),
  );
  return onSelect;
}
function button(text: string) {
  const match = [...host.querySelectorAll("button")].find((element) =>
    element.textContent?.startsWith(text),
  );
  expect(match).toBeDefined();
  return match!;
}

it("browses apartment buildings and filters rooms that need follow-up", async () => {
  const [review] = rows();
  const building = fixture.buildings[0];
  const second = { ...building, id: "second-building", display_name: "示例二号楼" };
  const quiet = {
    ...review,
    unit: { ...review.unit, id: "quiet-room", unit_no: "102" },
    attention: null,
    reviewReasons: [],
  };
  const secondRoom = {
    ...quiet,
    building: second,
    unit: { ...quiet.unit, id: "second-room", building_id: second.id },
  };
  const selectBuilding = vi.fn();
  const filterChange = vi.fn();
  const selectRoom = vi.fn();
  const navigationFocus = { current: false };
  async function renderBrowse(selectedId: string | null, filter: LeaseBuildingFilter) {
    await act(async () =>
      root.render(
        <LeaseRoomOverview
          rows={selectedId ? [review, quiet] : [review, quiet, secondRoom]}
          records={[]}
          locale="zh"
          loading={false}
          error={false}
          buildingBrowse={{
            locations: [building, second],
            selectedId,
            onSelect: selectBuilding,
            filter,
            onFilterChange: filterChange,
            focusOnNavigation: navigationFocus,
          }}
          onSelectUnit={selectRoom}
          onSelectRecord={vi.fn()}
          onRetry={vi.fn()}
        />,
      ),
    );
  }

  await renderBrowse(null, "all");
  const index = host.querySelector('[aria-label="长租楼栋"]')!;
  expect(index.querySelectorAll("button")).toHaveLength(2);
  expect(index.textContent).toContain("待跟进 1 间");
  await act(async () => button("需跟进").click());
  expect(filterChange).toHaveBeenLastCalledWith("followup");
  await renderBrowse(null, "followup");
  expect(index.querySelectorAll("button")).toHaveLength(1);
  await act(async () => index.querySelector("button")!.click());
  expect(selectBuilding).toHaveBeenLastCalledWith(building.id);

  navigationFocus.current = true;
  await renderBrowse(building.id, "followup");
  const switches = host.querySelector('[aria-label="楼栋切换"]')!;
  expect(switches.querySelector('[aria-current="true"]')?.textContent).toBe(building.display_name);
  expect(document.activeElement?.tagName).toBe("H2");
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(1);
  const details = host.querySelector<HTMLSelectElement>('[aria-label="房源跟进筛选"]')!;
  expect([...details.options].map(({ value }) => value)).toEqual([
    "followup",
    "overdue",
    "upcoming",
    "review",
  ]);
  await act(async () => host.querySelector<HTMLButtonElement>("[data-room-id]")!.click());
  expect(selectRoom).toHaveBeenLastCalledWith(review);
  await act(async () => button("示例二号楼").click());
  expect(selectBuilding).toHaveBeenLastCalledWith(second.id);
  expect(button("查看历史")).toBeDefined();
});

it("shows source-based rental facts without requiring paperwork and leaves rooms without a current rental out", async () => {
  const value = rows();
  const select = await render(value);
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(1);
  const occupied = host.querySelector<HTMLButtonElement>(`[data-room-id='${sourceUnit.id}']`)!;
  expect(occupied.textContent).toContain("Synthetic guest");
  expect(occupied.textContent).toContain("0.01 万西法");
  expect(occupied.textContent).toContain("2026-12-01");
  expect(occupied.textContent).toContain("租期待核");
  expect(occupied.textContent).not.toContain("资料待补");
  expect(host.querySelector("[data-room-id='empty']")).toBeNull();
  await act(async () => occupied.click());
  expect(select).toHaveBeenCalledWith(value.find((row) => row.unit.id === sourceUnit.id));
  expect(host.querySelector('[aria-label="Synthetic 11 一层"]')).not.toBeNull();
  expect(host.querySelector('[aria-label="Synthetic 11 二层"]')).toBeNull();
});

it("keeps conflicting rental records in one asset card instead of picking a tenant or duplicating a room", async () => {
  const value = buildLeaseRoomOverview({
    units: [sourceUnit],
    contracts: [record, { ...record, id: "second-record" }],
    customers: fixture.customers,
    buildings: fixture.buildings,
    today: "2026-11-07",
    receivables: [],
  });
  const select = await render(value);
  const card = host.querySelector<HTMLButtonElement>("[data-room-id]")!;
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(1);
  expect(card.textContent).toContain("多条租赁记录待核");
  expect(card.textContent).not.toContain("Synthetic guest");
  expect(card.textContent).not.toContain("已逾期");
  await act(async () => card.click());
  expect(select.mock.calls[0][0].conflict).toBe(true);
});

it("uses one rental scope for cards, counts, search and follow-up while retaining drafts, future rentals and inconsistent ended records", async () => {
  const unit = (id: string, unit_no: string, status = "leased"): WorkspaceUnit =>
    ({
      ...sourceUnit,
      id,
      unit_no,
      status,
    }) as WorkspaceUnit;
  const rental = (id: string, unit_id: string, extra: Partial<LeaseContractRow> = {}) => ({
    ...record,
    id,
    unit_id,
    paid_through_date: null,
    ...extra,
  });
  const source = {
    units: [
      sourceUnit,
      unit("draft", "102"),
      unit("future", "103"),
      unit("history", "104"),
      unit("reserved", "105", "reserved"),
      unit("unknown", "106"),
      unit("ended", "107"),
      rows()[1].unit,
    ],
    contracts: [
      record,
      rental("draft-record", "draft", { status: "draft", start_date: "2026-12-01" }),
      rental("future-record", "future", { start_date: "2026-12-01" }),
      rental("history-record", "history", { status: "terminated", actual_end_date: "2026-10-01" }),
      rental("ended-record", "ended", { actual_end_date: "2026-10-31" }),
    ],
    customers: fixture.customers,
    buildings: fixture.buildings,
    today: "2026-11-07",
    receivables: [],
  };
  const value = buildLeaseRoomOverview(source);
  const select = await render(value, vi.fn(), { records: buildLeaseRecordOverview(source) });
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(4);
  expect(button("全部租赁").textContent).toBe("全部租赁4");
  expect(button("待核事项").textContent).toBe("待核事项4");
  expect(
    [...host.querySelectorAll("button")].some((element) =>
      element.textContent?.includes("可用房源"),
    ),
  ).toBe(false);
  expect(host.querySelector("[data-room-id='draft']")?.textContent).toContain("待起租");
  expect(host.querySelector("[data-room-id='future']")?.textContent).toContain("待起租");
  for (const id of ["history", "reserved", "unknown", "empty"])
    expect(host.querySelector(`[data-room-id='${id}']`)).toBeNull();
  const ended = host.querySelector<HTMLButtonElement>("[data-room-id='ended']")!;
  expect(ended.textContent).toContain("租赁待核");
  expect(ended.textContent).not.toMatch(/在租|已逾期/);
  await act(async () => ended.click());
  expect(select).toHaveBeenCalledWith(value.find((row) => row.unit.id === "ended"));
  expect(select.mock.calls[0][0].records[0].id).toBe("ended-record");
  await act(async () => button("收款跟进").click());
  const followup = host.querySelector('[aria-label="集中收款跟进"]')!;
  expect(followup.querySelectorAll("button")).toHaveLength(3);
  const endedFollowup = [...followup.querySelectorAll("button")].find((element) =>
    element.textContent?.includes("107"),
  );
  expect(endedFollowup).toBeUndefined();
  await act(async () => button("查看历史").click());
  const history = host.querySelector('[aria-label="租赁记录查询"]')!;
  expect(history.querySelector("[data-history-record-id='ended-record']")?.textContent).toContain(
    "租赁待核",
  );

  const input = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const search = async (text: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  };
  await search("105");
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(0);
  expect(followup.querySelectorAll("button")).toHaveLength(0);
  await search("103");
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(1);
  expect(followup.querySelectorAll("button")).toHaveLength(1);
  expect(host.querySelector("[data-room-id='future']")).not.toBeNull();
});

it("filters payment attention and opens a same-scope follow-up list without turning unknown coverage into debt", async () => {
  const first = rows()[0];
  const value: LeaseRoomOverviewRow[] = [
    {
      ...first,
      attention: {
        kind: "overdue",
        dueDate: "2026-11-01",
        days: -6,
        amount: 100,
        amountIsEstimated: false,
        currency: "XOF",
      },
    },
    {
      ...first,
      unit: { ...first.unit, id: "today", unit_no: "102" },
      attention: {
        kind: "upcoming",
        dueDate: "2026-11-07",
        days: 0,
        amount: 200,
        amountIsEstimated: false,
        currency: "XOF",
      },
    },
    {
      ...first,
      unit: { ...first.unit, id: "review", unit_no: "103" },
      attention: {
        kind: "coverage",
        dueDate: "2026-10-31",
        days: null,
        amount: null,
        amountIsEstimated: false,
      },
    },
    rows()[1],
    {
      ...first,
      unit: { ...first.unit, id: "multi", unit_no: "104" },
      attention: {
        kind: "overdue",
        dueDate: "2026-11-05",
        days: -2,
        amount: null,
        amountIsEstimated: false,
      },
    },
  ];
  await render(value);
  await act(async () => button("15天内应缴").click());
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(1);
  expect(host.querySelector("[data-room-id='today']")?.textContent).toContain("今日应缴");
  await act(async () => button("收款跟进").click());
  const followup = host.querySelector('[aria-label="集中收款跟进"]')!;
  expect(followup.querySelectorAll("button")).toHaveLength(4);
  expect(followup.textContent).toContain("多币种 · 查看明细");
  expect(followup.textContent).toContain("金额待核");
  const coverage = [...followup.querySelectorAll("button")].find((element) =>
    element.textContent?.includes("103"),
  );
  expect(coverage?.textContent).not.toContain("XOF");
  await act(async () => button("待核事项").click());
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(1);
  expect(host.querySelector("[data-room-id='review']")?.textContent).toContain("缴费待核");
});

it("shows paid-through expiry consistently on expanded, compact and follow-up views without a payable amount", async () => {
  const [first] = rows();
  const value: LeaseRoomOverviewRow = {
    ...first,
    paidThrough: "2026-11-30",
    reviewReasons: [],
    attention: {
      kind: "upcoming",
      basis: "paid_through",
      dueDate: "2026-11-30",
      days: 12,
      amount: null,
      amountIsEstimated: false,
    },
  };
  await render([value]);
  const card = host.querySelector(`[data-room-id="${value.unit.id}"]`)!;
  expect(card.textContent).toContain("12天后缴租到期");
  expect(card.textContent).not.toContain("12 天内应缴");
  expect(card.className).toContain("upcomingRoom");
  await act(async () => button("收款跟进").click());
  const followup = host.querySelector('[aria-label="集中收款跟进"]')!;
  expect(followup.textContent).toContain("12天后缴租到期");
  expect(followup.textContent).toContain("下期账单待核");
  expect(followup.textContent).not.toMatch(/多币种|0\s*(?:XOF|万西法)/);
  await render([value], vi.fn(), { embedded: { search: "", filter: "upcoming" } });
  const compact = host.querySelector(`[data-room-id="${value.unit.id}"]`)!;
  expect(compact.getAttribute("data-follow-up")).toBe("upcoming");
  expect(compact.textContent).toContain("12天后缴租到期");
  await render([{ ...value, attention: { ...value.attention!, days: 0 } }], vi.fn(), {
    embedded: { search: "", filter: "upcoming" },
  });
  expect(host.querySelector("[data-room-id]")?.textContent).toContain("今日缴租到期");
  expect(host.querySelector("[data-room-id]")?.textContent).not.toContain("今日应缴");
  await render([value], vi.fn(), { locale: "fr" });
  expect(host.querySelector("[data-room-id]")?.textContent).toContain(
    "Fin de couverture dans 12 j",
  );
});

it("shows the same rent countdown for billed and unbilled apartments without hiding the actual bill date or amount", async () => {
  const [first] = rows();
  const unbilled: LeaseRoomOverviewRow = {
    ...first,
    unit: { ...first.unit, id: "unbilled-702", unit_no: "702" },
    paidThrough: "2026-11-30",
    reviewReasons: [],
    attention: {
      kind: "upcoming",
      basis: "paid_through",
      dueDate: "2026-11-30",
      days: 12,
      amount: null,
      amountIsEstimated: false,
    },
  };
  const billed: LeaseRoomOverviewRow = {
    ...unbilled,
    unit: { ...first.unit, id: "billed-705", unit_no: "705" },
    attention: {
      kind: "upcoming",
      dueDate: "2026-12-01",
      days: 13,
      amount: 650000,
      amountIsEstimated: false,
      currency: "XOF",
      rentReminder: { paidThrough: "2026-11-30", days: 12 },
    },
  };
  await render([unbilled, billed]);
  for (const id of ["unbilled-702", "billed-705"])
    expect(host.querySelector(`[data-room-id="${id}"]`)?.textContent).toContain("12天后缴租到期");
  expect(host.textContent).not.toContain("13 天内应缴");
  await act(async () => button("收款跟进").click());
  const followup = host.querySelector('[aria-label="集中收款跟进"]')!;
  const bill = [...followup.querySelectorAll("button")].find((row) =>
    row.textContent?.includes("705"),
  )!;
  const reminder = [...followup.querySelectorAll("button")].find((row) =>
    row.textContent?.includes("702"),
  )!;
  expect(bill.textContent).toContain("12天后缴租到期");
  expect(bill.textContent).toContain("2026-12-01");
  expect(bill.textContent).toMatch(/65(?:\.00)?\s*万/);
  expect(bill.textContent).not.toContain("下期账单待核");
  expect(reminder.textContent).toContain("下期账单待核");
  await render([unbilled, billed], vi.fn(), {
    embedded: { search: "", filter: "upcoming" },
  });
  expect(host.querySelectorAll('[data-room-id][data-follow-up="upcoming"]')).toHaveLength(2);
  for (const card of host.querySelectorAll("[data-room-id]")) {
    expect(card.textContent).toContain("12天后缴租到期");
    expect(card.textContent).not.toContain("13 天内应缴");
  }
});

it("hides stale cards on loading or a failed read and exposes an explicit retry", async () => {
  const retry = vi.fn();
  await render(rows(), vi.fn(), { loading: true });
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(0);
  expect(host.textContent).toContain("正在读取长租房源");
  await render(rows(), vi.fn(), { error: true, onRetry: retry });
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(0);
  await act(async () => button("重试").click());
  expect(retry).toHaveBeenCalledTimes(1);
});

it("keeps historical balances under their own rental and opens searched history by record identity", async () => {
  const room = rows()[0];
  const current: LeaseRecordOverviewRow = {
    id: "current-record",
    contract: { ...room.contract!, id: "current-record" },
    unit: room.unit,
    customer: { ...fixture.customers[0], name: "Current tenant" },
    building: room.building,
    historical: false,
    occupancy: "leased",
    attention: null,
    paidThrough: room.paidThrough,
    conflict: false,
    reviewReasons: [],
    balances: [],
  };
  const old: LeaseRecordOverviewRow = {
    ...current,
    id: "old-record",
    contract: {
      ...current.contract,
      id: "old-record",
      status: "terminated",
      start_date: "2025-02-01",
      actual_end_date: "2025-12-31",
    },
    customer: { ...fixture.customers[0], id: "old-customer", name: "Old tenant" },
    historical: true,
    attention: {
      kind: "overdue",
      dueDate: "2025-12-01",
      days: -341,
      amount: 40,
      currency: "USD",
      amountIsEstimated: false,
    },
  };
  const expired: LeaseRecordOverviewRow = {
    ...old,
    id: "expired-record",
    contract: {
      ...old.contract,
      id: "expired-record",
      status: "expired",
      start_date: "2024-02-01",
      actual_end_date: null,
      expected_end_confirmed: false,
    },
    customer: { ...old.customer!, name: "Expired tenant" },
    attention: {
      kind: "unsettled",
      dueDate: "2026-12-01",
      days: null,
      amount: 60,
      currency: "CNY",
      amountIsEstimated: false,
    },
  };
  const cleared: LeaseRecordOverviewRow = {
    ...old,
    id: "cleared-record",
    contract: {
      ...old.contract,
      id: "cleared-record",
      start_date: "2023-01-01",
      actual_end_date: null,
      expected_end_date: "2099-12-31",
      expected_end_confirmed: true,
    },
    attention: null,
  };
  const selected = vi.fn();
  await render([{ ...room, customer: current.customer }], vi.fn(), {
    records: [current, old, expired, cleared],
    onSelectRecord: selected,
  });
  expect(host.querySelectorAll("[data-room-id]")).toHaveLength(1);
  expect(host.querySelector("[data-room-id]")?.textContent).toContain("Current tenant");
  expect(host.querySelector('[aria-label="租赁记录查询"]')).toBeNull();
  await act(async () => button("收款跟进").click());
  const followup = host.querySelector('[aria-label="集中收款跟进"]')!;
  expect(followup.querySelectorAll("[data-followup-record-id]")).toHaveLength(2);
  expect(followup.textContent).toContain("USD");
  expect(followup.textContent).toContain("CNY");
  expect(
    followup.querySelector("[data-followup-record-id='expired-record']")?.textContent,
  ).toContain("历史待结清");
  expect(
    followup.querySelector("[data-followup-record-id='expired-record']")?.textContent,
  ).not.toContain("天内应缴");
  await act(async () =>
    followup.querySelector<HTMLButtonElement>("[data-followup-record-id='old-record']")!.click(),
  );
  expect(selected).toHaveBeenLastCalledWith(old);
  await act(async () => button("查看历史").click());
  const history = host.querySelector('[aria-label="租赁记录查询"]')!;
  expect(history.querySelectorAll("[data-history-record-id]")).toHaveLength(3);
  expect(history.querySelector("[data-history-record-id='expired-record']")?.textContent).toContain(
    "已过期",
  );
  expect(
    history.querySelector("[data-history-record-id='expired-record']")?.textContent,
  ).not.toContain("已退租");
  expect(history.querySelector("[data-history-record-id='expired-record']")?.textContent).toContain(
    "到期待补",
  );
  expect(history.querySelector("[data-history-record-id='old-record']")?.textContent).toContain(
    "实际结束 2025-12-31",
  );
  expect(history.querySelector("[data-history-record-id='cleared-record']")?.textContent).toContain(
    "约定至 长期",
  );
  expect(history.textContent).not.toContain("2099");
  const search = history.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      search,
      "2025-02-01",
    );
    search.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(history.querySelectorAll("[data-history-record-id]")).toHaveLength(1);
  await act(async () =>
    history.querySelector<HTMLButtonElement>("[data-history-record-id='old-record']")!.click(),
  );
  expect(selected).toHaveBeenLastCalledWith(old);
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "");
    search.dispatchEvent(new Event("input", { bubbles: true }));
    const status = history.querySelector<HTMLSelectElement>("select")!;
    status.value = "current";
    status.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(history.querySelectorAll("[data-history-record-id]")).toHaveLength(1);
  await act(async () =>
    history.querySelector<HTMLButtonElement>("[data-history-record-id='current-record']")!.click(),
  );
  expect(selected).toHaveBeenLastCalledWith(current);
});

it("retains named floors and marks genuinely unknown floor labels explicitly", () => {
  expect(leaseRoomFloorLabel({ ...sourceUnit, floor_label: "一层" }, "zh")).toBe("一层");
  expect(leaseRoomFloorLabel({ ...sourceUnit, floor_label: "B1" }, "zh")).toBe("B1");
  expect(
    leaseRoomFloorLabel(
      { ...sourceUnit, floor_label: "", unit_no: "OFFICE" } as WorkspaceUnit,
      "zh",
    ),
  ).toBe("楼层待登记");
  expect(
    leaseRoomFloorLabel(
      { ...sourceUnit, floor_label: "", unit_no: "OFFICE" } as WorkspaceUnit,
      "fr",
    ),
  ).toBe("Étage à renseigner");
});

it("shows both date facts before the reminder window and keeps rent coverage distinct from fee arrears", async () => {
  const [source] = rows();
  const base: LeaseRoomOverviewRow = {
    ...source,
    paidThrough: "2026-11-30",
    nextRentDue: "2026-12-10",
    attention: null,
    reviewReasons: [],
  };
  const state = { embedded: { search: "", filter: "all" as const } };
  await render([base], vi.fn(), state);
  const card = () => host.querySelector("[data-room-id]")!;
  expect(card().textContent).toContain("已交至 2026-11-30");
  expect(card().textContent).toContain("下期租金应缴 2026-12-10");
  expect(card().getAttribute("aria-label")).toContain("下期租金应缴 2026-12-10");
  expect(card().getAttribute("data-follow-up")).toBeNull();

  await render(
    [
      {
        ...base,
        coverageReminder: {
          kind: "upcoming",
          basis: "paid_through",
          dueDate: "2026-11-30",
          days: 15,
          amount: null,
          amountIsEstimated: false,
        },
        attention: {
          kind: "overdue",
          billCategory: "property_fee",
          dueDate: "2026-11-14",
          days: -1,
          amount: 100,
          amountIsEstimated: false,
        },
      },
    ],
    vi.fn(),
    state,
  );
  expect(card().textContent).toContain("15天后缴租到期");
  expect(card().textContent).toContain("物业费逾期");
  expect(card().textContent).toContain("下期租金应缴 2026-12-10");
  expect(card().getAttribute("data-follow-up")).toBe("overdue");
});

it("shows a billing-period review alongside rent dates and places the room in the review filter", async () => {
  const [source] = rows();
  const value: LeaseRoomOverviewRow = {
    ...source,
    paidThrough: "2026-11-30",
    nextRentDue: "2026-12-08",
    coverageReminder: {
      kind: "upcoming",
      basis: "paid_through",
      dueDate: "2026-11-30",
      days: 12,
      amount: null,
      amountIsEstimated: false,
    },
    attention: null,
    reviewReasons: [APARTMENT_RENT_PERIOD_REVIEW],
  };
  await render([value], vi.fn(), { embedded: { search: "", filter: "review" } });
  const card = host.querySelector('[data-room-id][data-follow-up="review"]')!;
  expect(card.textContent).toContain("账期待核");
  expect(card.getAttribute("aria-label")).toContain("账期待核");
  expect(card.textContent).toContain("已交至 2026-11-30");
  expect(card.textContent).toContain("下期租金应缴 2026-12-08");
  expect(card.textContent).toContain("12天后缴租到期");

  await render([value]);
  await act(async () => button("收款跟进").click());
  expect(host.querySelector("[data-followup-record-id]")?.textContent).toContain("账期待核");
});
