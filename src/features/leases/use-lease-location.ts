import { useEffect, useState, useMemo } from "react";
import type { Locale } from "@/lib/i18n";
import {
  ALL_BUILDINGS,
  groupLeaseBuildings,
  resolveBuildingScope,
  type LeaseBuilding,
} from "./project-scope";
import { isRetiredProject } from "@/lib/workbench-links";
import { resolveContractProjectLink } from "@/features/contracts/project-link";
import type { WorkspaceData } from "@/features/contracts/workspace-model";
import {
  defaultLeaseScope,
  leaseScopeStorageKey,
  LEASE_SCOPE_LEGACY_KEY,
  LEASE_SCOPE_LEGACY_CLAIM_KEY,
  serializeLeaseScope,
  type LeaseScopePreference,
} from "@/features/contracts/lease-scope-preference";

export function useLeaseLocation({
  buildings: sourceBuildings,
  initialProject,
  initialBuilding,
  initialWorkspace,
  scopePreference,
  locale,
  onLinkedScope,
}: {
  buildings: LeaseBuilding[];
  initialProject?: string;
  initialBuilding?: string;
  initialWorkspace?: WorkspaceData;
  scopePreference?: LeaseScopePreference;
  locale: Locale;
  onLinkedScope: () => void;
}) {
  const buildings = useMemo(
    () =>
      sourceBuildings.filter(
        (b) => !isRetiredProject(b.project?.code ?? "") && !isRetiredProject(b.project_id ?? ""),
      ),
    [sourceBuildings],
  );
  const projects = useMemo(() => groupLeaseBuildings(buildings), [buildings]);
  const requestedProjectId = resolveContractProjectLink(buildings, initialProject);
  const requestedBuildingId = initialBuilding
    ? buildings.find(
        (b) =>
          b.id === initialBuilding && (!requestedProjectId || b.project_id === requestedProjectId),
      )?.id
    : undefined;
  const scopeStorageKey = leaseScopeStorageKey(scopePreference?.cookieName);
  const [scope, setScope] = useState(() => {
    const initial = defaultLeaseScope(buildings);
    const serverScope = scopePreference && initialWorkspace ? initialWorkspace.query : undefined;
    const projectId = requestedProjectId ?? serverScope?.projectId ?? initial.projectId;
    return {
      projectId,
      buildings: {
        [projectId]: requestedProjectId
          ? (requestedBuildingId ?? ALL_BUILDINGS)
          : serverScope
            ? serverScope.buildingId || ALL_BUILDINGS
            : initial.buildingId || ALL_BUILDINGS,
      } as Record<string, string>,
    };
  });
  const [scopeLoaded, setScopeLoaded] = useState(false);
  useEffect(() => {
    let canReadLegacy = false;
    if (scopePreference?.cookieName) {
      try {
        let owner = localStorage.getItem(LEASE_SCOPE_LEGACY_CLAIM_KEY);
        if (!owner && localStorage.getItem(LEASE_SCOPE_LEGACY_KEY)) {
          owner = scopePreference.cookieName;
          localStorage.setItem(LEASE_SCOPE_LEGACY_CLAIM_KEY, owner);
        }
        canReadLegacy = owner === scopePreference.cookieName;
      } catch {
        /* Do not import a shared legacy preference if ownership cannot be established. */
      }
    }
    if (requestedProjectId) {
      setScope((current) => ({
        ...current,
        projectId: requestedProjectId,
        buildings: {
          ...current.buildings,
          [requestedProjectId]: requestedBuildingId ?? ALL_BUILDINGS,
        },
      }));
      onLinkedScope();
      setScopeLoaded(true);
      return;
    }
    const serverScope = scopePreference?.serverResolved ? initialWorkspace?.query : undefined;
    let restored: { projectId: string; buildings: Record<string, string> } | undefined;
    try {
      let raw = localStorage.getItem(scopeStorageKey);
      if (!raw && canReadLegacy) {
        raw = localStorage.getItem(LEASE_SCOPE_LEGACY_KEY);
      }
      const saved = JSON.parse(raw ?? "null");
      if (
        saved &&
        typeof saved.projectId === "string" &&
        saved.buildings &&
        typeof saved.buildings === "object" &&
        !Array.isArray(saved.buildings)
      ) {
        const remembered = Object.fromEntries(
          Object.entries(saved.buildings).filter(([, value]) => typeof value === "string"),
        ) as Record<string, string>;
        restored = { projectId: saved.projectId, buildings: remembered };
      }
    } catch {
      /* Storage is optional. */
    }
    if (serverScope) {
      setScope((current) => ({
        projectId: serverScope.projectId,
        buildings: {
          ...current.buildings,
          ...restored?.buildings,
          [serverScope.projectId]: serverScope.buildingId || ALL_BUILDINGS,
        },
      }));
    } else if (restored) setScope(restored);
    setScopeLoaded(true);
  }, [
    requestedProjectId,
    requestedBuildingId,
    scopeStorageKey,
    scopePreference?.cookieName,
    scopePreference?.serverResolved,
    initialWorkspace?.query.projectId,
    initialWorkspace?.query.buildingId,
    onLinkedScope,
  ]);
  useEffect(() => {
    if (scopeLoaded) {
      try {
        localStorage.setItem(scopeStorageKey, JSON.stringify(scope));
      } catch {
        /* Storage is optional. */
      }
    }
  }, [scope, scopeLoaded, scopeStorageKey]);
  const project = projects.find((p) => p.id === scope.projectId) ?? projects[0];
  const projectBuildings = project?.buildings ?? [];
  const activeBuildingId = resolveBuildingScope(
    projectBuildings,
    scope.buildings[project?.id ?? ""],
  );
  useEffect(() => {
    if (!scopeLoaded || !scopePreference?.cookieName || !project?.id || project.id === "unassigned")
      return;
    try {
      document.cookie = `${scopePreference.cookieName}=${serializeLeaseScope(project.id, activeBuildingId)}; Path=/; Max-Age=31536000; SameSite=Lax${location.protocol === "https:" ? "; Secure" : ""}`;
    } catch {
      /* A navigation preference is optional, never a prerequisite to business reads. */
    }
  }, [scopeLoaded, scopePreference?.cookieName, project?.id, activeBuildingId]);
  const scopeBuildingIds = useMemo(
    () =>
      new Set(
        projectBuildings
          .filter((b) => activeBuildingId === ALL_BUILDINGS || b.id === activeBuildingId)
          .map((b) => b.id),
      ),
    [projectBuildings, activeBuildingId],
  );
  const projectLabel = (p: typeof project) =>
    p?.code === "SACSI"
      ? locale === "zh"
        ? "公寓项目"
        : "Résidences SACSI"
      : p?.name || (locale === "zh" ? "未归属项目" : "Projet non affecté");
  const allBuildingsLabel = locale === "zh" ? "全部楼栋" : "Tous les bâtiments";
  const scopeLabel = `${projectLabel(project)} · ${activeBuildingId === ALL_BUILDINGS ? (locale === "zh" ? "全部楼栋合计" : "Tous les bâtiments") : (projectBuildings.find((b) => b.id === activeBuildingId)?.display_name ?? "")}`;
  return {
    project,
    projects,
    projectBuildings,
    activeBuildingId,
    scopeLoaded,
    scopeBuildingIds,
    projectLabel,
    scopeLabel,
    allBuildingsLabel,
    setScope,
    requestedProjectId,
    requestedBuildingId,
  };
}
