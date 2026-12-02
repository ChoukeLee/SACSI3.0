import "server-only";

import { createClient } from "@/lib/supabase/server";
import { fetchAllPages } from "@/lib/supabase/fetch-all";
import { sortUnits } from "@/lib/utils";
import type {
  CustomerRow,
  LeaseContractRow,
  PaymentRow,
  ReceivableRow,
  UnitRow,
} from "@/types/database";
import type { LeaseBuilding } from "./project-scope";

const LEASE_PAYMENT_TYPES = [
  "lease_rent",
  "lease_deposit",
  "lease_contract",
  "property_fee",
  "lease_agency_income",
  "lease_agency_expense",
  "lease_furniture_income",
  "lease_deposit_refund",
  "lease_deposit_deduction",
  "lease_rent_refund",
  "lease_other_income",
  "lease_other_expense",
];

const CONTRACT_FIELDS = [
  "id",
  "unit_id",
  "customer_id",
  "contract_no",
  "start_date",
  "expected_end_date",
  "expected_end_confirmed",
  "paid_through_date",
  "actual_end_date",
  "payment_cycle",
  "payment_day",
  "payment_day_confirmed",
  "monthly_rent_xof",
  "rent_currency",
  "monthly_rent_amount",
  "deposit_amount_xof",
  "deposit_received",
  "rent_free_days",
  "signer_name",
  "attachment_url",
  "status",
  "updated_at",
].join(",");

const PAYMENT_FIELDS = [
  "id",
  "source_type",
  "source_id",
  "payment_date",
  "amount",
  "currency",
  "exchange_rate_to_xof",
  "native_settlement",
  "receipt_no",
  "notes",
  "payment_method",
  "request_kind",
  "reversal_of_payment_id",
].join(",");

const RECEIVABLE_FIELDS = [
  "service_period_start",
  "service_period_end",
  "id",
  "source_type",
  "source_id",
  "category",
  "title",
  "due_date",
  "amount_xof",
  "paid_amount_xof",
  "amount_native",
  "paid_amount_native",
  "status",
  "management_status",
  "currency",
  "notes",
].join(",");

const UNIT_FIELDS = [
  "id",
  "building_id",
  "code",
  "unit_no",
  "floor_label",
  "kind",
  "status",
  "area_sqm",
  "layout",
  "furnishing",
  "notes",
  "asset_subtype",
  "construction_status",
  "location_grade",
  "zone_label",
  "occupancy_verified",
  "unit_business_flags(business_type,is_enabled,default_price_xof)",
].join(",");

export async function loadLeasePageData() {
  const supabase = await createClient();

  // None of these datasets depends on another. Starting them together removes
  // the former buildings-first round trip from every lease-page navigation.
  const [buildingsRes, contracts, unitsRes, customersRes, payments, receivables] =
    await Promise.all([
      supabase
        .from("buildings")
        .select("id, code, display_name, project_id, project:projects(id, code, display_name)")
        .eq("is_active", true)
        .order("code"),
      fetchAllPages(
        (from, to) =>
          supabase
            .from("lease_contracts")
            .select(CONTRACT_FIELDS)
            .order("start_date", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
        "lease page contracts",
      ),
      supabase.from("units").select(UNIT_FIELDS).order("unit_no"),
      supabase.from("customers").select("id, name, phone, notes, is_blacklisted").order("name"),
      fetchAllPages(
        (from, to) =>
          supabase
            .from("payments")
            .select(PAYMENT_FIELDS)
            .in("source_type", LEASE_PAYMENT_TYPES)
            .order("payment_date", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
        "lease page payments",
      ),
      fetchAllPages(
        (from, to) =>
          supabase
            .from("receivables")
            .select(RECEIVABLE_FIELDS)
            .eq("source_type", "lease_contract")
            .order("due_date", { ascending: false })
            .order("id", { ascending: false })
            .range(from, to),
        "lease page receivables",
      ),
    ]);

  if (buildingsRes.error)
    throw new Error(`Failed to load lease buildings: ${buildingsRes.error.message}`);
  if (unitsRes.error) throw new Error(`Failed to load lease units: ${unitsRes.error.message}`);
  if (customersRes.error)
    throw new Error(`Failed to load lease customers: ${customersRes.error.message}`);

  const buildings: LeaseBuilding[] = (buildingsRes.data ?? []).map((building) => ({
    ...building,
    project: (Array.isArray(building.project) ? building.project[0] : building.project) ?? null,
  }));
  const activeBuildingIds = new Set(buildings.map((building) => building.id));
  const contractUnitIds = new Set(
    (contracts as unknown as Array<{ unit_id: string }>).map((contract) => contract.unit_id),
  );
  const rawUnits = (unitsRes.data ?? []) as unknown as Array<
    UnitRow & {
      unit_business_flags?: Array<{
        business_type: string;
        is_enabled: boolean;
        default_price_xof: number | null;
      }>;
    }
  >;
  const units = sortUnits(
    rawUnits
      .filter((unit) => activeBuildingIds.has(unit.building_id))
      .map((unit) =>
        unit.code === "SACSI7-STOREFRONT"
          ? {
              ...unit,
              unit_business_flags: [
                ...(unit.unit_business_flags ?? []),
                { business_type: "long_lease", is_enabled: true, default_price_xof: 1_200_000 },
              ],
            }
          : unit,
      )
      .filter(
        (unit) =>
          contractUnitIds.has(unit.id) ||
          (unit.unit_business_flags ?? []).some(
            (flag) => flag.business_type === "long_lease" && flag.is_enabled,
          ),
      ) as unknown as UnitRow[],
  );
  const unitBuildingIds = new Set(units.map((unit) => unit.building_id));
  const leaseBuildings = buildings.filter((building) => unitBuildingIds.has(building.id));

  return {
    buildings: leaseBuildings,
    contracts: contracts as unknown as LeaseContractRow[],
    units,
    customers: (customersRes.data ?? []) as unknown as CustomerRow[],
    payments: payments as unknown as PaymentRow[],
    receivables: receivables as unknown as ReceivableRow[],
  };
}
