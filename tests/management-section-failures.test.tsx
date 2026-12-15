import { PassThrough } from "node:stream";
import { renderToPipeableStream } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redirect } from "next/navigation";

const mocks = vi.hoisted(() => ({
  user: vi.fn(),
  projects: vi.fn(),
  snapshot: vi.fn(),
  followups: vi.fn(),
  cash: vi.fn(),
}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/auth", () => ({ getCurrentUser: mocks.user }));
vi.mock("@/app/management/management-data", () => ({ getProjects: mocks.projects }));
vi.mock("@/features/management/operating-data", () => ({ getOperatingSnapshot: mocks.snapshot }));
vi.mock("@/features/leases/unified-lease-collections-page", () => ({
  loadUnifiedLeaseCollections: mocks.followups,
}));
vi.mock("@/features/finance/finance-actual-cash-server", () => ({
  getFinanceActualCash: mocks.cash,
}));
import { ManagementPageContent } from "@/features/management/management-page";

const projectId = "11111111-1111-4111-8111-111111111111";
const cimacId = "22222222-2222-4222-8222-222222222222";
const followups = { rows: [], unavailable: { apartments: false, operatingAssets: false } };
const cash = {
  nativeTotals: [],
  rentReceiptCount: 1,
  rentIncomeXof: 650000,
  expenseReceiptCount: 0,
  expenseXof: 0,
  unverifiedLedgerCount: 0,
  unknownBookedCount: 0,
  costCoverageComplete: false,
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue({ id: "actor", role: "admin" });
  mocks.projects.mockResolvedValue([
    { id: cimacId, code: "CIMAC", allows_sale: false },
    { id: projectId, code: "SACSI", allows_sale: true },
  ]);
  mocks.snapshot.mockRejectedValue(new Error("Legacy snapshot unavailable"));
  mocks.followups.mockResolvedValue(followups);
  mocks.cash.mockResolvedValue(cash);
});
afterEach(() => {
  vi.useRealTimers();
});

async function streamPage(
  params: { project?: string; month?: string } = {},
  locale: "zh" | "fr" = "zh",
) {
  const page = await ManagementPageContent({ locale, params });
  const output = new PassThrough();
  const chunks: string[] = [];
  output.setEncoding("utf8");
  output.on("data", (text) => chunks.push(text));
  const finished = new Promise<string>((resolve, reject) => {
    output.on("end", () => resolve(chunks.join("")));
    output.on("error", reject);
    const stream = renderToPipeableStream(page, {
      onShellReady: () => stream.pipe(output),
      onShellError: reject,
      onError: (error) => {
        reject(error);
      },
    });
  });
  return { finished, html: () => chunks.join("") };
}

describe("SACSI dashboard isolation and unavailable states", () => {
  it.each(["zh", "fr"] as const)(
    "loads %s from an authorized project without the legacy aggregate",
    async (locale) => {
      const html = await (
        await streamPage({ project: projectId, month: "2024-02" }, locale)
      ).finished;
      expect(html).toContain(locale === "zh" ? "租赁经营" : "Activité locative");
      expect(html).toContain(locale === "zh" ? "项目范围" : "Périmètre du projet");
      expect(html).toContain(locale === "zh" ? "逾期租金" : "Loyers en retard");
      expect(html).toContain(locale === "zh" ? "已录租金实收" : "Loyers encaissés enregistrés");
      expect(html).toContain(`${locale === "fr" ? "/fr" : ""}/finance?projectId=${projectId}`);
      expect(html).not.toContain("CIMAC");
      expect(mocks.snapshot).not.toHaveBeenCalled();
      expect(mocks.followups).toHaveBeenCalledExactlyOnceWith({
        locale,
        project: projectId,
        viewerId: "actor",
      });
      expect(mocks.cash).toHaveBeenCalledExactlyOnceWith({
        projectId,
        dateFrom: "2024-02-01",
        dateTo: "2024-02-29",
      });
    },
  );

  it.each(["zh", "fr"] as const)(
    "keeps %s cash visible when leases fail, never reports zero follow-ups",
    async (locale) => {
      mocks.followups.mockRejectedValue(new Error("lease backend confidential"));
      const html = await (await streamPage({}, locale)).finished;
      expect(html).toContain(
        locale === "zh" ? "租金跟进暂不可用" : "Suivi des loyers indisponible",
      );
      expect(html).toContain(locale === "zh" ? "已录租金实收" : "Loyers encaissés enregistrés");
      expect(html).not.toMatch(/confidential|0 项|0 dossier|暂无此类记录|Aucun dossier/);
      expect(mocks.cash).toHaveBeenCalledOnce();
    },
  );
  it.each(["zh", "fr"] as const)(
    "keeps %s rent and navigation visible when cash fails",
    async (locale) => {
      mocks.cash.mockRejectedValue(new Error("statement_timeout secret-db-host"));
      const html = await (await streamPage({}, locale)).finished;
      expect(html).toContain(locale === "zh" ? "不按零收入处理" : "Sans présumer un montant nul");
      expect(html).toContain(locale === "zh" ? "逾期租金" : "Loyers en retard");
      expect(html).not.toMatch(/secret-db-host|statement_timeout|0 XOF/);
      expect(mocks.followups).toHaveBeenCalledOnce();
    },
  );

  it.each(["zh", "fr"] as const)(
    "redirects legacy CIMAC code and immutable UUID in %s",
    async (locale) => {
      for (const project of ["CIMAC", "cimac", cimacId]) {
        const result = (await ManagementPageContent({ locale, params: { project } }).catch(
          (error: unknown) => error,
        )) as Error & { digest: string };
        expect(result.message).toBe("NEXT_REDIRECT");
        expect(result.digest).toContain(`${locale === "fr" ? "/fr" : ""}/cimac`);
      }
      expect(mocks.followups).not.toHaveBeenCalled();
      expect(mocks.cash).not.toHaveBeenCalled();
    },
  );
  it("never substitutes a different authorized project for an unknown scope", async () => {
    const html = await (await streamPage({ project: "unknown" })).finished;
    expect(html).toContain("未配置可访问项目");
    mocks.projects.mockResolvedValue([{ id: cimacId, code: "CIMAC" }]);
    expect(await (await streamPage()).finished).toContain("未配置可访问项目");
    expect(mocks.followups).not.toHaveBeenCalled();
    expect(mocks.cash).not.toHaveBeenCalled();
  });
  it("fails closed on an unreadable project list", async () => {
    mocks.projects.mockRejectedValue(new Error("secret-db-host"));
    const html = await (await streamPage()).finished;
    expect(html).toContain("暂时无法核实项目范围");
    expect(html).not.toContain("secret-db-host");
    expect(mocks.followups).not.toHaveBeenCalled();
    expect(mocks.cash).not.toHaveBeenCalled();
  });
  it("does not load data before verified authorization", async () => {
    for (const user of [
      null,
      { id: "front", role: "front_desk" },
      { id: "sales", role: "rental_sales" },
    ]) {
      mocks.user.mockResolvedValue(user);
      await expect(ManagementPageContent({ locale: "zh", params: {} })).rejects.toThrow(
        "NEXT_REDIRECT",
      );
    }
    expect(mocks.projects).not.toHaveBeenCalled();
    expect(mocks.followups).not.toHaveBeenCalled();
    expect(mocks.cash).not.toHaveBeenCalled();
  });
  it("rethrows framework redirects and authorization interruptions", async () => {
    mocks.projects.mockImplementation(async () => redirect("/login"));
    await expect(ManagementPageContent({ locale: "zh", params: {} })).rejects.toThrow(
      "NEXT_REDIRECT",
    );
    const unauthorized = Object.assign(new Error("NEXT_HTTP_ERROR_FALLBACK;401"), {
      digest: "NEXT_HTTP_ERROR_FALLBACK;401",
    });
    mocks.followups.mockRejectedValue(unauthorized);
    mocks.projects.mockResolvedValue([{ id: projectId, code: "SACSI" }]);
    await expect((await streamPage()).finished).rejects.toBe(unauthorized);
  });
});

// Synthetic I/O delays, excluding the auth/project read shared by both versions.
// The old page awaited a 180ms aggregate and then a 40ms/120ms pair as one block.
// Observe real React SSR chunks, not a claim about production network latency.
it.each(["followups", "cash"] as const)(
  "streams %s in 40ms even with a slower sibling",
  async (fast) => {
    vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
    const delayed = <T,>(ms: number, value: T) =>
      new Promise<T>((resolve) => {
        setTimeout(() => resolve(value), ms);
      });
    const slow = fast === "followups" ? "cash" : "followups";
    const labels = { cash: "已录租金实收", followups: "逾期租金" };
    const feed = { cash, followups };
    mocks[fast].mockImplementation(() => delayed(40, feed[fast]));
    mocks[slow].mockImplementation(() => delayed(120, feed[slow]));
    const before = vi.fn();
    const serial = delayed(180, null)
      .then(() => Promise.all([delayed(40, feed[fast]), delayed(120, feed[slow])]))
      .then(before);
    const stream = await streamPage();
    const flush = () =>
      new Promise<void>((resolve) => {
        setImmediate(resolve);
      });
    await flush();
    expect(mocks.followups).toHaveBeenCalledOnce();
    expect(mocks.cash).toHaveBeenCalledOnce();
    expect(mocks.snapshot).not.toHaveBeenCalled();
    expect(stream.html()).not.toContain(labels[fast]);
    await vi.advanceTimersByTimeAsync(40);
    await flush();
    expect(stream.html()).toContain(labels[fast]);
    expect(stream.html()).not.toContain(labels[slow]);
    await vi.advanceTimersByTimeAsync(80);
    expect(await stream.finished).toContain(labels[slow]);
    await vi.advanceTimersByTimeAsync(179);
    expect(before).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await serial;
    expect(before).toHaveBeenCalledOnce();
  },
);
