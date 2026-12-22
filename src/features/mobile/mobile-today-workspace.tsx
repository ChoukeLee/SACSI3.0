"use client";

import { useState, useMemo, useCallback, useEffect } from "react";
import { useRouter } from "next/navigation";
import { BedDouble, Building2, CalendarDays, RefreshCw } from "lucide-react";
import type { Locale } from "@/lib/i18n";
import { dictionaries } from "@/lib/i18n";
import type { DailyBookingRow, UnitRow, CustomerRow, PaymentRow } from "@/types/database";
import type { UnitStatus } from "@/types/domain";
import { MobileStatsBar } from "./mobile-stats-bar";
import { MobileRoomCard } from "./mobile-room-card";
import { MobileRoomDrawer } from "./mobile-room-drawer";
import { ConfirmDialog } from "./confirm-dialog";
import {
  computeRoomStates,
  getOccupiedRooms,
  getTodayCheckouts,
  getReservedRooms,
  getCleaningRooms,
  type RoomState,
  type RoomDisplayStatus,
} from "./room-state";
import { checkOut, completeCleaning } from "@/features/daily-rentals/actions";
import { useOptimisticOperation } from "@/hooks/use-optimistic-operation";
import { notifyDailyDataChanged } from "@/features/daily-rentals/daily-read-invalidation";
import { businessDate } from "@/features/daily-rentals/receipt-analysis-query";
import { formatDailyRentalError } from "@/features/daily-rentals/booking-presentation";

interface MobileTodayWorkspaceProps {
  suspended?: boolean;
  dailyUnits: UnitRow[];
  bookings: DailyBookingRow[];
  customers: CustomerRow[];
  payments: PaymentRow[];
  cleaningTasks: {
    id: string;
    unit_id: string;
    daily_booking_id: string | null;
    is_completed: boolean;
  }[];
  locale: Locale;
  buildingName?: string;
  readOnly?: boolean;
}

