// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { buildLeaseRoomOverview } from "@/features/leases/lease-room-overview-model";
import type { LeaseContractRow } from "@/types/database";
import { workspaceContract, workspaceFixture } from "../../../tests/fixtures/contract-workspace";
import type { AssetOperationAsset, AssetOperationEntry } from "./asset-operations-model";
import { OperatingAssetDirectory } from "./operating-asset-directory";
import {
  buildOperatingAssetDirectory,
  type OperatingAssetDirectoryOptions,
} from "./operating-asset-directory-model";

const navigation = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const reviewOutstandingPeriod = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => navigation }));
vi.mock("./asset-operations-actions", () => ({
  confirmAssetOperationOutstandingPeriod: reviewOutstandingPeriod,
}));
vi.mock("./owner-settlement-actions", () => ({
  getOwnerSettlementContext: vi.fn(),
  recordOwnerSettlement: vi.fn(),
}));

const projectId = "test-sacsi";
const today = "2026-11-09";
const workbook =
  "sha256:e3ed7762344e6e731633bd753702308c51c6a4d24559ee520065ab947d9b16c6|file:公寓、仓库租金截止日期等.xlsx|sheet:老仓库等";
const octoberSource = `${workbook}|cell:I77|event:1`;
const juneSource = `${workbook}|range:H77`;

function asset(overrides: Partial<AssetOperationAsset> = {}): AssetOperationAsset {
  return {
    id: "test-land-id",
    projectId,
    unitId: null,
    sourceKey: "warehouse:guoji",
    code: "TEST-GUOJI",
    name: "国基仓库（原表国基租金）",
    group: "独立仓库",
    verification: "verified",
    sourceRefs: [`${workbook}|range:A77:G77`, "用户于2026-11-09确认独立仓库"],
    monthlyRentNative: null,
    rentCurrency: null,
    costCoverageThrough: null,
    updatedAt: "2026-11-09T00:00:00Z",
    ...overrides,
  };
}

type Entry = AssetOperationEntry & { bookedAmountXof?: number | null };

function entry(overrides: Partial<Entry> = {}): Entry {
  return {
    id: "test-entry-id",
    assetId: "test-land-id",
    kind: "income",
    category: "rent",
    amountNative: 25000000,
    currency: "XOF",
    cashDate: "2026-10-02",
    periodStart: "2026-07-01",
    periodEnd: "2026-09-30",
    verification: "verified",
    recognitionMethod: "unallocated",
    sourceRef: octoberSource,
    description: "原表为国基仓库租金。后续领取按原记录另核。",
    ...overrides,
  };
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.localStorage.clear();
  navigation.push.mockClear();
  navigation.refresh.mockClear();
  reviewOutstandingPeriod.mockReset();
  vi.unstubAllGlobals();
});

function directory(
  assets: AssetOperationAsset[],
  entries: Entry[],
  leaseEvidence?: OperatingAssetDirectoryOptions["leaseEvidence"],
) {
  return buildOperatingAssetDirectory(
    { projectId, assets, entries, canWrite: false },
    {
      sacsiProjectId: projectId,
      leaseEvidence,
      today,
    },
  );
}

function dialog() {
  const dialogs = document.querySelectorAll('[role="dialog"]');
  expect(dialogs).toHaveLength(1);
  return dialogs[0];
}

async function clickButton(scope: ParentNode, name: string) {
  const button = [...scope.querySelectorAll("button")].find((item) => item.textContent === name);
  expect(button, `button ${name}`).toBeDefined();
  await act(async () => button!.click());
}

function factValues(scope: ParentNode, name: string) {
  return [...scope.querySelectorAll("dt")]
    .filter((item) => item.textContent === name)
    .map((item) => item.nextElementSibling?.textContent);
}

it("uses the asset browse shell without a lease toolbar and retains self-use or unleased units", async () => {
  const buildings = [
    asset({
      id: "warehouse-1",
      sourceKey: "old_warehouse:1",
      name: "老仓库1号",
      group: "老仓库",
      verification: "verified",
    }),
    asset({
      id: "warehouse-2",
      sourceKey: "old_warehouse:2",
      name: "老仓库2号",
      group: "老仓库",
      verification: "verified",
    }),
    asset({
      id: "warehouse-3",
      sourceKey: "old_warehouse:3",
      name: "老仓库3号",
      group: "老仓库",
      verification: "verified",
    }),
  ];
  const data = directory(buildings, [], {
    "old_warehouse:2": { assetSourceRef: buildings[1].sourceRefs[0], selfUse: true },
  });
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today={today}
        category="all"
        leaseCategory="multi-unit"
        assetBrowse
      />,
    ),
  );
  expect(host.querySelector("h1")?.textContent).toBe("资产");
  expect(host.querySelector('[aria-label="长租浏览工具栏"]')).toBeNull();
  expect(host.querySelectorAll('input[type="search"]')).toHaveLength(1);
  expect(host.querySelector('[aria-label="分单元场地"]')).not.toBeNull();
  const cards = [...host.querySelectorAll('button[aria-haspopup="dialog"]')];
  expect(cards).toHaveLength(3);
  expect(cards.map((card) => card.textContent).join(" ")).toContain("自用");
  expect(cards.map((card) => card.textContent).join(" ")).toContain("老仓库3号");
  expect(cards.some((card) => card.textContent?.includes("已交至 未登记"))).toBe(true);
  expect(host.querySelector('[aria-label="资产类别"]')).toBeNull();
});

