import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";

type Client = Pick<SupabaseClient, "from">;
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Resolve through the caller's RLS client. Missing scope must not expand to every project. */
export async function readSacsiFinanceProject(client: Client): Promise<string | null> {
  const { data, error } = await client
    .from("projects")
    .select("id,code,is_active")
    .eq("code", "SACSI")
    .eq("is_active", true)
    .maybeSingle();
  if (error) throw new Error("Finance project unavailable");
  return data?.is_active === true && data.code === "SACSI" && uuid.test(data.id) ? data.id : null;
}

export const financeBuildingColumns = "id,project_id,project:projects!inner(id,code,is_active)";

export function isSacsiFinanceBuilding(building: Record<string, unknown>) {
  const project = building.project;
  return (
    !!project &&
    typeof project === "object" &&
    !Array.isArray(project) &&
    "id" in project &&
    typeof project.id === "string" &&
    uuid.test(project.id) &&
    project.id === building.project_id &&
    "code" in project &&
    project.code === "SACSI" &&
    "is_active" in project &&
    project.is_active === true
  );
}

export async function canAccessFinanceBuilding(
  client: Client,
  buildingId: string | null | undefined,
) {
  if (!buildingId || !uuid.test(buildingId)) return false;
  const { data, error } = await client
    .from("buildings")
    .select(financeBuildingColumns)
    .eq("id", buildingId)
    .maybeSingle();
  if (error) throw new Error("Finance building unavailable");
  return !!data && data.id === buildingId.toLowerCase() && isSacsiFinanceBuilding(data);
}

/** Use the same explicit unit/building pair as the atomic RPC, never a selected UI project alone. */
export async function canPostFinanceEntry(
  client: Client,
  { buildingId, unitId, paymentId }: { buildingId?: string; unitId?: string; paymentId?: string },
) {
  if (!unitId) return !paymentId && canAccessFinanceBuilding(client, buildingId);
  if (!uuid.test(unitId)) return false;
  const { data: unit, error } = await client
    .from("units")
    .select("id,building_id")
    .eq("id", unitId)
    .maybeSingle();
  if (error) throw new Error("Finance unit unavailable");
  if (
    !unit ||
    unit.id !== unitId.toLowerCase() ||
    (buildingId && buildingId.toLowerCase() !== unit.building_id) ||
    !(await canAccessFinanceBuilding(client, unit.building_id))
  )
    return false;
  if (!paymentId) return true;
  if (!uuid.test(paymentId)) return false;
  const { data: payment, error: paymentError } = await client
    .from("payments")
    .select("id,unit_id,source_type")
    .eq("id", paymentId)
    .maybeSingle();
  if (paymentError) throw new Error("Finance payment unavailable");
  return (
    !!payment &&
    payment.id === paymentId.toLowerCase() &&
    payment.unit_id === unit.id &&
    typeof payment.source_type === "string" &&
    !payment.source_type.startsWith("cimac_")
  );
}