export function MobileTodayWorkspace({
  suspended = false,
  dailyUnits,
  bookings,
  customers,
  payments,
  cleaningTasks,
  locale,
  buildingName = "SACSI11",
  readOnly = false,
}: MobileTodayWorkspaceProps) {
  const t = dictionaries[locale].mobile;
  const router = useRouter();
  const todayStr = businessDate();
  const [optimisticCompletedCleaningIds, setOptimisticCompletedCleaningIds] = useState<Set<string>>(
    () => new Set(),
  );
  const [optimisticUnitStatuses, setOptimisticUnitStatuses] = useState<Map<string, UnitStatus>>(
    () => new Map(),
  );

  const visibleDailyUnits = useMemo(() => {
    if (optimisticUnitStatuses.size === 0) return dailyUnits;
    return dailyUnits.map((unit) => {
      const status = optimisticUnitStatuses.get(unit.id);
      return status ? { ...unit, status } : unit;
    });
  }, [dailyUnits, optimisticUnitStatuses]);

  const visibleCleaningTasks = useMemo(() => {
    if (optimisticCompletedCleaningIds.size === 0) return cleaningTasks;
    return cleaningTasks.map((task) =>
      optimisticCompletedCleaningIds.has(task.id) ? { ...task, is_completed: true } : task,
    );
  }, [cleaningTasks, optimisticCompletedCleaningIds]);

  useEffect(() => {
    setOptimisticCompletedCleaningIds((prev) => {
      if (prev.size === 0) return prev;
      const next = new Set(prev);
      for (const task of cleaningTasks) {
        if (task.is_completed) next.delete(task.id);
      }
      return next.size === prev.size ? prev : next;
    });
    setOptimisticUnitStatuses((prev) => {
      if (prev.size === 0) return prev;
      const next = new Map(prev);
      for (const unit of dailyUnits) {
        const optimisticStatus = next.get(unit.id);
        if (optimisticStatus && unit.status === optimisticStatus) next.delete(unit.id);
      }
      return next.size === prev.size ? prev : next;
    });
  }, [cleaningTasks, dailyUnits]);

  const roomStates = useMemo(
    () =>
      computeRoomStates(
        visibleDailyUnits,
        bookings,
        customers,
        visibleCleaningTasks,
        payments,
        todayStr,
      ),
    [visibleDailyUnits, bookings, customers, visibleCleaningTasks, payments, todayStr],
  );

  const occupied = useMemo(() => getOccupiedRooms(roomStates), [roomStates]);
  const todayCheckouts = useMemo(() => getTodayCheckouts(roomStates), [roomStates]);
  const reserved = useMemo(() => getReservedRooms(roomStates), [roomStates]);
  const cleaning = useMemo(() => getCleaningRooms(roomStates), [roomStates]);

  // Occupied tab includes both checked-in guests and pending reservations
  const occupiedCount = occupied.length + todayCheckouts.length + reserved.length;
  const checkingOutCount = todayCheckouts.length;
  const cleaningCount = cleaning.length;
  const allCount = roomStates.length;

  const [activeTab, setActiveTab] = useState<RoomDisplayStatus>("checking_out_today");
  const [selectedRoom, setSelectedRoom] = useState<RoomState | null>(null);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [checkoutTarget, setCheckoutTarget] = useState<RoomState | null>(null);
  const [cleaningTarget, setCleaningTarget] = useState<RoomState | null>(null);
  const [actionLoading, setActionLoading] = useState(false);
  const [actionError, setActionError] = useState("");
  // A focus refresh can replace a room's guest. Never transfer a draft or
  // retained confirmation from the old guest/task to the new one.
  const currentRoom = (previous: RoomState | null) =>
    previous &&
    roomStates.find(
      (item) =>
        item.unit.id === previous.unit.id &&
        item.booking?.id === previous.booking?.id &&
        item.booking?.status === previous.booking?.status &&
        item.cleaningTask?.id === previous.cleaningTask?.id,
    );
  const drawerRoom = currentRoom(selectedRoom);
  const checkoutRoom = currentRoom(checkoutTarget);
  const cleaningRoom = currentRoom(cleaningTarget);
  useEffect(() => {
    if (suspended) return;
    if (selectedRoom && !drawerRoom) {
      setSelectedRoom(null);
      setDrawerOpen(false);
    }
    if (checkoutTarget && !checkoutRoom) setCheckoutTarget(null);
    if (cleaningTarget && !cleaningRoom) setCleaningTarget(null);
  }, [
    suspended,
    selectedRoom,
    drawerRoom,
    checkoutTarget,
    checkoutRoom,
    cleaningTarget,
    cleaningRoom,
  ]);
  const { runOptimisticOperation } = useOptimisticOperation({
    setBusy: setActionLoading,
    onRefresh: () => {
      notifyDailyDataChanged(dailyUnits[0]?.building_id);
      router.refresh();
    },
    clearErrors: () => setActionError(""),
    onError: (message) => {
      setActionError(formatDailyRentalError(message, locale));
      notifyDailyDataChanged(dailyUnits[0]?.building_id);
    },
  });

  const filteredRooms = useMemo(() => {
    switch (activeTab) {
      case "occupied":
        // Show both checked-in and reserved together, reserved last
        return [...occupied, ...todayCheckouts, ...reserved];
      case "checking_out_today":
        return todayCheckouts;
      case "cleaning":
        return cleaning;
      case "available":
        return roomStates;
      default:
        return [];
    }
  }, [activeTab, occupied, todayCheckouts, reserved, cleaning, roomStates]);

  const handleCardPress = useCallback((room: RoomState) => {
    setSelectedRoom(room);
    setDrawerOpen(true);
  }, []);

  const applyCompletedCleaning = useCallback(
    (result: { taskId: string; unitId: string; unitStatus: UnitStatus }) => {
      setOptimisticCompletedCleaningIds((prev) => {
        const next = new Set(prev);
        next.add(result.taskId);
        return next;
      });
      setOptimisticUnitStatuses((prev) => {
        const next = new Map(prev);
        next.set(result.unitId, result.unitStatus);
        return next;
      });
    },
    [],
  );

  const handleCloseDrawer = useCallback(() => {
    setDrawerOpen(false);
    setSelectedRoom(null);
  }, []);

  const handleCheckOut = useCallback(
    (room: RoomState) => {
      setActionError("");
      if (!readOnly) setCheckoutTarget(room);
    },
    [readOnly],
  );

  const handleCompleteCleaning = useCallback(
    (room: RoomState) => {
      setActionError("");
      if (!readOnly) setCleaningTarget(room);
    },
    [readOnly],
  );

  const executeCheckOut = useCallback(async () => {
    if (readOnly || suspended || actionLoading || !checkoutRoom?.booking) return;
    const target = checkoutRoom;
    await runOptimisticOperation(
      dictionaries[locale].mobile.actions.checkOut,
      () => checkOut(target.booking!.id, {}),
      { onSuccess: () => setCheckoutTarget(null) },
    );
  }, [checkoutRoom, locale, readOnly, suspended, actionLoading, runOptimisticOperation]);

  const executeCleaning = useCallback(async () => {
    if (readOnly || suspended || actionLoading || !cleaningRoom?.cleaningTask) return;
    const target = cleaningRoom;
    await runOptimisticOperation(
      dictionaries[locale].mobile.actions.completeCleaning,
      async () => {
        const result = await completeCleaning(target.cleaningTask!.id);
        if (result.success && result.taskId && result.unitId && result.unitStatus) {
          applyCompletedCleaning({
            taskId: result.taskId,
            unitId: result.unitId,
            unitStatus: result.unitStatus,
          });
        }
        return result;
      },
      { onSuccess: () => setCleaningTarget(null) },
    );
  }, [
    applyCompletedCleaning,
    cleaningRoom,
    locale,
    readOnly,
    suspended,
    actionLoading,
    runOptimisticOperation,
  ]);

  const todayFormatted = new Date().toLocaleDateString(locale === "fr" ? "fr-FR" : "zh-CN", {
    timeZone: "Africa/Abidjan",
    weekday: "short",
    month: "short",
    day: "numeric",
  });

  return (
    <div className="space-y-4 pb-2">
      <section className="overflow-hidden rounded-xl border border-border bg-card shadow-card">
        <div className="flex items-start justify-between gap-3 px-4 py-4">
          <div className="min-w-0">
            <div className="mb-2 flex items-center gap-2 text-xs font-medium text-muted-foreground">
              <Building2 className="h-3.5 w-3.5" />
              <span className="truncate">
                {buildingName}
                {locale === "zh" ? "公寓" : ""}
              </span>
            </div>
            <h1 className="text-xl font-semibold leading-tight tracking-tight text-foreground">
              {t.today}
            </h1>
            <div className="mt-1 flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
              <CalendarDays className="h-3.5 w-3.5" />
              <span>{todayFormatted}</span>
            </div>
          </div>
          <button
            type="button"
            onClick={() => router.refresh()}
            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-border bg-card text-muted-foreground shadow-sm active:bg-muted"
            aria-label={locale === "zh" ? "刷新" : "Actualiser"}
          >
            <RefreshCw className="h-4 w-4" />
          </button>
        </div>
      </section>

      {/* Stats bar (also serves as tab switcher) */}
      <MobileStatsBar
        occupiedCount={occupiedCount}
        checkingOutCount={checkingOutCount}
        cleaningCount={cleaningCount}
        allCount={allCount}
        activeTab={activeTab}
        onTabChange={setActiveTab}
        locale={locale}
      />

      {/* Room card list */}
      {filteredRooms.length > 0 ? (
        <div className="space-y-2.5">
          {filteredRooms.map((room) => (
            <MobileRoomCard
              key={room.unit.id}
              room={room}
              locale={locale}
              onPress={handleCardPress}
              onCheckOut={readOnly ? undefined : handleCheckOut}
              onCompleteCleaning={readOnly ? undefined : handleCompleteCleaning}
            />
          ))}
        </div>
      ) : (
        <EmptyState activeTab={activeTab} locale={locale} />
      )}

      {/* Room detail drawer */}
      <MobileRoomDrawer
        key={drawerRoom?.unit.id}
        room={drawerRoom ?? null}
        open={drawerOpen}
        suspended={suspended}
        onClose={handleCloseDrawer}
        locale={locale}
        readOnly={readOnly}
        onCleaningCompleted={applyCompletedCleaning}
      />

      {/* Checkout confirmation */}
      <ConfirmDialog
        open={!suspended && !readOnly && !!checkoutRoom}
        onClose={() => setCheckoutTarget(null)}
        onConfirm={executeCheckOut}
        title={dictionaries[locale].mobile.actions.checkOutConfirm}
        description={dictionaries[locale].mobile.actions.checkOutDesc}
        locale={locale}
        loading={actionLoading}
      >
        {actionError && (
          <p role="alert" className="text-sm text-accentRed-600">
            {actionError}
          </p>
        )}
      </ConfirmDialog>

      {/* Cleaning confirmation */}
      <ConfirmDialog
        open={!suspended && !readOnly && !!cleaningRoom}
        onClose={() => setCleaningTarget(null)}
        onConfirm={executeCleaning}
        title={dictionaries[locale].mobile.actions.completeCleaning}
        locale={locale}
        loading={actionLoading}
      >
        {actionError && (
          <p role="alert" className="text-sm text-accentRed-600">
            {actionError}
          </p>
        )}
      </ConfirmDialog>
    </div>
  );
}

function EmptyState({ activeTab, locale }: { activeTab: RoomDisplayStatus; locale: Locale }) {
  const empty = dictionaries[locale].mobile.empty;
  const message: Record<RoomDisplayStatus, string> = {
    occupied: empty.noOccupied,
    checking_out_today: empty.noCheckouts,
    reserved: empty.noReserved,
    cleaning: empty.noCleaning,
    available: empty.noRooms,
    maintenance: empty.noRooms,
    locked: empty.noRooms,
  };

  return (
    <div className="py-14 text-center">
      <BedDouble className="mx-auto h-8 w-8 text-muted-foreground/40 mb-3" />
      <p className="text-sm text-muted-foreground">{message[activeTab] || empty.noRooms}</p>
    </div>
  );
}
