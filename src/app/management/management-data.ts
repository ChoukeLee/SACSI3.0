import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { ProjectRow } from "@/types/database";

export const getProjects = cache(async () => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    // Restrictive project RLS applies can_access_project(id) to this session.
    // This is the only context the rental homepage needs before streaming.
    .select("id, code, allows_sale")
    .eq("is_active", true)
    .order("code");
  if (error) throw new Error(`Failed to load projects: ${error.message}`);
  return (data ?? []) as Pick<ProjectRow, "id" | "code" | "allows_sale">[];
});

export const getBuildings = cache(async () => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("buildings")
    .select("id, project_id, display_name, is_active, code, construction_status")
    .eq("is_active", true)
    .order("code");
  if (error) throw new Error(`Failed to load buildings: ${error.message}`);
  return data ?? [];
});
