"use client";

import { useEffect, useState, useMemo, useRef, useCallback } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { buildWorkbenchRecordHref, safeWorkbenchReturnTo } from "@/lib/workbench-links";
import { buildLeaseCollectionHref } from "./lease-collection-links";
import { LeaseRentPeriodCorrection } from "./lease-rent-period-correction";
import { leaseRequestIdentity, clearLeaseRequestIdentity } from "./lease-request-identity";
import { Plus, LogOut, CalendarClock } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { leaseRentLabel } from "@/lib/native-money";
import { formatPropertyXof, propertyLeaseRentLabel } from "@/lib/property-money";
import { Button } from "@/components/ui/button";
import { RightDrawer, SegmentedControl, controlClass } from "@/components/ui/operational";
import { LeaseBrowseToolbar } from "./lease-browse-toolbar";
import { LeaseWorkbenchFrame } from "./lease-workbench-frame";
import type {
  LeaseContractRow,
  UnitRow,
  CustomerRow,
  PaymentRow,
  ReceivableRow,
} from "@/types/database";
import { printLeaseContract } from "@/features/print";
import {
  createLeaseContract,
  activateContract,
  processMoveOut,
  recordLeaseFinancialEntry,
} from "./actions";
import { ALL_BUILDINGS, type LeaseBuilding } from "./project-scope";
import { ContractListControls } from "@/features/contracts/contract-table";
import { LeaseWorkbenchTable } from "./lease-workbench-table";
import { LeaseWorkbenchInspector } from "./lease-workbench-inspector";
import { useLeaseWorkbenchPreview } from "./use-lease-workbench-preview";
import { LeaseRoomOverview, type LeaseBuildingFilter } from "./lease-room-overview";
import {
  buildLeaseRoomOverview,
  buildLeaseRecordOverview,
  type LeaseRoomOverviewRow,
} from "./lease-room-overview-model";
import styles from "./lease-workbench.module.css";
import { formatContractXof } from "@/features/contracts/contract-list-model";
import { useContractWorkspace } from "@/features/contracts/use-workspace";
import type { WorkspaceData } from "@/features/contracts/workspace-model";
import { workspaceQueryKey } from "@/features/contracts/workspace-model";
import { useContractPrinter } from "@/features/contracts/use-contract-printer";
import { type LeaseScopePreference } from "@/features/contracts/lease-scope-preference";
import type { LeaseUnitRow, AttentionTab, LeaseStatFilter } from "./lease-list-model";
import { useLeaseLocation } from "./use-lease-location";
import { useLeaseListData } from "./use-lease-list-data";
import { LeaseRoomHistory, LeaseAssetDetail } from "./lease-room-details";
import { LeaseCreatePanel, type LeaseCreation, type LeaseCreationSeed } from "./lease-create-panel";
import { LeaseMoveOutPanel, type LeaseSettlement } from "./lease-move-out-panel";
import { LeaseFinanceEntryPanel, type LeaseJournalEntry } from "./lease-finance-entry-panel";
import { LeaseInsightPanel, LeaseAttentionPanel } from "./lease-analysis-panels";
import { LeaseFloorMatrix } from "./lease-floor-matrix";

