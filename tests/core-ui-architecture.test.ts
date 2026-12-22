import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const root = resolve(__dirname, "..");
const read = (path: string) => readFileSync(resolve(root, path), "utf8");

describe("core UI architecture", () => {
  it("uses an expandable icon-only brand when the desktop sidebar is collapsed", () => {
    const sidebar = read("src/components/app-sidebar.tsx");
    expect(sidebar).toContain('state === "collapsed" && !isMobile');
    expect(sidebar).toContain('<Logo variant="icon" size={32} />');
    expect(sidebar).toContain("onClick={toggleSidebar}");
    expect(sidebar).toContain('"展开侧栏"');
    expect(sidebar).toContain("relative overflow-hidden");
    // Header-trigger behavior (collapsed desktop versus reachable mobile menu)
    // is rendered with both sidebar states in site-navigation-acceptance.test.tsx.
  });

  it("exposes operating workspaces in company order without putting maintenance in primary navigation", () => {
    const sidebar = read("src/components/app-sidebar.tsx");
    for (const route of [
      "/management",
      "/leases",
      "/sales",
      "/finance",
      "/units",
      "/daily-rentals",
      "/customers",
      "/reports",
    ]) {
      expect(sidebar).toContain(`href: "${route}"`);
    }
    expect(sidebar).not.toContain('href: "/data-quality"');
    expect(sidebar.indexOf('key: "leases"')).toBeLessThan(sidebar.indexOf('key: "dailyRentals"'));
  });

  it("uses operating workspaces and inspectors while preserving the shared business drawers", () => {
    const lease = read("src/features/leases/lease-list.tsx");
    const leaseFrame = read("src/features/leases/lease-workbench-frame.tsx");
    const sale = read("src/features/sales/sale-list.tsx");
    const units = read("src/features/units/unit-list.tsx");
    const assets = read("src/features/units/unit-workbench.tsx");
    const customers = read("src/features/customers/customer-workbench.tsx");
    const dailyPanel = read("src/features/daily-rentals/booking-panel.tsx");

    expect(leaseFrame).toContain("<OperationalPage");
    expect(lease).toContain("<LeaseWorkbenchFrame");
    expect(lease).toContain("<RightDrawer");
    expect(lease).toContain("<LeaseRoomOverview");
    expect(lease).toContain("<LeaseWorkbenchInspector");
    expect(
      /useLeaseWorkbenchPreview\(\s*workspace\.query,\s*previewId,\s*previewSelection\?\.version\s*,?\s*\)/.test(
        lease,
      ),
    ).toBe(true);
    expect(lease).toContain("onSelectUnit={selectRoom}");
    expect(lease).toContain("onSelectRecord={(row) => openDetail(row.id)}");
    expect(sale).toContain("<OperationalPage");
    expect(sale).toContain("<SaleRoomOverview");
    expect(sale).toContain("onSelectRecord={(row) => selectPreview(row.id)}");
    expect(sale).not.toContain("<SaleWorkbenchSummary");
    expect(sale).not.toContain("<SaleWorkbenchTable");
    expect(sale).not.toContain("列表核对");
    expect(sale).toContain("<SaleWorkbenchInspector");
    expect(sale).toContain("<RightDrawer");
    expect(assets).toContain("<UnitWorkbenchInspector");
    expect(assets).toContain("<UnitFloorIndex");
    expect(assets).toContain("<RightDrawer");
    expect(assets).not.toContain("inspectorRef");
    expect(assets).toContain("UnitConditionDrawer");
    expect(assets).not.toContain("<RoomBoard");
    expect(customers).toContain("<CustomerWorkbenchInspector");
    for (const locale of ["", "fr/"]) {
      expect(read(`src/app/${locale}units/page.tsx`)).toContain("UnitWorkbenchWorkspace");
      expect(read(`src/app/${locale}customers/page.tsx`)).toContain("CustomerDirectoryWorkspace");
    }
    expect(units).toContain("<OperationalPage");
    expect(units).toContain("data-unit-asset-table");
    expect(units).not.toContain("<RoomBoard");
    expect(dailyPanel).toContain("<RightDrawer");
  });

  it("mounts shared drawers at the document root so page gutters cannot offset them", () => {
    const operational = read("src/components/ui/operational.tsx");
    expect(operational).toContain("<Dialog.Portal>");
    expect(operational).toContain("<Dialog.Content");
    expect(operational).toContain("onCloseAutoFocus");
    expect(operational).toContain("top-12");
  });

  it("keeps transfer fields and operations out of live sale views while preserving financial actions", () => {
    for (const path of [
      "src/features/sales/sale-list.tsx",
      "src/features/sales/sale-create-form.tsx",
      "src/features/sales/sale-action-forms.tsx",
      "src/features/sales/sale-workbench-inspector.tsx",
      "src/features/sales/sale-room-overview.tsx",
    ]) {
      expect(read(path), path).not.toMatch(
        /transfer_status|transfer_date|sale-action-transfer|updateTransferStatus/,
      );
    }
    const list = read("src/features/sales/sale-list.tsx");
    expect(list).toContain("recordSalePaymentAtomic");
    expect(list).toContain("addFlexibleInstallment");
    expect(list).toContain("terminateSaleContract");
  });

  it("has one active long-lease implementation and no independent occupancy page", () => {
    expect(existsSync(resolve(root, "src/features/leases/lease-ledger.tsx"))).toBe(false);
    expect(existsSync(resolve(root, "src/app/daily-rentals/overview/page.tsx"))).toBe(false);
    expect(existsSync(resolve(root, "src/app/fr/daily-rentals/overview/page.tsx"))).toBe(false);
  });

  it("shows real customer and lease expiry information in the unit asset ledger", () => {
    const units = read("src/features/units/unit-list.tsx");
    const partySummary = read("src/features/units/unit-party-summary.ts");
    expect(units).toContain("party?.dailyCustomerName");
    expect(units).toContain("party?.leaseCustomerName");
    expect(units).toContain("party?.saleCustomerName");
    expect(units).toContain("party?.leaseEndDate");
    expect(partySummary).not.toContain('from("customers")');
    expect(read("src/features/units/unit-page-data.ts")).toContain(
      "customers!daily_bookings_guest_customer_id_fkey",
    );
  });

  it("uses the same operating homepage for both locales, with daily below core business", () => {
    const management = read("src/features/management/operating-dashboard.tsx");
    const units = read("src/features/units/unit-list.tsx");

    expect(read("src/app/management/page.tsx")).toContain("ManagementPageContent");
    expect(read("src/app/fr/management/page.tsx")).toContain("ManagementPageContent");
    expect(management).not.toContain("入住率");
    expect(management.indexOf('key: "lease"')).toBeLessThan(management.indexOf('key: "daily"'));
    expect(units).toContain("data-unit-asset-table");
    expect(units).toContain("<UnitDetailPanel");
    expect(units).not.toContain("非住宿资产");
    expect(units).not.toContain("<RoomCard");
  });

  it("keeps the normal page gutter below the topbar", () => {
    const shell = read("src/components/app-shell.tsx");
    const mainTag = shell.match(/<main\b[^>]*\bdata-app-main\b[^>]*\bclassName="([^"]+)"/);

    expect(mainTag?.[1]).toContain("p-4");
    expect(mainTag?.[1]).toContain("sm:p-5");
    expect(mainTag?.[1]).toContain("lg:p-6");
  });

  it("keeps the daily finance detail flush below the topbar without moving the page", () => {
    const daily =
      read("src/features/daily-rentals/calendar.tsx") +
      read("src/features/daily-rentals/calendar-finance-panel.tsx");

    expect(daily).toContain('data-daily-calendar-root className="isolate space-y-5"');
    expect(daily).toContain('className="absolute inset-0 z-panel !mt-0 flex flex-col');
    expect(daily).toContain('className="absolute inset-0 z-overlay !mt-0');
    expect(daily).not.toContain('aria-hidden className="h-12 shrink-0"');
    expect(daily).not.toContain('className="fixed inset-0 z-panel');
    expect(daily).not.toContain("top-[var(--app-topbar-offset)]");
  });
});
