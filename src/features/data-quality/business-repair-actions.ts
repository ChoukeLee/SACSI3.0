"use server";

import { revalidatePath } from "next/cache";
import { requireRole } from "@/lib/auth";
import { getSetting } from "@/lib/settings";
import { createClient } from "@/lib/supabase/server";
import { fetchAllPages } from "@/lib/supabase/fetch-all";
import type { UnitStatus } from "@/types/domain";

export type BusinessRepairAction =
  "sync_daily_finance" | "set_unit_status" | "create_cleaning_task" | "undo_check_in";
export type RoomChoice = {
  id: string;
  building_id: string;
  unit_no: string;
  status: UnitStatus;
  updated_at: string;
  building: { code: string; display_name: string | null };
};
export type OrderChoice = {
  id: string;
  unit_id: string;
  check_in: string;
  check_out: string | null;
  actual_check_out: string | null;
  status: string;
  updated_at: string;
};
export interface BusinessRepairInput {
  requestId: string;
  action: BusinessRepairAction;
  unit: RoomChoice;
  booking?: OrderChoice;
  targetStatus?: UnitStatus;
  note?: string;
}

export async function lookupRepairRooms(number: string) {
  await requireRole("admin");
  if (!number.trim() || number.trim().length > 80) return [];
  const db = await createClient();
  return fetchAllPages<RoomChoice>(
    (from, to) =>
      db
        .from("units")
        .select(
          "id,unit_no,building_id,status,updated_at,building:buildings!inner(code,display_name,project:projects!inner(code))",
          { count: "exact" },
        )
        .eq("unit_no", number.trim())
        .eq("building.project.code", "SACSI")
        .order("building_id")
        .order("id")
        .range(from, to)
        .overrideTypes<RoomChoice[], { merge: false }>(),
    "repair rooms",
  );
}
export async function lookupRepairOrders(unitId: string) {
  await requireRole("admin");
  const db = await createClient();
  return fetchAllPages<OrderChoice>(
    (from, to) =>
      db
        .from("daily_bookings")
        .select("id,unit_id,status,check_in,check_out,actual_check_out,updated_at", {
          count: "exact",
        })
        .eq("unit_id", unitId)
        .neq("status", "cancelled")
        .order("check_in", { ascending: false })
        .order("id")
        .range(from, to)
        .overrideTypes<OrderChoice[], { merge: false }>(),
    "repair orders",
  );
}

export async function runBusinessRepair(input: BusinessRepairInput) {
  await requireRole("admin");
  const db = await createClient();
  const { unit, booking, action, requestId } = input;
  const target =
    action === "undo_check_in"
      ? await getSetting<UnitStatus>("undo_checkin_target_status", "reserved")
      : input.targetStatus;
  const { data, error } = await db.rpc("sacsi_admin_repair_rpc", {
    p_request_id: requestId,
    p_input: {
      action,
      buildingId: unit.building_id,
      unitId: unit.id,
      unitVersion: unit.updated_at,
      unitStatus: unit.status,
      bookingId: booking?.id,
      bookingVersion: booking?.updated_at,
      bookingStatus: booking?.status,
      targetStatus: target,
      note: input.note?.trim() || undefined,
    },
  });
  if (error || data?.success !== true) {
    if (error && ["P0001", "P0002", "42501", "23505", "23514", "22P02"].includes(error.code))
      return {
        state: "rejected" as const,
        reason: error.message === "repairChanged" ? "changed" : "conflict",
      };
    return { state: "unknown" as const };
  }
  revalidateAll();
  return { state: "success" as const };
}

function revalidateAll() {
  revalidatePath("/");
  revalidatePath("/fr");
  revalidatePath("/daily-rentals");
  revalidatePath("/fr/daily-rentals");
  revalidatePath("/data-quality");
  revalidatePath("/fr/data-quality");
  revalidatePath("/finance");
  revalidatePath("/fr/finance");
  revalidatePath("/settings/audit-logs");
  revalidatePath("/fr/settings/audit-logs");
}