it("shows the next dormitory rent period without adding it to the due balance", async () => {
  const dormitory = asset({
    id: "dormitory",
    sourceKey: "incubator:dormitory",
    name: "孵化园配套宿舍（四组明细）",
    group: "配套宿舍",
    verification: "verified",
  });
  const data = directory([dormitory], []);
  data.assets[0].leaseGroups = [
    {
      key: "row-17",
      label: "宿舍 · 3间",
      sourceRef: "租赁组资料",
      receiptSourceRef: "历史来源",
      paidRoomCount: 3,
      monthlySchedule: {
        firstDueDate: "2026-12-01",
        rentPerRoom: { amountNative: 150000, currency: "XOF", sourceRef: "用户确认" },
      },
    },
  ];
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today="2026-11-10"
        category="all"
        leaseCategory="multi-unit"
        browseViewerId="viewer-a"
      />,
    ),
  );
  const card = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
  expect(card?.textContent).not.toContain("待补资料");
  await act(async () => card!.click());
  const detail = dialog();
  expect(factValues(detail, "月租")).toEqual(["45 万西法"]);
  expect(factValues(detail, "到期未收")).toEqual(["0 万西法"]);
  expect(factValues(detail, "2026-12-01 — 2026-12-31 · 未到期")).toEqual(["45 万西法"]);
});

it("opens the same confirmed Guoji receipts from the directory card and the land category", async () => {
  const data = directory(
    [asset()],
    [
      entry(),
      entry({
        id: "test-june-entry",
        amountNative: 50000000,
        cashDate: "2026-06-30",
        periodStart: "2026-01-01",
        periodEnd: "2026-06-30",
        sourceRef: juneSource,
      }),
    ],
  );
  await act(async () =>
    root.render(<OperatingAssetDirectory data={data} locale="zh" today={today} category="all" />),
  );
  const card = host.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]');
  expect(card?.textContent).toContain("国基土地");
  expect(card?.textContent).not.toContain("资料待核");
  expect(card?.textContent).not.toContain("历史流水待核");
  expect(card?.textContent).toContain("季租2,500 万西法");
  expect(card?.textContent).toContain("已交至2026-09-30");
  expect(card?.textContent).toContain("查看资料");
  expect(card?.textContent).not.toContain("月租");
  await act(async () => card!.click());
  expect(card?.getAttribute("aria-pressed")).toBe("true");

  async function inspectHistory() {
    const current = dialog();
    expect(current.querySelector("h2")?.textContent).toBe("国基土地");
    expect(current.textContent).not.toContain("来源待核");
    expect(current.textContent).toContain("租金来源记载至 2026-09-30 · 已确认");
    expect(current.textContent).toContain("原币实收与支出");
    expect(current.textContent).toContain("本期暂无已核经营记账额。");
    expect(current.textContent).not.toContain("逾期");
    expect(factValues(current, "已核实收")).toEqual([]);
    await clickButton(current, "收付款");
    expect(current.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("收付款");
    expect(factValues(current, "收付日期")).toEqual(["2026-10-02", "2026-06-30"]);
    expect(factValues(current, "原币金额")).toEqual(["2,500 万西法", "5,000 万西法"]);
    expect(
      [...current.querySelectorAll('[data-status="verified"]')].map((item) => item.textContent),
    ).toEqual(["已确认", "已确认"]);
    expect([...current.querySelectorAll("summary")].map((item) => item.title)).toEqual([
      octoberSource,
      juneSource,
    ]);
    expect(current.textContent).not.toContain("国基仓库");
    await clickButton(current, "资料");
    expect(factValues(current, "季租")).toEqual(["2,500 万西法"]);
    await clickButton(current, "历史");
    expect(current.querySelector('[role="tab"][aria-selected="true"]')?.textContent).toBe("历史");
    expect(current.textContent).toContain("2026-07-01 — 2026-09-30");
    expect(current.textContent).toContain("2026-01-01 — 2026-06-30");
  }

  await inspectHistory();
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today={today}
        category="land"
        selectedAssetId="test-land-id"
      />,
    ),
  );
  await inspectHistory();
});

it("only shows confirmed, completed rent periods as operating asset history", async () => {
  const data = directory(
    [asset()],
    [
      entry({ id: "pending", sourceRef: "unreviewed source", verification: "pending" }),
      entry({ id: "voided", voidedAt: today }),
      entry({ id: "future", periodEnd: "2027-02-28" }),
      entry({ id: "nonrent", category: "property_fee" }),
    ],
  );
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today={today}
        category="land"
        selectedAssetId="test-land-id"
      />,
    ),
  );
  const current = dialog();
  await clickButton(current, "历史");
  expect(current.textContent).toContain("暂无带有明确期间的已确认历史租金流水。");
  expect(current.querySelectorAll("li")).toHaveLength(0);
});

