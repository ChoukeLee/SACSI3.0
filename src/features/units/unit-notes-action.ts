"use server";

import { revalidatePath } from "next/cache";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function saveUnitNotes(input: {
  unitId: string;
  expectedNotes: string | null;
  notes: string;
}): Promise<
  | { status: "saved" | "conflict"; notes: string | null }
  | { status: "forbidden" | "invalid" | "unavailable" }
> {
  if (!input || typeof input.unitId !== "string" || !uuid.test(input.unitId) ||
      (input.expectedNotes !== null && typeof input.expectedNotes !== "string") ||
      typeof input.notes !== "string" || Array.from(input.notes.trim()).length > 4000)
    return { status: "invalid" };
  if (!hasPermission(await getCurrentUser(), "units:write")) return { status: "forbidden" };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("update_unit_notes_rpc", {
    p_unit_id: input.unitId,
    p_expected_notes: input.expectedNotes,
    p_notes: input.notes.trim() || null,
  });
  if (error?.code === "42501") return { status: "forbidden" };
  if (error?.code === "22023") return { status: "invalid" };
  if (error || (data?.status !== "saved" && data?.status !== "conflict") ||
      (data.notes !== null && typeof data.notes !== "string")) return { status: "unavailable" };
  if (data.status === "saved") {
    for (const prefix of ["", "/fr"]) {
      revalidatePath(`${prefix}/units`);
      revalidatePath(`${prefix}/units/${input.unitId}`);
    }
  }
  return { status: data.status, notes: data.notes };
}
