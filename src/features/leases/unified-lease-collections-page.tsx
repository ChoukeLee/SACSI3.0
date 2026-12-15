import "server-only";

import { cache } from "react";
import { unstable_rethrow } from "next/navigation";
import { fetchAssetOperations } from "@/features/asset-operations/asset-operations-server";
import { buildOperatingAssetDirectory } from "@/features/asset-operations/operating-asset-directory-model";
import { projectOperatingLeaseGroups } from "@/features/asset-operations/operating-lease-groups-server";
import { parseWorkspaceQuery, WorkspaceReadError } from "@/features/contracts/workspace-model";
import { readWorkspace } from "@/features/contracts/workspace-service";
import { getCurrentUser, hasPermission } from "@/lib/auth";
import type { Locale } from "@/lib/i18n";
import { createClient } from "@/lib/supabase/server";
import type { LeaseContractRow } from "@/types/database";
import {
  buildLeaseRecordOverview,
  buildLeaseRoomOverview,
  type LeaseRoomOverviewInput,
} from "./lease-room-overview-model";
import {
  buildApartmentCollectionRows,
  buildOperatingCollectionRows,
  type CollectionCategory,
} from "./unified-lease-collections-model";
import { UnifiedLeaseCollections } from "./unified-lease-collections";

interface CollectionRequest {
  locale: Locale;
  project?: string;
  viewerId?: string;
}

// Both sources must match the same RLS-visible SACSI project and real viewer.
// A caller's URL parameter alone cannot grant permission to the asset source.
const resolveCollectionProject = cache(
  async (project: string | undefined, viewerId: string | undefined) => {
    const user = await getCurrentUser();
    if (!user || !hasPermission(user, "leases:read") || (viewerId && viewerId !== user.id))
      throw new WorkspaceReadError(403);
    const client = await createClient();
    const { data, error } = await client
      .from("projects")
      .select("id")
      .eq("code", "SACSI")
      .eq("is_active", true)
      .single();
    const id: unknown = data?.id;
    if (
      error ||
      typeof id !== "string" ||
      !id ||
      (project && project.toUpperCase() !== "SACSI" && project.toLowerCase() !== id.toLowerCase())
    )
      throw new WorkspaceReadError(403);
    return { projectId: id, viewerId: user.id };
  },
);

type CollectionScope = Awaited<ReturnType<typeof resolveCollectionProject>>;

// Use the memoized scope object as the key, keeping the verified viewer in
// the identity of this read even if two users select the same project.
const readApartmentInput = cache(
  async (locale: Locale, scope: CollectionScope): Promise<LeaseRoomOverviewInput> => {
    const client = await createClient();
    const query = parseWorkspaceQuery({ projectId: scope.projectId, locale, status: "all" });
    const workspace = await readWorkspace(
      client,
      "lease",
      query,
      "context",
      undefined,
      "sacsi",
      true,
    );
    if (!workspace.roomReceivables) throw new WorkspaceReadError();
    return {
      units: workspace.units,
      contracts: workspace.contracts as LeaseContractRow[],
      customers: workspace.customers,
      buildings: workspace.buildings,
      today: workspace.today,
      summaries: workspace.summaries,
      attentionDue: workspace.attentionDue,
      receivables: workspace.roomReceivables,
    };
  },
);

/** Asset search only needs room rows, never the second full historical projection. */
export async function loadApartmentLeaseOverview({ locale, project, viewerId }: CollectionRequest) {
  try {
    const scope = await resolveCollectionProject(project, viewerId);
    const input = await readApartmentInput(locale, scope);
    return { rows: buildLeaseRoomOverview(input), unavailable: false };
  } catch (error) {
    unstable_rethrow(error);
    return { rows: [], unavailable: true };
  }
}

export async function loadUnifiedLeaseCollections({
  locale,
  project,
  viewerId,
}: CollectionRequest) {
  let scope: CollectionScope;
  const fallbackDay = new Date().toISOString().slice(0, 10);
  try {
    scope = await resolveCollectionProject(project, viewerId);
  } catch (error) {
    unstable_rethrow(error);
    return {
      today: fallbackDay,
      rows: [],
      unavailable: { apartments: true, operatingAssets: true },
    };
  }
  const { projectId } = scope;
  const [apartments, operating] = await Promise.allSettled([
    readApartmentInput(locale, scope).then((input) => ({
      today: input.today,
      // buildLeaseRecordOverview already derives the current room state.
      rows: buildApartmentCollectionRows(buildLeaseRecordOverview(input), locale),
    })),
    fetchAssetOperations({ projectId, includeLeaseEvidence: true }),
  ]);
  if (apartments.status === "rejected") unstable_rethrow(apartments.reason);
  if (operating.status === "rejected") unstable_rethrow(operating.reason);
  const apartment = apartments.status === "fulfilled" ? apartments.value : null;
  const source = operating.status === "fulfilled" ? operating.value : null;
  const today = apartment?.today ?? fallbackDay;
  let operatingRows: ReturnType<typeof buildOperatingCollectionRows> | undefined;
  if (source?.projectId === projectId) {
    try {
      const directory = buildOperatingAssetDirectory(source, {
        sacsiProjectId: projectId,
        applyExcelConfirmation: true,
        today,
        leaseEvidence: source.leaseEvidence,
      });
      operatingRows = buildOperatingCollectionRows(
        projectOperatingLeaseGroups(directory, today).data,
        today,
        locale,
      );
    } catch (error) {
      // Invalid operating evidence cannot discard available apartment follow-ups.
      unstable_rethrow(error);
    }
  }
  return {
    today,
    rows: [...(apartment?.rows ?? []), ...(operatingRows ?? [])],
    unavailable: { apartments: !apartment, operatingAssets: !operatingRows },
  };
}

export async function UnifiedLeaseCollectionsPage({
  locale,
  project,
  viewerId,
  initialCategory = "all",
}: {
  locale: Locale;
  project?: string;
  viewerId?: string;
  initialCategory?: CollectionCategory;
}) {
  const data = await loadUnifiedLeaseCollections({ locale, project, viewerId });
  return (
    <UnifiedLeaseCollections
      key={initialCategory}
      rows={data.rows}
      locale={locale}
      initialCategory={initialCategory}
      unavailable={data.unavailable}
    />
  );
}