it("separates registered late payments from missing evidence and keeps warehouse cards grouped", async () => {
  const warehouse = (number: number, group: string) =>
    asset({
      id: `${group}-${number}`,
      sourceKey: `${group}:${number}`,
      name: `${group}${number}号`,
      group: group === "老仓库" ? "old_warehouse" : "new_warehouse",
      sourceRefs: [`${workbook}|range:A${number}:G${number}`],
      monthlyRentNative: 400000,
      rentCurrency: "XOF",
    });
  const late = warehouse(2, "老仓库");
  const upcoming = warehouse(10, "老仓库");
  const missing = warehouse(1, "新仓库");
  const vacant = warehouse(3, "新仓库");
  const evidence = (item: AssetOperationAsset, dueDate: string, unpaid?: boolean) => ({
    assetSourceRef: item.sourceRefs[0],
    paidThrough: { date: "2026-10-31", sourceRef: item.sourceRefs[0] },
    nextPayment: { dueDate, sourceRef: item.sourceRefs[0], unpaid },
  });
  const data = directory([upcoming, late, vacant, missing, asset()], [entry()], {
    [late.sourceKey!]: {
      ...evidence(late, "2026-11-07", true),
      outstanding: { amountNative: 400000, currency: "XOF", sourceRef: late.sourceRefs[0] },
      tenantEvidence: {
        names: ["示例租户甲", "示例租户乙"],
        sourceRef: `${workbook}|cell:C2`,
        classification: "historical",
        scope: "group",
        asOfSourceDate: "2026-10-31",
      },
    },
    [upcoming.sourceKey!]: {
      ...evidence(upcoming, "2026-11-22", true),
      tenantEvidence: {
        names: ["示例公司"],
        sourceRef: `${workbook}|cell:C10`,
        classification: "latest_source",
        scope: "asset",
      },
    },
    [missing.sourceKey!]: evidence(missing, "2026-11-10"),
  });

  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today={today}
        category="all"
        initialView="collections"
        enableCollections
      />,
    ),
  );
  const panel = host.querySelector('[aria-label="集中收款跟进"]')!;
  expect(panel).not.toBeNull();
  const rowTexts = () =>
    [...panel.querySelectorAll('button[aria-haspopup="dialog"]')].map((row) => row.textContent);
  expect(rowTexts()).toHaveLength(4);
  expect(rowTexts().find((text) => text?.includes("国基土地"))).toContain("待补资料");
  expect(panel.textContent).not.toContain("新仓库3号");

  const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  const searchByTenant = async (value: string) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
        search,
        value,
      );
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
  await searchByTenant("示例租户乙");
  expect(rowTexts()).toEqual([expect.stringContaining("历史合租租户 示例租户甲、示例租户乙")]);
  await searchByTenant("");

  await clickButton(panel, "已逾期1");
  expect(rowTexts()).toEqual([expect.stringContaining("老仓库2号")]);
  expect(rowTexts()[0]).toContain("付款日 2026-11-07");
  expect(rowTexts()[0]).toContain("40 万西法原表余款");
  await clickButton(panel, "15天内应缴1");
  expect(rowTexts()).toEqual([expect.stringContaining("登记租户 示例公司")]);
  await clickButton(panel, "待补资料2");
  expect(rowTexts()).toEqual(
    expect.arrayContaining([
      expect.stringContaining("国基土地"),
      expect.stringContaining("新仓库1号"),
    ]),
  );
  const landRow = [
    ...panel.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
  ].find((row) => row.textContent?.includes("国基土地"));
  await act(async () => landRow!.click());
  expect(dialog().querySelector("h2")?.textContent).toBe("国基土地");

  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today={today}
        category="warehouse"
        enableCollections
        collectionHref="/leases?assetCategory=followup&collectionCategory=warehouse"
      />,
    ),
  );
  const oldGroup = [...host.querySelectorAll("h2")]
    .find((heading) => heading.textContent === "老仓库")
    ?.closest("section");
  expect([...oldGroup!.querySelectorAll("strong")].map((heading) => heading.textContent)).toEqual([
    "老仓库2号",
    "老仓库10号",
  ]);
  expect([...host.querySelectorAll("h2")].map((heading) => heading.textContent)).toEqual([
    "老仓库",
    "新仓库",
  ]);
  const filters = host.querySelector('[aria-label="长租状态筛选"]')!;
  expect([...filters.querySelectorAll("button")].map((button) => button.textContent)).toEqual([
    "全部资产4",
    "已逾期1",
    "15天内应缴1",
    "待核事项1",
  ]);
  expect(host.querySelector("a[href*='collectionCategory=warehouse']")?.textContent).toBe(
    "收款跟进",
  );
  await clickButton(filters, "已逾期1");
  expect(host.querySelectorAll('button[aria-haspopup="dialog"]')).toHaveLength(1);
  expect(host.textContent).toContain("逾期 2 天");
  const scope = host.querySelector<HTMLSelectElement>('select[aria-label="资产分组"]')!;
  await act(async () => {
    scope.value = "新仓库";
    scope.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(filters.textContent).toContain("已逾期0");
  expect(host.querySelectorAll('button[aria-haspopup="dialog"]')).toHaveLength(0);
  await act(async () => {
    scope.value = "";
    scope.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await clickButton(filters, "全部资产4");
  const currentOldGroup = [...host.querySelectorAll("h2")]
    .find((heading) => heading.textContent === "老仓库")
    ?.closest("section");
  const lateCard = [...currentOldGroup!.querySelectorAll("button")].find((card) =>
    card.textContent?.includes("老仓库2号"),
  );
  expect(lateCard?.textContent).toContain("历史合租租户示例租户甲、示例租户乙");
  await act(async () => lateCard!.click());
  const tenantDetail = dialog();
  expect(factValues(tenantDetail, "历史合租租户")).toEqual(["示例租户甲、示例租户乙"]);
  await clickButton(tenantDetail, "资料");
  expect(factValues(tenantDetail, "租户记录日期")).toEqual(["2026-10-31"]);
  expect(factValues(tenantDetail, "租户依据")[0]).toContain("C2");

  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today={today}
        category="all"
        collectionHref="/leases?assetCategory=followup"
        apartmentRows={[]}
      />,
    ),
  );
  const categoryScope = host.querySelector<HTMLSelectElement>('select[aria-label="资产类别"]')!;
  await act(async () => {
    categoryScope.value = "land";
    categoryScope.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.querySelector("a[href*='collectionCategory=land']")?.textContent).toBe("收款跟进");
  const combinedSearch = host.querySelector<HTMLInputElement>('input[type="search"]')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(
      combinedSearch,
      "不存在的示例名称",
    );
    combinedSearch.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.textContent).toContain("未找到符合条件的资产。");
});