interface LeaseListProps {
  workspace?: WorkspaceData;
  workArea?: "sacsi" | "cimac";
  initialProject?: string;
  initialBuilding?: string;
  initialContract?: string;
  initialCustomer?: string;
  initialCustomerName?: string;
  returnTo?: string;
  browseViewerId?: string;
  scopePreference?: LeaseScopePreference;
  contracts: LeaseContractRow[];
  units: LeaseUnitRow[];
  customers: CustomerRow[];
  payments: PaymentRow[];
  receivables: ReceivableRow[];
  buildings: LeaseBuilding[];
  locale: Locale;
  canCreate?: boolean;
  canRecordFinance?: boolean;
  canCorrectRentPeriod?: boolean;
  canActivate?: boolean;
  canMoveOut?: boolean;
}
type PanelType = "new" | "financeEntry" | "moveout" | "attention" | "insight" | null;
export function LeaseList({
  workspace: initialWorkspace,
  workArea = "sacsi",
  initialProject,
  initialBuilding,
  initialContract,
  initialCustomer,
  initialCustomerName,
  returnTo,
  browseViewerId,
  scopePreference,
  contracts: initialContracts,
  units: initialUnits,
  customers: initialCustomers,
  payments: initialPayments,
  receivables: initialReceivables,
  buildings,
  locale,
  canCreate = true,
  canRecordFinance = true,
  canCorrectRentPeriod = false,
  canActivate = true,
  canMoveOut = true,
}: LeaseListProps) {
  const router = useRouter();
  const workspace = useContractWorkspace(initialWorkspace, workArea);
  const contracts = (workspace.data?.contracts ?? initialContracts) as LeaseContractRow[];
  const units = (workspace.data?.units ?? initialUnits) as LeaseUnitRow[];
  const customers = workspace.data?.customers ?? initialCustomers;
  const payments = workspace.data?.payments ?? initialPayments;
  const receivables = workspace.data?.receivables ?? initialReceivables;
  const t = dictionaries[locale].leases;
  const formatXof = (amount: number) =>
    workArea === "cimac" ? formatContractXof(amount, locale) : formatPropertyXof(amount, locale);
  const formatRent = (contract: LeaseContractRow) =>
    workArea === "cimac"
      ? leaseRentLabel(contract, locale)
      : propertyLeaseRentLabel(contract, locale);
  const [statusFilter, setStatusFilter] = useState<string>("current");
  const [contractView, setContractView] = useState<"table" | "rooms">(
    workArea === "sacsi" ? "rooms" : "table",
  );
  const [assetSelection, setAssetSelection] = useState<{ unitId: string; scope: string } | null>(
    null,
  );
  const [search, setSearch] = useState("");
  const [statFilter, setStatFilter] = useState<LeaseStatFilter | null>(null);
  const [panel, setPanel] = useState<PanelType>(null);
  useEffect(() => {
    if (
      workspace.enabled &&
      contractView === "table" &&
      panel !== "insight" &&
      panel !== "attention"
    )
      workspace.closeScope();
  }, [workspace.enabled, workspace.closeScope, contractView, panel]);
  const [detailSection, setDetailSection] = useState<"overview" | "finance">("overview");
  const [attentionTab, setAttentionTab] = useState<AttentionTab>("overdue");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [previewSelection, setPreviewSelection] = useState<{
    id: string;
    scope: string;
    page: WorkspaceData | undefined;
    contracts: LeaseContractRow[];
    version: number;
    outsidePage?: boolean;
  } | null>(null);
  const [linkedPreviewDismissed, setLinkedPreviewDismissed] = useState(false);
  const actionRequestRef = useRef(0);
  const initialCustomerRef = useRef(initialCustomer);
  initialCustomerRef.current = initialCustomer;
  const actionSelectionRef = useRef("");
  const safeReturnTo = safeWorkbenchReturnTo(returnTo);
  useEffect(() => {
    actionRequestRef.current += 1;
    setLinkedPreviewDismissed(false);
    setPreviewSelection(null);
  }, [initialProject, initialBuilding, initialContract, initialCustomer]);
  const previewVersion = useRef(0);
  const previewColumnRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [writeConfirmed, setWriteConfirmed] = useState(false);
  const [seed, setSeed] = useState<LeaseCreationSeed>({ unitId: "", customerId: "" });
  const financeRequestIdRef = useRef<string | null>(null);
  const lifecycleBusy = useRef(false);
  const financeBusy = useRef(false);
  const writePending = () => lifecycleBusy.current || financeBusy.current;
  const actionPermissionRef = useRef({ canRecordFinance, canActivate, canMoveOut });
  actionPermissionRef.current = { canRecordFinance, canActivate, canMoveOut };
  const closeLinkedPanel = useCallback(() => {
    setPanel(null);
    setSelectedId(null);
  }, []);
  const {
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
  } = useLeaseLocation({
    buildings,
    initialProject,
    initialBuilding,
    initialWorkspace,
    workArea,
    scopePreference,
    locale,
    onLinkedScope: closeLinkedPanel,
  });
  const [browseFilter, setBrowseFilter] = useState<LeaseBuildingFilter>("all");
  const focusBrowseLocation = useRef(false);
  const printer = useContractPrinter(
    workspace.query ? workspaceQueryKey(workspace.query) : `${project?.id}/${activeBuildingId}`,
    locale,
    initialWorkspace,
  );
  const closeScopePanel = () => {
    setLinkedPreviewDismissed(true);
    setPreviewSelection(null);
    setPanel(null);
    setSelectedId(null);
    setError("");
    setAssetSelection(null);
  };
  useEffect(() => {
    if (!workspace.enabled || !scopeLoaded) return;
    workspace.change({
      projectId: project?.id === "unassigned" ? "" : (project?.id ?? ""),
      buildingId: activeBuildingId === ALL_BUILDINGS ? "" : activeBuildingId,
      status: statusFilter,
      search,
      locale,
      page: 1,
    });
  }, [
    workspace.enabled,
    workspace.change,
    scopeLoaded,
    project?.id,
    activeBuildingId,
    statusFilter,
    search,
    locale,
  ]);
  const changeProject = (projectId: string) => {
    if (writePending()) return;
    setScope((current) => ({ ...current, projectId }));
    closeScopePanel();
  };
  const changeBuilding = (id: string) => {
    if (writePending()) return;
    if (project)
      setScope((current) => ({
        ...current,
        buildings: { ...current.buildings, [project.id]: id },
      }));
    closeScopePanel();
  };
  const changeBrowseLocation = (value: string) => {
    if (writePending()) return;
    const next = projects.find(
      (item) => value === `project:${item.id}` || item.buildings.some(({ id }) => id === value),
    );
    if (!next) return;
    setScope((current) => ({
      projectId: next.id,
      buildings: {
        ...current.buildings,
        [next.id]: value === `project:${next.id}` ? ALL_BUILDINGS : value,
      },
    }));
    closeScopePanel();
  };

  const todayStr = useMemo(() => new Date().toISOString().slice(0, 10), []);
  const roomScope = `${project?.id ?? ""}/${activeBuildingId}`;
  const roomContext = workspace.contextData;
  const roomContextReady =
    !workspace.enabled ||
    Boolean(
      roomContext &&
      Array.isArray(roomContext.roomReceivables) &&
      roomContext.query.projectId === (project?.id ?? "") &&
      roomContext.query.buildingId ===
        (activeBuildingId === ALL_BUILDINGS ? "" : activeBuildingId) &&
      roomContext.query.status === "all" &&
      !roomContext.query.search,
    );
  useEffect(() => {
    if (
      workArea !== "sacsi" ||
      contractView !== "rooms" ||
      !workspace.enabled ||
      !scopeLoaded ||
      !workspace.query ||
      workspace.query.projectId !== project?.id ||
      workspace.query.buildingId !== (activeBuildingId === ALL_BUILDINGS ? "" : activeBuildingId) ||
      roomContextReady ||
      workspace.roomContextLoading ||
      workspace.roomContextError
    )
      return;
    void workspace.ensureRoomContext().catch(() => undefined);
  }, [
    workArea,
    contractView,
    workspace.enabled,
    scopeLoaded,
    workspace.query?.projectId,
    workspace.query?.buildingId,
    project?.id,
    activeBuildingId,
    roomContextReady,
    workspace.roomContextLoading,
    workspace.roomContextError,
    workspace.ensureRoomContext,
  ]);
  const roomOverview = useMemo(() => {
    if (workspace.enabled && !roomContextReady) return { rooms: [], records: [] };
    const source = workspace.enabled ? roomContext : undefined;
    const allowed = new Set(
      projectBuildings
        .filter(
          (building) => activeBuildingId === ALL_BUILDINGS || building.id === activeBuildingId,
        )
        .map((building) => building.id),
    );
    const input = {
      units: (source?.units ?? initialUnits).filter((unit) => allowed.has(unit.building_id)),
      contracts: (source?.contracts ?? initialContracts) as LeaseContractRow[],
      customers: source?.customers ?? initialCustomers,
      buildings,
      today: source?.today ?? todayStr,
      summaries: source?.summaries,
      attentionDue: source?.attentionDue,
      receivables: source?.roomReceivables ?? (workspace.enabled ? undefined : initialReceivables),
    };
    return { rooms: buildLeaseRoomOverview(input), records: buildLeaseRecordOverview(input) };
  }, [
    workspace.enabled,
    roomContextReady,
    roomContext,
    initialUnits,
    initialContracts,
    initialCustomers,
    initialReceivables,
    buildings,
    projectBuildings,
    activeBuildingId,
    todayStr,
  ]);
  const roomOverviewRows = roomOverview.rooms;
  const leaseRecordRows = roomOverview.records;
  const selectedAssetRow =
    assetSelection?.scope === roomScope
      ? (roomOverviewRows.find((row) => row.unit.id === assetSelection.unitId) ?? null)
      : null;

  const data = useLeaseListData({
    contracts,
    customers,
    buildings,
    units,
    scopeBuildingIds,
    statusFilter,
    workspace,
    receivables,
    locale,
    workArea,
    todayStr,
    search,
    contractView,
  });
  const {
    buildings: buildingMap,
    filteredByBuilding,
    contractSummaryMap,
    searchedTableRows,
    filtered,
    dashboardStats,
    availableUnits,
  } = data;
  const previewScope = JSON.stringify([
    project?.id,
    activeBuildingId,
    statusFilter,
    search,
    workspace.query ? workspaceQueryKey(workspace.query) : null,
  ]);
  const linkedPreviewId =
    !linkedPreviewDismissed &&
    scopeLoaded &&
    requestedProjectId === project?.id &&
    workspace.query?.projectId === requestedProjectId &&
    workspace.query.buildingId === (requestedBuildingId ?? "") &&
    activeBuildingId === (requestedBuildingId ?? ALL_BUILDINGS) &&
    statusFilter === "current" &&
    !search &&
    initialContract &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(initialContract)
      ? initialContract
      : null;
  // Keep the selected identity through a fresh read's transient loading state.
  // It must change immediately when the user closes or selects another dossier.
  const operationTargetId =
    (contractView === "table" || workArea === "sacsi") && panel === null
      ? (linkedPreviewId ??
        (previewSelection?.scope === previewScope &&
        previewSelection.page === workspace.pageData &&
        previewSelection.contracts === initialContracts
          ? previewSelection.id
          : null))
      : null;
  actionSelectionRef.current = operationTargetId ? `${previewScope}/${operationTargetId}` : "";
  const previewId =
    !workspace.unavailable && panel === null && (contractView === "table" || workArea === "sacsi")
      ? (linkedPreviewId ??
        (previewSelection?.scope === previewScope &&
        previewSelection.page === workspace.pageData &&
        previewSelection.contracts === initialContracts &&
        (previewSelection.outsidePage ||
          searchedTableRows.some((row) => row.id === previewSelection.id))
          ? previewSelection.id
          : null))
      : null;
  const preview = useLeaseWorkbenchPreview(
    workspace.query,
    previewId,
    previewSelection?.version,
    workArea,
  );
  const previewContract = previewId
    ? workspace.enabled
      ? ((preview.data?.contracts.find((row) => row.id === previewId) as
          LeaseContractRow | undefined) ?? null)
      : (contracts.find((row) => row.id === previewId) ?? null)
    : null;
  const previewUnits = workspace.enabled ? preview.data?.units : units;
  const previewCustomers = workspace.enabled ? preview.data?.customers : customers;
  const previewUnit = previewUnits?.find((row) => row.id === previewContract?.unit_id) ?? null;
  const previewCustomer =
    previewCustomers?.find((row) => row.id === previewContract?.customer_id) ?? null;
  const previewRecordContext = leaseRecordRows.find((row) => row.id === previewId);
  const previewTitleUnit = previewUnit ?? previewRecordContext?.unit;
  const previewDrawerTitle = previewTitleUnit
    ? `${buildingMap.get(previewTitleUnit.building_id)?.display_name ?? "—"} · ${previewTitleUnit.unit_no}`
    : locale === "zh"
      ? "租赁资料"
      : "Dossier de location";
  const previewPayments = workspace.enabled ? (preview.data?.payments ?? []) : payments;
  const previewReceivables = workspace.enabled ? (preview.data?.receivables ?? []) : receivables;
  const selectPreview = (
    id: string,
    section: "overview" | "finance" = "overview",
    outsidePage = false,
  ) => {
    if (writePending()) return;
    actionRequestRef.current += 1;
    actionSelectionRef.current = `${previewScope}/${id}`;
    setLinkedPreviewDismissed(true);
    setDetailSection(section);
    if (workArea === "cimac") setContractView("table");
    setAssetSelection(null);
    setPanel(null);
    setSelectedId(null);
    setError("");
    if (id === previewId && preview.error) preview.retry();
    setPreviewSelection({
      id,
      scope: previewScope,
      page: workspace.pageData,
      contracts: initialContracts,
      version: ++previewVersion.current,
      outsidePage,
    });
    if (
      typeof window.matchMedia === "function" &&
      window.matchMedia("(max-width: 1279px)").matches
    ) {
      requestAnimationFrame(() => {
        const target = previewColumnRef.current;
        if (!target) return;
        target.focus({ preventScroll: true });
        target.scrollIntoView({
          block: "start",
          behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? "auto"
            : "smooth",
        });
      });
    }
  };
  const syncVisiblePreview = useCallback((ids: string[]) => {
    setPreviewSelection((current) =>
      current && !current.outsidePage && !ids.includes(current.id) ? null : current,
    );
  }, []);
  const closePreview = () => {
    if (writePending()) return;
    actionRequestRef.current += 1;
    actionSelectionRef.current = "";
    setLinkedPreviewDismissed(true);
    setPreviewSelection(null);
    setSelectedId(null);
    setAssetSelection(null);
  };
  const closeOperation = () => {
    if (writePending()) return;
    actionRequestRef.current += 1;
    setPanel(null);
    setSelectedId(null);
  };
  const selected =
    selectedId &&
    (!workspace.enabled ||
      (!workspace.unavailable && workspace.detailData?.contracts[0]?.id === selectedId))
      ? contracts.find((c) => c.id === selectedId)
      : null;
  const selectedUnit = selected ? units.find((u) => u.id === selected.unit_id) : null;
  const selectedCustomer = selected ? customers.find((c) => c.id === selected.customer_id) : null;
  const openNew = async (unitId?: string) => {
    if (!canCreate || writePending()) return;
    const request = ++actionRequestRef.current;
    const requestedCustomer = initialCustomer;
    setPreviewSelection(null);
    setAssetSelection(null);
    let creationCustomers = customers;
    let creationUnits = units;
    if (workspace.enabled) {
      try {
        const context = await workspace.ensure("context");
        creationCustomers = context.customers;
        creationUnits = context.units;
      } catch {
        return;
      }
    }
    if (request !== actionRequestRef.current || requestedCustomer !== initialCustomerRef.current)
      return;
    if (
      requestedCustomer &&
      !creationCustomers.some((customer) => customer.id === requestedCustomer)
    ) {
      setError(
        locale === "zh"
          ? "所选客户暂不可核验，请返回客户目录重新选择。未创建合同或收费。"
          : "Le client sélectionné n’est plus vérifiable. Revenez au répertoire. Aucun contrat ni frais créé.",
      );
      return;
    }
    setSeed({
      customerId: requestedCustomer ?? "",
      unitId: unitId && creationUnits.some((unit) => unit.id === unitId) ? unitId : "",
    });
    setError("");
    setPanel("new");
    setSelectedId(null);
  };
  const openDetail = (id: string, section: "overview" | "finance" = "overview") => {
    selectPreview(id, section, true);
  };
  const selectRoom = (row: LeaseRoomOverviewRow) => {
    if (writePending()) return;
    if (row.contract) openDetail(row.contract.id);
    else {
      closePreview();
      setPanel(null);
      setAssetSelection({ unitId: row.unit.id, scope: roomScope });
    }
  };
  const prepareOperation = async (
    id: string,
    permission: "canRecordFinance" | "canMoveOut" | "canActivate",
  ) => {
    const identity = `${previewScope}/${id}`;
    if (
      writePending() ||
      saving ||
      workspace.unavailable ||
      preview.loading ||
      preview.error ||
      previewContract?.id !== id ||
      actionSelectionRef.current !== identity ||
      !actionPermissionRef.current[permission]
    )
      return;
    const request = ++actionRequestRef.current;
    const current = () =>
      request === actionRequestRef.current &&
      actionSelectionRef.current === identity &&
      actionPermissionRef.current[permission] &&
      !writePending();
    let contract: LeaseContractRow | undefined;
    if (workspace.enabled) {
      try {
        const data = await workspace.ensure("detail", id);
        contract = data.contracts.find((row) => row.id === id) as LeaseContractRow | undefined;
      } catch {
        return;
      }
    } else contract = contracts.find((row) => row.id === id);
    if (!contract || !current()) return;
    setSelectedId(id);
    return { contract, current };
  };
  const openFinanceEntry = async (id: string) => {
    const prepared = await prepareOperation(id, "canRecordFinance");
    if (!prepared?.current()) return;
    financeRequestIdRef.current = null;
    setError("");
    setPanel("financeEntry");
  };
  const collectionHrefFor = (contract: LeaseContractRow, unit?: UnitRow | null) =>
    buildLeaseCollectionHref({
      contractId: contract.id,
      locale,
      workArea,
      returnTo: buildWorkbenchRecordHref({
        workspace: "leases",
        workArea,
        id: contract.id,
        locale,
        project: unit ? buildingMap.get(unit.building_id)?.project_id : project?.id,
        building: unit?.building_id,
        returnTo: safeReturnTo,
      }),
    });
  const openMoveOut = async (id: string) => {
    const prepared = await prepareOperation(id, "canMoveOut");
    if (!prepared?.current()) return;
    const { contract } = prepared;
    if (contract.status !== "active") {
      setError(
        locale === "zh"
          ? "合同状态已变化，请核对最新档案后办理。"
          : "Le statut du contrat a changé. Vérifiez le dossier actualisé.",
      );
      preview.retry();
      return;
    }
    setPanel("moveout");
    setError("");
  };

  const runLifecycle = async (
    operation: string,
    target: string,
    payload: unknown,
    submit: (
      requestId: string,
    ) => Promise<{ success: boolean; error?: string; rejected?: boolean }>,
    done: () => void,
  ) => {
    if (writePending() || workspace.unavailable) return;
    lifecycleBusy.current = true;
    setSaving(true);
    setError("");
    try {
      const requestId = await leaseRequestIdentity(operation, target, payload);
      const result = await submit(requestId);
      if (result.success || result.rejected) clearLeaseRequestIdentity(operation, target);
      if (result.success) {
        setWriteConfirmed(true);
        done();
        if (workspace.enabled) await workspace.refresh();
        else router.refresh();
      } else
        setError(
          (result.error ?? "操作失败") +
            (result.rejected ? "" : "；结果可能未知，请保留原内容重试。操作号：" + requestId),
        );
    } catch (error) {
      setError(error instanceof Error ? error.message : "结果未知，请保留原内容重试。");
    } finally {
      lifecycleBusy.current = false;
      setSaving(false);
    }
  };
  const handleCreate = async (payload: LeaseCreation) => {
    if (!canCreate) return;
    await runLifecycle(
      "create",
      payload.unitId,
      payload,
      (requestId) => createLeaseContract({ ...payload, requestId }),
      () => setPanel(null),
    );
  };
  const handleActivate = async (id: string) => {
    const prepared = await prepareOperation(id, "canActivate");
    if (!prepared?.current()) return;
    const { contract } = prepared;
    if (contract.status !== "draft") {
      setError(
        locale === "zh"
          ? "合同状态已变化，请核对最新档案后办理。"
          : "Le statut du contrat a changé. Vérifiez le dossier actualisé.",
      );
      preview.retry();
      return;
    }
    const payload = { contractId: id, expectedUpdatedAt: contract.updated_at };
    await runLifecycle(
      "activate",
      id,
      payload,
      (requestId) => activateContract(id, requestId, contract.updated_at),
      () => {},
    );
  };
  const handleMoveOut = async (fields: LeaseSettlement) => {
    if (!canMoveOut || !selected || selected.status !== "active") return;
    const payload = {
      contractId: selected.id,
      expectedUpdatedAt: selected.updated_at,
      ...fields,
    };
    await runLifecycle(
      "move_out",
      selected.id,
      payload,
      (requestId) => processMoveOut({ ...payload, requestId }),
      () => setPanel(null),
    );
  };
  const handleFinanceEntry = async (fields: LeaseJournalEntry) => {
    if (!canRecordFinance || writePending() || workspace.unavailable || !selected || !selectedId)
      return;
    financeBusy.current = true;
    setSaving(true);
    setError("");
    const requestId = financeRequestIdRef.current ?? crypto.randomUUID();
    financeRequestIdRef.current = requestId;
    try {
      const result = await recordLeaseFinancialEntry({
        contractId: selectedId,
        ...fields,
        requestId,
      });
      if (result.success) {
        setWriteConfirmed(true);
        financeRequestIdRef.current = null;
        setPanel(null);
        if (workspace.enabled) await workspace.refresh();
        else router.refresh();
      } else {
        setError(result.error ?? (locale === "zh" ? "操作失败。" : "Échec de l'opération."));
      }
    } catch {
      setError(
        locale === "zh"
          ? `结果未知，请保留本表单并使用原请求重试。操作号：${requestId}`
          : `Résultat inconnu. Conservez ce formulaire pour réessayer la même demande : ${requestId}`,
      );
    } finally {
      financeBusy.current = false;
      setSaving(false);
    }
  };

  const openInsight = async (key: LeaseStatFilter) => {
    if (writePending()) return;
    actionRequestRef.current += 1;
    setPreviewSelection(null);
    if (workspace.enabled) {
      try {
        await workspace.ensure("scope", undefined, true);
      } catch {
        return;
      }
    }
    setStatFilter(key);
    if (key === "dueSoon") setAttentionTab("upcoming");
    if (key === "overdue") setAttentionTab("overdue");
    setPanel("insight");
    setSelectedId(null);
  };
  const openCoverageReview = async () => {
    if (writePending()) return;
    actionRequestRef.current += 1;
    setPreviewSelection(null);
    if (workspace.enabled) {
      try {
        await workspace.ensure("scope", undefined, true);
      } catch {
        return;
      }
    }
    setAttentionTab("coverage");
    setPanel("attention");
    setSelectedId(null);
  };
  const changeView = async (value: "table" | "rooms") => {
    if (writePending()) return;
    actionRequestRef.current += 1;
    setLinkedPreviewDismissed(true);
    setPreviewSelection(null);
    setAssetSelection(null);
    setPanel(null);
    if (workArea === "sacsi") {
      setContractView(value);
      return;
    }
    if (workspace.enabled && value === "rooms") {
      try {
        await workspace.ensure("scope");
      } catch {
        return;
      }
    }
    setContractView(value);
  };
  const printById = (id: string) =>
    printer.print(
      async () => {
        if (workspace.enabled) {
          const data = await workspace.ensure("detail", id);
          return {
            contracts: data.contracts as LeaseContractRow[],
            units: data.units,
            customers: data.customers,
            receivables: data.receivables,
          };
        }
        return { contracts, units, customers, receivables };
      },
      (source, target) => {
        const contract = source.contracts.find((row) => row.id === id);
        if (!contract) throw new Error("ContractPrintUnavailable");
        printLeaseContract(
          {
            contract,
            unit: source.units.find((row) => row.id === contract.unit_id) ?? null,
            customer: source.customers.find((row) => row.id === contract.customer_id) ?? null,
            receivables: source.receivables.filter(
              (row) =>
                row.source_type === "lease_contract" &&
                row.source_id === id &&
                row.status !== "cancelled",
            ),
          },
          locale,
          target,
        );
      },
    );
  const statBlocks: Array<{
    key: LeaseStatFilter;
    label: string;
    value: string;
    dot: string;
    hint: string;
  }> = [
    {
      key: "active",
      label: locale === "zh" ? "生效合同" : "Actifs",
      value: String(dashboardStats.active),
      dot: "bg-accentGreen-500",
      hint: locale === "zh" ? "点击查看生效合同" : "Voir les contrats actifs",
    },
    {
      key: "rent",
      label: locale === "zh" ? "月租规模" : "Loyer/mois",
      value: formatXof(dashboardStats.rent),
      dot: "bg-accentBlue-500",
      hint: locale === "zh" ? "点击查看产生月租的合同" : "Voir les loyers actifs",
    },
    {
      key: "dueSoon",
      label: locale === "zh" ? "15天内跟进" : "Suivi sous 15j",
      value: String(dashboardStats.dueSoon),
      dot: dashboardStats.dueSoon > 0 ? "bg-accentAmber-500" : "bg-muted-foreground/40",
      hint: locale === "zh" ? "已建未结账单的到期跟进" : "Suivi des créances vérifiées ouvertes",
    },
    {
      key: "currentDue",
      label: locale === "zh" ? "已建应收未收" : "Créances restantes",
      value: dashboardStats.unknownAll ? "—" : formatXof(dashboardStats.currentDue),
      dot: "bg-accentPurple-500",
      hint: dashboardStats.unknownContracts
        ? `${dashboardStats.unknownContracts} ${locale === "zh" ? "份合同未建已核应收" : "contrats sans créance vérifiée"}`
        : locale === "zh"
          ? "不含合同估算、历史待核"
          : "Hors estimations et historique à vérifier",
    },
    {
      key: "overdue",
      label: locale === "zh" ? "逾期" : "En retard",
      value: dashboardStats.unknownAll ? "—" : formatXof(dashboardStats.overdue),
      dot: dashboardStats.overdue > 0 ? "bg-accentRed-500" : "bg-muted-foreground/40",
      hint: `${dashboardStats.overdueContracts}${locale === "zh" ? "份 · 已核应收" : " · créances vérifiées"}`,
    },
  ];

  const listToolbar = (
    <div className={styles.toolbar}>
      <div className={styles.listHeading}>
        <h2>
          {contractView === "table"
            ? locale === "zh"
              ? workArea === "sacsi"
                ? "租赁明细"
                : "合同列表"
              : "Liste des contrats"
            : locale === "zh"
              ? "楼层房源"
              : "Lots par étage"}
        </h2>
        <span className={styles.listCount}>
          {workspace.unavailable
            ? "—"
            : workspace.enabled
              ? `${workspace.pageData?.total ?? 0} / ${workspace.pageData?.scopeCount ?? 0}`
              : `${filtered.length} / ${filteredByBuilding.length}`}{" "}
          {locale === "zh" ? "份合同" : "contrats"}
        </span>
      </div>
      {workArea === "sacsi" ? (
        <label className={styles.recordSearch}>
          <span className="sr-only">
            {locale === "zh" ? "搜索租赁记录" : "Rechercher une location"}
          </span>
          <input
            type="search"
            value={search}
            placeholder={
              locale === "zh" ? "搜索房号、租客或记录编号" : "Lot, locataire ou référence"
            }
            onChange={(event) => {
              if (writePending()) return;
              actionRequestRef.current += 1;
              setLinkedPreviewDismissed(true);
              setPreviewSelection(null);
              setSearch(event.target.value);
            }}
          />
        </label>
      ) : (
        <ContractListControls
          locale={locale}
          query={search}
          onQueryChange={(value) => {
            if (writePending()) return;
            actionRequestRef.current += 1;
            setLinkedPreviewDismissed(true);
            setPreviewSelection(null);
            setSearch(value);
          }}
          view={contractView}
          onViewChange={changeView}
        />
      )}
      <div className={styles.statusRow}>
        <SegmentedControl
          value={statusFilter}
          onChange={(value) => {
            if (writePending()) return;
            actionRequestRef.current += 1;
            setLinkedPreviewDismissed(true);
            setPreviewSelection(null);
            setStatusFilter(value);
          }}
          ariaLabel={locale === "zh" ? "合同状态筛选" : "Filtre statut contrat"}
          items={["current", "all", "draft", "active", "terminated", "expired"].map((value) => ({
            value,
            label:
              value === "current"
                ? locale === "fr"
                  ? "En cours"
                  : "当前"
                : value === "all"
                  ? locale === "fr"
                    ? "Tous"
                    : "全部"
                  : t.contractStatus[value as keyof typeof t.contractStatus],
          }))}
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={workspace.unavailable}
            onClick={() => void openCoverageReview()}
          >
            <CalendarClock className="size-3.5" aria-hidden="true" />
            {locale === "zh" ? "覆盖核对" : "Vérifier la couverture"}
          </Button>
          <span className={styles.scopeCaption}>
            {workArea === "cimac"
              ? locale === "zh"
                ? "金额统一以 XOF 展示"
                : "Montants en XOF"
              : locale === "zh"
                ? "西法金额以万西法展示，其他币种保留原币"
                : "XOF par 10 000 ; autres devises conservées"}
          </span>
        </div>
      </div>
    </div>
  );

  const formProps = { locale, closeOperation, saving, error, setError };
  const analysisProps = { data, locale, formatXof, openDetail, onClose: () => setPanel(null) };
  return (
    <LeaseWorkbenchFrame
      locale={locale}
      workArea={workArea}
      action={
        <>
          {canCreate ? (
            <Button
              size="sm"
              variant={workArea === "sacsi" ? "outline" : "default"}
              className={
                workArea === "cimac" ? "bg-blue-600 text-white hover:bg-blue-700" : undefined
              }
              disabled={workspace.unavailable}
              onClick={() => {
                void openNew();
              }}
            >
              <Plus className="h-4 w-4" />
              {workArea === "sacsi"
                ? locale === "zh"
                  ? "登记租赁"
                  : "Enregistrer une location"
                : t.form.newContract}
            </Button>
          ) : null}
        </>
      }
    >
      {safeReturnTo && (
        <Link
          href={safeReturnTo}
          className="mb-3 inline-flex text-sm text-blue-700 hover:underline"
        >
          {locale === "zh" ? "← 返回来源工作台" : "← Revenir à l'espace précédent"}
        </Link>
      )}
      {initialCustomer && error && panel !== "new" ? (
        <p role="alert" className="mb-3 text-sm text-red-700">
          {error}
        </p>
      ) : null}
      {initialCustomer ? (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          {canCreate
            ? locale === "zh"
              ? "待建约客户："
              : "Client à contractualiser : "
            : locale === "zh"
              ? "已登记客户："
              : "Client enregistré : "}
          <strong className="font-medium text-foreground">
            {initialCustomerName || initialCustomer}
          </strong>
          {canCreate
            ? locale === "zh"
              ? workArea === "sacsi"
                ? " · 点击“登记租赁”填写房号与租赁资料；收款另行办理。"
                : " · 点击“新建合同”继续填写房号和条款；提交后才建立合同，收费另行办理。"
              : ` · Cliquez « ${t.form.newContract} » pour préciser le bien et les clauses. Le contrat est créé après soumission ; l’encaissement est distinct.`
            : locale === "zh"
              ? " · 当前账号没有建约权限，请交由租售账号或管理员继续。这里不会创建合同或收费。"
              : " · Ce compte ne peut pas créer de contrat. Confiez la suite au service location ou à un administrateur. Aucun contrat ni frais n’est créé ici."}
        </p>
      ) : null}
      {workArea === "sacsi" && browseViewerId ? (
        <LeaseBrowseToolbar
          locale={locale}
          category="apartment"
          location={
            projects.length > 1
              ? {
                  label: locale === "zh" ? "选择项目或楼栋" : "Choisir un projet ou un bâtiment",
                  value:
                    activeBuildingId === ALL_BUILDINGS && project
                      ? `project:${project.id}`
                      : activeBuildingId,
                  options: projects.flatMap((item) => [
                    {
                      value: `project:${item.id}`,
                      label: `${projectLabel(item)} · ${allBuildingsLabel}`,
                    },
                    ...item.buildings.map((building) => ({
                      value: building.id,
                      label: building.display_name || building.code,
                    })),
                  ]),
                  onChange: changeBrowseLocation,
                }
              : undefined
          }
        />
      ) : (
        <section
          className={styles.scopeRow}
          aria-label={locale === "zh" ? "项目与楼栋" : "Projet et bâtiment"}
        >
          <div className={styles.scopeFields}>
            {workArea !== "cimac" && (
              <nav
                className={styles.scopeProjects}
                aria-label={locale === "zh" ? "项目切换" : "Choix du projet"}
              >
                {projects.map((p) => (
                  <button
                    type="button"
                    key={p.id}
                    aria-pressed={project?.id === p.id}
                    onClick={() => changeProject(p.id)}
                  >
                    {projectLabel(p)}
                  </button>
                ))}
              </nav>
            )}
            <div className={styles.scopeBuildings}>
              <span className={styles.scopeLabel}>{locale === "zh" ? "楼栋" : "Bâtiment"}</span>
              <select
                aria-label={locale === "zh" ? "选择楼栋" : "Choisir un bâtiment"}
                className={`${controlClass} min-w-0 flex-1 sm:hidden`}
                value={activeBuildingId}
                onChange={(e) => changeBuilding(e.target.value)}
              >
                <option value={ALL_BUILDINGS}>{allBuildingsLabel}</option>
                {projectBuildings.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.display_name || b.code}
                  </option>
                ))}
              </select>
              <SegmentedControl
                value={activeBuildingId}
                onChange={changeBuilding}
                className="hidden min-w-0 sm:inline-flex"
                ariaLabel={locale === "zh" ? "楼栋切换" : "Choix du bâtiment"}
                items={[
                  {
                    value: ALL_BUILDINGS,
                    label: allBuildingsLabel,
                  },
                  ...projectBuildings.map((b) => ({
                    value: b.id,
                    label: b.display_name || b.code,
                  })),
                ]}
              />
            </div>
          </div>
          <p className={styles.scopeCaption}>{scopeLabel}</p>
        </section>
      )}

      {/* ── Summary stats ── */}
      {workArea === "cimac" && (
        <section
          className={styles.summaryStrip}
          aria-label={locale === "zh" ? "项目与楼栋经营摘要" : "Synthèse du périmètre"}
        >
          {statBlocks.map((b) => (
            <button
              type="button"
              key={b.key}
              className={styles.summaryItem}
              disabled={workspace.unavailable}
              aria-pressed={panel === "insight" && statFilter === b.key}
              onClick={() => {
                void openInsight(b.key);
              }}
            >
              <span className={styles.summaryLabel}>{b.label}</span>
              <span className={styles.summaryValue}>
                {workspace.unavailable ? "—" : b.value.replace(/\sXOF$/, "")}
                {b.value.endsWith("XOF") && !workspace.unavailable && (
                  <span className={styles.summaryUnit}> XOF</span>
                )}
              </span>
              <span className={styles.summaryHint}>
                {workspace.unavailable
                  ? locale === "zh"
                    ? "读取中或暂不可核验"
                    : "Lecture en cours ou indisponible"
                  : panel === "insight" && statFilter === b.key
                    ? locale === "zh"
                      ? "明细已打开"
                      : "Détail ouvert"
                    : b.hint}
              </span>
            </button>
          ))}
        </section>
      )}

      {printer.error && (
        <p role="alert" className="text-sm text-destructive">
          {printer.error}
        </p>
      )}
      {panel === null && error && !previewContract ? (
        <p
          role="alert"
          className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:border-amber-900 dark:bg-amber-950/25 dark:text-amber-300"
        >
          {error}
        </p>
      ) : null}
      {workArea === "sacsi" && writeConfirmed && (workspace.error || workspace.roomContextError) ? (
        <p role="status" className={styles.unavailable}>
          {locale === "zh"
            ? "上一笔操作已确认成功，请勿重复提交。这里只需重试读取最新数据。"
            : "La dernière opération est confirmée. Ne la soumettez pas de nouveau ; actualisez uniquement les données."}
        </p>
      ) : null}
      <div
        className={cn(
          styles.workspaceGrid,
          (contractView === "rooms" || workArea === "sacsi") && styles.roomsWorkspace,
        )}
      >
        <section
          className="min-w-0"
          aria-label={
            workArea === "sacsi"
              ? locale === "zh"
                ? "房源与租赁资料"
                : "Lots et locations"
              : locale === "zh"
                ? "合同查询区"
                : "Recherche de contrats"
          }
        >
          {workArea === "cimac" && (contractView === "rooms" || workspace.unavailable) && (
            <div className={styles.roomsToolbar}>{listToolbar}</div>
          )}
          {workspace.enabled && workArea === "cimac" && (
            <p className="sr-only">
              {locale === "zh"
                ? "汇总范围：当前项目与楼栋全部合同，不随搜索、状态或分页截断。"
                : "Synthèse : tous les contrats du projet et bâtiment, indépendante de la recherche, du statut et des pages."}
            </p>
          )}
          {workspace.unavailable && workArea === "cimac" && (
            <div role="status" className={styles.unavailable}>
              {workspace.error && writeConfirmed && (
                <p>
                  {locale === "zh"
                    ? "上一笔操作已确认成功，请勿重复提交。这里只需重试读取最新数据。"
                    : "La dernière opération est confirmée. Ne la soumettez pas de nouveau ; actualisez uniquement les données."}
                </p>
              )}
              {workspace.error
                ? locale === "zh"
                  ? "合同数据暂不可核验，未展示旧余额或办理动作。"
                  : "Données contractuelles indisponibles ; anciens soldes et actions masqués."
                : locale === "zh"
                  ? "正在读取合同数据…"
                  : "Lecture des contrats…"}
              {workspace.error && (
                <Button variant="outline" size="sm" onClick={workspace.retry}>
                  {locale === "zh" ? "重试" : "Réessayer"}
                </Button>
              )}
            </div>
          )}
          {workArea === "cimac" && !workspace.unavailable && contractView === "table" && (
            <LeaseWorkbenchTable
              workArea={workArea}
              toolbar={listToolbar}
              pagination={
                workspace.pagination
                  ? {
                      ...workspace.pagination,
                      onPageChange: (page) => {
                        if (writePending()) return;
                        actionRequestRef.current += 1;
                        setLinkedPreviewDismissed(true);
                        setPreviewSelection(null);
                        workspace.pagination?.onPageChange(page);
                      },
                      onSortChange: (key, direction) => {
                        if (writePending()) return;
                        actionRequestRef.current += 1;
                        setPreviewSelection(null);
                        workspace.pagination?.onSortChange(key, direction);
                      },
                    }
                  : undefined
              }
              rows={searchedTableRows}
              selectedId={previewId}
              onSelect={selectPreview}
              onVisibleIdsChange={syncVisiblePreview}
              locale={locale}
              amountLabel={locale === "zh" ? "月租金" : "Loyer mensuel"}
              periodLabel={locale === "zh" ? "合同期限 / 缴费" : "Période / paiement"}
              onOpen={openDetail}
              onFinance={(id) => openDetail(id, "finance")}
              onPrint={printById}
            />
          )}

          {workArea === "sacsi" && contractView === "rooms" ? (
            <LeaseRoomOverview
              key={roomScope}
              rows={roomOverviewRows}
              records={leaseRecordRows}
              buildingBrowse={
                browseViewerId
                  ? {
                      locations: projectBuildings,
                      selectedId: activeBuildingId === ALL_BUILDINGS ? null : activeBuildingId,
                      filter: browseFilter,
                      onFilterChange: setBrowseFilter,
                      focusOnNavigation: focusBrowseLocation,
                      onSelect: (id) => {
                        if (writePending()) return;
                        focusBrowseLocation.current = true;
                        changeBuilding(id ?? ALL_BUILDINGS);
                      },
                    }
                  : undefined
              }
              locale={locale}
              loading={
                workspace.enabled &&
                (!roomContextReady || workspace.roomContextLoading) &&
                !workspace.roomContextError &&
                !workspace.error
              }
              error={workspace.enabled && (workspace.roomContextError || workspace.error)}
              selectedUnitId={
                selectedAssetRow?.unit.id ??
                (previewId
                  ? roomOverviewRows.find((row) => row.contract?.id === previewId)?.unit.id
                  : null)
              }
              disabled={saving}
              onSelectUnit={selectRoom}
              onSelectRecord={(row) => openDetail(row.id)}
              onRetry={() => {
                if (workspace.error) workspace.retry();
                else void workspace.ensureRoomContext().catch(() => undefined);
              }}
            />
          ) : null}
          {/* ── Existing CIMAC contract matrix ── */}
          {workArea === "cimac" && !workspace.unavailable && contractView === "rooms" && (
            <LeaseFloorMatrix
              data={data}
              activeBuildingId={activeBuildingId}
              remote={workspace.enabled}
              accruals={workspace.data?.accruals}
              todayStr={todayStr}
              locale={locale}
              openDetail={openDetail}
              printById={printById}
              formatXof={formatXof}
            />
          )}

          {workArea === "cimac" && (
            <p className={styles.summaryExplanation}>
              {locale === "zh"
                ? "上方摘要覆盖当前项目与楼栋的全部合同，不随搜索、状态或分页截断。月租规模不是实收；15 天内跟进仅含明确未结账单，不等于合同到期。覆盖待确认另行核对，不推算为应缴。"
                : "La synthèse couvre tous les contrats du périmètre, sans limitation de recherche, statut ou page. Le loyer mensuel n’est pas un encaissement ; le suivi sous 15 jours porte sur les créances ouvertes vérifiées, pas sur les fins de bail. La couverture à confirmer est vérifiée séparément, sans dette présumée."}
            </p>
          )}
        </section>
        {((workArea === "cimac" && contractView === "table") ||
          (workArea === "sacsi" && previewId)) && (
          <LeasePreviewSurface
            overlay={workArea === "sacsi"}
            title={previewDrawerTitle}
            onClose={closePreview}
            previewRef={previewColumnRef}
          >
            <LeaseWorkbenchInspector
              workArea={workArea}
              projectCode={buildingMap.get(previewUnit?.building_id ?? "")?.project?.code}
              embedded={workArea === "sacsi"}
              contract={previewContract}
              unit={previewUnit}
              customer={previewCustomer}
              buildingLabel={buildingMap.get(previewUnit?.building_id ?? "")?.display_name}
              summary={
                previewId
                  ? workspace.enabled
                    ? preview.data?.summaries[previewId]
                    : contractSummaryMap.get(previewId)
                  : null
              }
              payments={previewPayments}
              receiptLedger={workspace.enabled ? preview.data?.leaseReceiptLedger : undefined}
              receivables={previewReceivables}
              locale={locale}
              today={workspace.pageData?.today ?? todayStr}
              loading={Boolean(previewId && preview.loading)}
              error={Boolean(previewId && preview.error)}
              initialSection={detailSection}
              busy={saving}
              operationError={error}
              actions={
                previewContract ? (
                  <>
                    {canRecordFinance ? (
                      <Button
                        variant="outline"
                        onClick={() => openFinanceEntry(previewContract.id)}
                        disabled={saving}
                      >
                        <Plus aria-hidden="true" />
                        {workArea === "sacsi"
                          ? locale === "zh"
                            ? "登记押金/其他收支"
                            : "Saisir dépôt / autres écritures"
                          : locale === "zh"
                            ? "押金 / 其他收支"
                            : "Dépôt / autres écritures"}
                      </Button>
                    ) : null}
                    {canActivate && previewContract.status === "draft" ? (
                      <Button onClick={() => handleActivate(previewContract.id)} disabled={saving}>
                        {saving ? "..." : t.form.activateContract}
                      </Button>
                    ) : null}
                    {canMoveOut && previewContract.status === "active" ? (
                      <Button
                        variant="outline"
                        onClick={() => openMoveOut(previewContract.id)}
                        disabled={saving}
                      >
                        <LogOut aria-hidden="true" />
                        {t.settlement.moveOut}
                      </Button>
                    ) : null}
                  </>
                ) : null
              }
              financeTools={
                canCorrectRentPeriod && previewContract ? (
                  <LeaseRentPeriodCorrection
                    key={previewContract.id}
                    contractId={previewContract.id}
                    locale={locale}
                    onSaved={() => {
                      preview.retry();
                      if (workspace.enabled) void workspace.refresh();
                      else router.refresh();
                    }}
                  />
                ) : null
              }
              historyContent={
                workArea === "sacsi" &&
                previewContract &&
                roomContextReady &&
                !workspace.roomContextLoading &&
                !workspace.roomContextError &&
                !preview.error &&
                !preview.loading ? (
                  <LeaseRoomHistory
                    locale={locale}
                    leaseRecordRows={leaseRecordRows}
                    unitId={previewContract.unit_id}
                    previewId={previewId}
                    saving={saving}
                    openDetail={openDetail}
                  />
                ) : null
              }
              onPrint={() => {
                if (previewId) void printById(previewId);
              }}
              collectionHref={
                canRecordFinance && previewContract?.status === "active"
                  ? collectionHrefFor(previewContract, previewUnit)
                  : undefined
              }
              onClose={closePreview}
            />

            {previewId && preview.error && (
              <Button
                className={styles.previewRetry}
                variant="outline"
                size="sm"
                onClick={preview.retry}
              >
                {locale === "zh" ? "重试预览" : "Réessayer l'aperçu"}
              </Button>
            )}
          </LeasePreviewSurface>
        )}
      </div>

      {workArea === "sacsi" && selectedAssetRow && panel === null && !workspace.unavailable ? (
        <LeaseAssetDetail
          selectedAssetRow={selectedAssetRow}
          customers={customers}
          locale={locale}
          openNew={openNew}
          onClose={() => setAssetSelection(null)}
          openDetail={openDetail}
          canCreate={
            canCreate && availableUnits.some((unit) => unit.id === selectedAssetRow.unit.id)
          }
          formatRent={formatRent}
        />
      ) : null}
      {!workspace.unavailable && panel === "insight" && statFilter && (
        <LeaseInsightPanel {...analysisProps} statFilter={statFilter} />
      )}
      {!workspace.unavailable && panel === "attention" && (
        <LeaseAttentionPanel
          {...analysisProps}
          attentionTab={attentionTab}
          setAttentionTab={setAttentionTab}
        />
      )}
      {!workspace.unavailable && panel === "new" && (
        <LeaseCreatePanel
          {...formProps}
          seed={seed}
          availableUnits={availableUnits}
          customers={customers}
          buildingMap={buildingMap}
          workArea={workArea}
          canRecordFinance={canRecordFinance}
          submit={handleCreate}
        />
      )}
      {canRecordFinance && panel === "financeEntry" && selected && (
        <LeaseFinanceEntryPanel
          key={selected.id}
          {...formProps}
          selected={selected}
          selectedUnit={selectedUnit}
          selectedCustomer={selectedCustomer}
          buildingMap={buildingMap}
          formatXof={formatXof}
          submit={handleFinanceEntry}
        />
      )}
      {panel === "moveout" && selected && (
        <LeaseMoveOutPanel key={selected.id} {...formProps} submit={handleMoveOut} />
      )}
    </LeaseWorkbenchFrame>
  );
}
function LeasePreviewSurface({
  overlay,
  title,
  onClose,
  previewRef,
  children,
}: {
  overlay: boolean;
  title: string;
  onClose: () => void;
  previewRef: React.RefObject<HTMLDivElement | null>;
  children: React.ReactNode;
}) {
  if (overlay)
    return (
      <RightDrawer open width="wide" title={title} onClose={onClose}>
        <div ref={previewRef} tabIndex={-1}>
          {children}
        </div>
      </RightDrawer>
    );
  return (
    <div className={styles.inspectorColumn} ref={previewRef} tabIndex={-1}>
      {children}
    </div>
  );
}