it("restores the last multi-unit site and opens whole rental cards and deep links", async () => {
  const data = directory(
    [
      asset(),
      asset({ id: "old", sourceKey: "old:1", name: "老仓库1号", group: "old_warehouse" }),
      asset({ id: "new", sourceKey: "new:1", name: "新仓库1号", group: "new_warehouse" }),
      asset({ id: "other-whole", sourceKey: "office:other", name: "独立办公室", group: "办公室" }),
    ],
    [
      entry(),
      entry({
        id: "older-rent",
        amountNative: 50000000,
        cashDate: "2026-06-30",
        periodStart: "2026-01-01",
        periodEnd: "2026-06-30",
        sourceRef: juneSource,
      }),
      entry({
        id: "newer-deposit",
        kind: "deposit_in",
        category: "deposit",
        cashDate: "2026-11-01",
      }),
    ],
  );
  const renderCategory = async (
    leaseCategory: "multi-unit" | "whole",
    viewerId = "viewer-a",
    selectedAssetId?: string,
  ) =>
    act(async () =>
      root.render(
        <OperatingAssetDirectory
          data={data}
          locale="zh"
          today={today}
          category="all"
          leaseCategory={leaseCategory}
          browseViewerId={viewerId}
          selectedAssetId={selectedAssetId}
        />,
      ),
    );
  const siteList = () => host.querySelector('[aria-label="分单元场地"]');
  const currentSite = () => siteList()?.querySelector('button[aria-current="true"]');
  const cards = () => host.querySelectorAll('button[aria-haspopup="dialog"]');

  await renderCategory("multi-unit");
  const toolbar = host.querySelector('[aria-label="长租浏览工具栏"]')!;
  expect(toolbar.querySelector("select")).toBeNull();
  expect(host.querySelectorAll('input[type="search"]')).toHaveLength(1);
  expect(currentSite()?.textContent).toContain("老仓库");
  expect(siteList()?.querySelectorAll("button")).toHaveLength(2);
  expect(cards()).toHaveLength(1);

  await renderCategory("whole");
  expect(siteList()).toBeNull();
  expect(host.querySelector("select")).toBeNull();
  const wholeCards = () => [
    ...host.querySelectorAll<HTMLButtonElement>('ul[aria-label="整体出租资产"] button'),
  ];
  expect(wholeCards()).toHaveLength(2);
  const wholeCard = (name: string) =>
    wholeCards().find((card) => card.textContent?.includes(name))!;
  await act(async () => wholeCard("独立办公室").click());
  expect(host.querySelector("article h2")?.textContent).toBe("独立办公室");
  expect(host.querySelector('[aria-label="付款进度"]')?.textContent).toContain(
    "暂无已确认的租金收款",
  );
  expect(document.activeElement?.textContent).toBe("返回整体出租");
  await act(async () => {
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
    );
  });
  expect(document.activeElement).toBe(wholeCard("独立办公室"));
  await act(async () => wholeCard("国基土地").click());
  const tenantPanel = host.querySelector('[aria-label="租户资料"]')!;
  const paymentPanel = host.querySelector('[aria-label="付款进度"]')!;
  expect(tenantPanel.textContent).toContain("未登记");
  expect(factValues(paymentPanel, "付款日")).toEqual(["未登记"]);
  expect(paymentPanel.textContent).toContain("已交至2026-09-30");
  expect(paymentPanel.textContent).toContain("上一笔租金5,000 万西法");
  expect(paymentPanel.textContent).toContain("最近一笔租金2,500 万西法");
  expect(paymentPanel.textContent).not.toContain("2026-11-01");
  await clickButton(host, "查看流水与资产档案");
  const detail = dialog();
  expect(detail.querySelector("h2")?.textContent).toBe("国基土地");
  expect(detail.textContent).not.toContain("土地及场地");
  await clickButton(detail, "资产档案");
  expect(factValues(detail, "物业类型")).toEqual(["土地及场地"]);

  await renderCategory("whole", "viewer-a", "test-land-id");
  expect(host.querySelector("article h2")?.textContent).toBe("国基土地");
  expect(dialog().querySelector("h2")?.textContent).toBe("国基土地");

  await renderCategory("multi-unit");
  expect(currentSite()?.textContent).toContain("老仓库");
  const newSite = [...siteList()!.querySelectorAll("button")].find((button) =>
    button.textContent?.includes("新仓库"),
  );
  await act(async () => newSite!.click());
  expect(currentSite()?.textContent).toContain("新仓库");
  expect(cards()).toHaveLength(1);
  expect(cards()[0].querySelector("strong")?.lastChild?.textContent).toBe("1号");

  await renderCategory("whole");
  await renderCategory("multi-unit");
  expect(currentSite()?.textContent).toContain("新仓库");
  expect(cards()).toHaveLength(1);
  await renderCategory("multi-unit", "viewer-b");
  expect(currentSite()?.textContent).toContain("老仓库");
  expect(cards()).toHaveLength(1);

  window.localStorage.setItem(`sacsi:lease-site:viewer-c:${projectId}:warehouse`, "新仓库");
  await renderCategory("multi-unit", "viewer-c");
  expect(currentSite()?.textContent).toContain("新仓库");
});

it("counts actionable whole rentals and keeps the selected filter after closing the overview", async () => {
  const keys = ["quiet", "late", "balance", "ending", "missing", "conflict", "pending"];
  const assets = keys.map((key) =>
    asset({
      id: key,
      name: key === "quiet" ? "VALLON 示例超市" : key,
      sourceKey: key === "quiet" ? "vallon:quiet" : `office:${key}`,
      group: "办公室",
      sourceRefs: [key === "quiet" ? `${workbook}|sheet:VALLON|range:A1` : key],
      verification: "verified",
    }),
  );
  const evidence = (key: string, paidDate?: string, dueDate?: string) => ({
    assetSourceRef: assets.find(({ id }) => id === key)!.sourceRefs[0],
    leaseListed: true,
    ...(paidDate ? { paidThrough: { date: paidDate, sourceRef: key } } : {}),
    ...(dueDate ? { nextPayment: { dueDate, sourceRef: key, unpaid: true } } : {}),
  });
  const data = directory(
    assets,
    [entry({ assetId: "pending", verification: "pending", sourceRef: "待核收款" })],
    {
      "vallon:quiet": evidence("quiet", "2027-02-28"),
      "office:late": evidence("late", "2026-10-31", "2026-11-01"),
      "office:balance": {
        ...evidence("balance", "2027-02-28"),
        outstanding: { currency: "CNY", amountNative: 1500, sourceRef: "付款日未约定" },
      },
      "office:ending": evidence("ending", "2026-11-25"),
      "office:missing": evidence("missing"),
      "office:conflict": evidence("conflict", "2026-11-10", "2026-11-01"),
      "office:pending": evidence("pending", "2027-02-28"),
    },
  );
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today="2026-11-10"
        category="all"
        leaseCategory="whole"
        browseViewerId="viewer-a"
      />,
    ),
  );
  const wholeCards = () => [
    ...host.querySelectorAll<HTMLButtonElement>('ul[aria-label="整体出租资产"] button'),
  ];
  const wholeCard = (name: string) =>
    wholeCards().find((card) => card.querySelector("strong")?.textContent === name)!;
  expect(wholeCards()).toHaveLength(7);
  expect(wholeCard("VALLON 示例超市").dataset.tone).toBe("normal");
  expect(wholeCard("VALLON 示例超市").textContent).toContain("原表经营名 示例超市");
  expect(wholeCard("ending").textContent).toContain("缴租覆盖剩 15 天");
  expect(wholeCard("conflict").textContent).toContain("资料待核");
  expect(wholeCard("pending").textContent).toContain("资料待核");
  await clickButton(host, "需跟进 6");
  expect(wholeCards()).toHaveLength(6);
  await act(async () => wholeCard("balance").click());
  const paymentPanel = host.querySelector('[aria-label="付款进度"]')!;
  expect(factValues(paymentPanel, "付款日")).toEqual(["未约定"]);
  expect(factValues(paymentPanel, "待收租金")).toEqual(["¥1,500"]);
  await clickButton(host, "返回整体出租");
  expect(wholeCards()).toHaveLength(6);
  expect(document.activeElement).toBe(wholeCard("balance"));
});

it("displays an exactly matched rent balance as settled and retains its original and receipt evidence", async () => {
  const factory = asset({
    id: "settled-factory",
    name: "测试厂房",
    sourceKey: "industrial:settled-factory",
    group: "厂房",
    sourceRefs: ["测试厂房档案"],
    verification: "verified",
  });
  const sourceRef = "原表第10行租金余款";
  const receiptSourceRef = "收据 T-17";
  const data = directory(
    [factory],
    [
      entry({
        assetId: factory.id,
        cashDate: "2026-11-18",
        amountNative: 16000000,
        periodStart: "2026-11-01",
        periodEnd: "2027-02-28",
        verification: "verified",
        sourceRef: receiptSourceRef,
        description: "付清租金余款",
      }),
    ],
    {
      [factory.sourceKey!]: {
        assetSourceRef: factory.sourceRefs[0],
        reviewedOn: "2026-11-10",
        paidThrough: { date: "2026-10-31", sourceRef: "上期收据" },
        outstanding: {
          currency: "XOF",
          amountNative: 16000000,
          periodStart: "2026-11-01",
          periodEnd: "2027-02-28",
          sourceRef,
        },
      },
    },
  );
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={{ ...data, canWrite: true }}
        locale="zh"
        today="2026-11-20"
        category="all"
        leaseCategory="whole"
        browseViewerId="viewer-a"
      />,
    ),
  );
  expect(host.textContent).toContain("需跟进 0");
  const card = host.querySelector<HTMLButtonElement>('ul[aria-label="整体出租资产"] button')!;
  await act(async () => card.click());
  const paymentPanel = host.querySelector('[aria-label="付款进度"]')!;
  expect(factValues(paymentPanel, "待收租金")).toEqual([]);
  expect(factValues(paymentPanel, "原表余款")).toEqual(["已结清 · 1,600 万西法"]);
  await clickButton(host, "查看流水与资产档案");
  const detail = dialog();
  expect(factValues(detail, "原表登记未收")).toEqual([]);
  expect(factValues(detail, "原表余款")).toEqual(["已结清 · 1,600 万西法"]);
  await clickButton(detail, "资产档案");
  expect(factValues(detail, "结清账期")).toEqual(["2026-11-01 — 2027-02-28"]);
  expect(factValues(detail, "原表余款依据")).toEqual([sourceRef]);
  expect(factValues(detail, "结清凭证")).toEqual(["2026-11-18 · 收据 T-17"]);
  expect(detail.textContent).not.toContain("核实待收账期");
});

it("reuses the exact reviewed period request after an uncertain response", async () => {
  const factory = asset({
    id: "review-factory",
    name: "待核账期厂房",
    sourceKey: "industrial:review-factory",
    group: "厂房",
    sourceRefs: ["厂房档案"],
    verification: "verified",
  });
  const outstanding = { currency: "XOF" as const, amountNative: 6000000, sourceRef: "原表第11行" };
  const data = directory([factory], [], {
    [factory.sourceKey!]: {
      assetSourceRef: factory.sourceRefs[0],
      reviewedOn: "2026-11-10",
      paidThrough: { date: "2026-10-31", sourceRef: "上期收据" },
      nextPayment: { dueDate: "2026-11-05", unpaid: true, sourceRef: "合同约定" },
      outstanding,
    },
  });
  reviewOutstandingPeriod.mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true });
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={{ ...data, canWrite: true }}
        locale="zh"
        today="2026-11-20"
        category="all"
        leaseCategory="whole"
        browseViewerId="viewer-a"
      />,
    ),
  );
  const card = host.querySelector<HTMLButtonElement>('ul[aria-label="整体出租资产"] button')!;
  await act(async () => card.click());
  await clickButton(host, "查看流水与资产档案");
  const detail = dialog();
  await clickButton(detail, "资产档案");
  const form = detail.querySelector("form")!;
  form.querySelector<HTMLInputElement>('[name="periodStart"]')!.value = "2026-11-01";
  form.querySelector<HTMLInputElement>('[name="periodEnd"]')!.value = "2026-11-30";
  form.querySelector<HTMLTextAreaElement>('[name="reason"]')!.value = "合同与原表均注明11月份";
  const checkbox = form.querySelector<HTMLInputElement>('[name="includeDueDate"]')!;
  expect(checkbox.checked).toBe(false);
  checkbox.checked = true;
  await clickButton(form, "保存账期");
  const input = reviewOutstandingPeriod.mock.calls[0]?.[0];
  expect(input).toEqual({
    requestId: expect.any(String),
    assetId: factory.id,
    expectedReviewedOn: "2026-11-10",
    expectedOutstanding: outstanding,
    periodStart: "2026-11-01",
    periodEnd: "2026-11-30",
    dueDate: "2026-11-05",
    reason: "合同与原表均注明11月份",
  });
  expect(checkbox.disabled).toBe(true);
  await clickButton(form, "原样重试");
  expect(reviewOutstandingPeriod).toHaveBeenNthCalledWith(2, input);
  expect(navigation.refresh).toHaveBeenCalledTimes(1);
});

it("shows site counts alongside compact unit rows and keeps financial details accessible", async () => {
  const warehouse = (site: string, group: string, number: number) =>
    asset({
      id: `${group}-${number}`,
      sourceKey: `${group}:${number}`,
      name: `${site}${number}号`,
      group,
      verification: "verified",
      sourceRefs: [`test.xlsx!${group}:${number}`],
      monthlyRentNative: 400000,
      rentCurrency: "XOF",
    });
  const overdue = warehouse("老仓库", "old_warehouse", 2);
  const upcoming = warehouse("老仓库", "old_warehouse", 10);
  const review = warehouse("新仓库", "new_warehouse", 1);
  const normal = warehouse("孵化园库房", "孵化园库房", 1);
  const evidence = (item: AssetOperationAsset, dueDate: string, name: string) => ({
    assetSourceRef: item.sourceRefs[0],
    paidThrough: { date: "2026-10-31", sourceRef: item.sourceRefs[0] },
    nextPayment: { dueDate, sourceRef: item.sourceRefs[0], unpaid: true },
    tenantEvidence: {
      names: [name],
      sourceRef: item.sourceRefs[0],
      classification: "latest_source" as const,
      scope: "asset" as const,
    },
  });
  const data = directory(
    [upcoming, overdue, review, normal],
    [
      entry({
        assetId: overdue.id,
        cashDate: "2026-11-05",
        periodStart: "2026-10-01",
        periodEnd: "2026-10-31",
        amountNative: 300000,
        verification: "verified",
        sourceRef: "test.xlsx!I2",
        description: "示例仓库收款",
      }),
      entry({
        id: "warehouse-pending",
        verification: "pending",
        assetId: review.id,
        cashDate: "2026-11-05",
        periodStart: "2026-11-01",
        periodEnd: "2026-11-30",
        sourceRef: "test.xlsx!I1",
        description: "待核示例收款",
      }),
    ],
    {
      [overdue.sourceKey!]: evidence(overdue, "2026-11-07", "示例租户甲"),
      [upcoming.sourceKey!]: evidence(upcoming, "2026-11-22", "示例租户乙"),
      [review.sourceKey!]: { assetSourceRef: review.sourceRefs[0], leaseListed: true },
    },
  );
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today={today}
        category="all"
        leaseCategory="multi-unit"
        browseViewerId="viewer-a"
      />,
    ),
  );

  const siteList = () => host.querySelector('[aria-label="分单元场地"]');
  const siteButton = (name: string) =>
    [...(siteList()?.querySelectorAll("button") ?? [])].find((item) =>
      item.textContent?.includes(name),
    );
  const cards = () => [
    ...host.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]'),
  ];
  expect(siteButton("老仓库")?.getAttribute("aria-current")).toBe("true");
  expect(siteList()?.querySelectorAll("button")).toHaveLength(3);
  expect(cards()).toHaveLength(2);
  expect(siteButton("老仓库")?.textContent).toMatch(/待跟进\s*2\s*项/);
  expect(siteButton("新仓库")?.textContent).toMatch(/待跟进\s*1\s*项/);
  expect(siteButton("孵化园库房")?.textContent).toMatch(/待跟进\s*0\s*项/);
  expect(siteList()?.textContent).not.toContain("示例租户甲");

  const filters = host.querySelector<HTMLSelectElement>('select[aria-label="长租状态筛选"]')!;
  const chooseStatus = async (value: string) =>
    act(async () => {
      filters.value = value;
      filters.dispatchEvent(new Event("change", { bubbles: true }));
    });
  expect([...filters.options].map((option) => option.textContent)).toEqual([
    "全部状态 · 2",
    "需跟进 · 2",
    "已逾期 · 1",
    "15天内应缴 · 1",
    "待核事项 · 0",
  ]);
  await chooseStatus("followup");
  expect(cards()).toHaveLength(2);
  await chooseStatus("overdue");
  expect(siteList()?.querySelectorAll("button")).toHaveLength(3);
  expect(cards()).toHaveLength(1);
  await chooseStatus("all");
  expect(cards().map((card) => card.querySelector("strong")?.lastChild?.textContent)).toEqual([
    "2号",
    "10号",
  ]);
  expect(cards()[0].textContent).toContain("示例租户甲");
  expect(cards()[0].textContent).toMatch(/已交至\s*2026-10-31/);
  expect(cards()[0].textContent).toMatch(/逾期\s*2\s*天/);
  expect(cards()[1].textContent).toMatch(/13\s*天后应缴/);
  for (const card of cards()) {
    expect(card.textContent).not.toMatch(/参考月租|本月实收|万西法/);
  }

  await chooseStatus("overdue");
  expect(cards()).toHaveLength(1);
  await act(async () => cards()[0].click());
  const current = dialog();
  expect(current.querySelector("h2")?.textContent).toBe("老仓库2号");
  expect(factValues(current, "参考月租")).toEqual(["40 万西法"]);
  expect(factValues(current, "已核实收")).toContain("30 万西法");
  await clickButton(current, "收付款");
  expect(factValues(current, "收付日期")).toEqual(["2026-11-05"]);
  expect(factValues(current, "原币金额")).toEqual(["30 万西法"]);

  await act(async () =>
    current.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click(),
  );
  await chooseStatus("all");
  await act(async () => siteButton("新仓库")!.click());
  expect(cards()).toHaveLength(1);
  expect(cards()[0].textContent).toContain("待补资料");
  expect(cards()[0].textContent).toMatch(/租金记载至\s*2026-11-30\s*· 待核/);
  expect(cards()[0].textContent).not.toContain("逾期");
});

it("shows only matching assets from all categories and keeps search as the apartment detail return", async () => {
  const fixture = workspaceFixture();
  const apartmentRows = buildLeaseRoomOverview({
    units: fixture.units,
    contracts: fixture.contracts as LeaseContractRow[],
    customers: fixture.customers,
    buildings: fixture.buildings,
    today,
  });
  const data = directory(
    [
      asset(),
      asset({
        id: "warehouse",
        name: "示例仓库",
        sourceKey: "old:1",
        group: "old_warehouse",
        code: "SYNTHETIC-W",
      }),
    ],
    [],
  );
  const renderSearch = async (searchQuery: string) =>
    act(async () =>
      root.render(
        <OperatingAssetDirectory
          data={data}
          locale="zh"
          today={today}
          category="all"
          browseViewerId="viewer-a"
          apartmentRows={apartmentRows}
          searchCategory="multi-unit"
          searchQuery={searchQuery}
        />,
      ),
    );

  await renderSearch(" ");
  expect(host.querySelector('[data-room-id], button[aria-haspopup="dialog"]')).toBeNull();
  await renderSearch("synthetic");
  expect(host.textContent).toContain("跨类别搜索结果2 项");
  const warehouseMatch = host.querySelector('button[aria-haspopup="dialog"]:not([data-room-id])');
  expect(warehouseMatch?.textContent).toContain("示例仓库");
  expect(warehouseMatch?.textContent).not.toMatch(/参考月租|本月实收/);
  expect(host.textContent).not.toContain("国基土地");
  expect(host.querySelector('select[aria-label="选择场地"]')).toBeNull();
  expect(host.querySelector("a[href='/leases?assetCategory=followup']")).not.toBeNull();

  const room = host.querySelector<HTMLButtonElement>("button[data-room-id]")!;
  expect(room.textContent).not.toContain("月租");
  await act(async () => room.click());
  const next = new URL(navigation.push.mock.calls[0][0], "https://test.invalid");
  expect(next.searchParams.get("contract")).toBe(workspaceContract);
  expect(next.searchParams.get("returnTo")).toBe("/leases?assetCategory=multi-unit&q=synthetic");
});

it("shows original currency and XOF book values separately for the same two cash movements", async () => {
  const office = asset({
    id: "test-office-id",
    sourceKey: "legacy_company:office",
    name: "示例办公室",
    group: "老公司出租",
    verification: "verified",
  });
  const data = directory(
    [office],
    [
      entry({
        id: "test-cny-entry",
        assetId: office.id,
        cashDate: "2026-11-06",
        currency: "CNY",
        amountNative: 504000,
        bookedAmountXof: 42000000,
        verification: "verified",
        sourceRef: "test.xlsx!H97",
        description: "人民币实收及西法记账依据",
      }),
      entry({
        id: "test-xof-entry",
        assetId: office.id,
        cashDate: "2026-11-05",
        amountNative: 1000000,
        verification: "verified",
        sourceRef: "test.xlsx!A2",
        description: "西法实收",
      }),
    ],
  );
  await act(async () =>
    root.render(
      <OperatingAssetDirectory
        data={data}
        locale="zh"
        today={today}
        category="all"
        selectedAssetId={office.id}
      />,
    ),
  );
  const current = dialog();
  const basis = (label: string) => {
    const heading = [...current.querySelectorAll("h4")].find((item) => item.textContent === label);
    expect(heading?.parentElement).toBeDefined();
    return heading!.parentElement!;
  };
  expect(factValues(basis("原币实收与支出"), "已核实收").sort()).toEqual([
    "100 万西法",
    "¥504,000",
  ]);
  expect(factValues(basis("西法记账额"), "已核实收")).toEqual(["4,300 万西法"]);

  await clickButton(current, "收付款");
  expect(factValues(current, "收付日期")).toEqual(["2026-11-06", "2026-11-05"]);
  expect(factValues(current, "原币金额")).toEqual(["¥504,000", "100 万西法"]);
  expect(factValues(current, "西法记账额")).toEqual(["4,200 万西法", "100 万西法"]);
});
