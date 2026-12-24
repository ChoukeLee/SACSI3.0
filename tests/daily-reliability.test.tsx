// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MobileRoomDrawer } from "@/features/mobile/mobile-room-drawer";
import { MobileTodayWorkspace } from "@/features/mobile/mobile-today-workspace";
import type { RoomState } from "@/features/mobile/room-state";
import type { DailyBookingRow, UnitRow } from "@/types/database";
import { BookingPanel } from "@/features/daily-rentals/booking-panel";
import { businessDate } from "@/features/daily-rentals/receipt-analysis-query";
import { addDays, calendarDay, toDateStr } from "@/features/daily-rentals/calendar-model";
import { dictionaries } from "@/lib/i18n";

const mocks = vi.hoisted(() => ({
  checkin: vi.fn(),
  checkout: vi.fn(),
  clean: vi.fn(),
  extend: vi.fn(),
  payment: vi.fn(),
  refresh: vi.fn(),
  onClose: vi.fn(),
}));
vi.mock("@/features/daily-rentals/actions", () => ({
  checkIn: mocks.checkin,
  checkOut: mocks.checkout,
  completeCleaning: mocks.clean,
  extendStay: mocks.extend,
}));
vi.mock("@/features/daily-rentals/booking-notes-action", () => ({ saveBookingNotes: vi.fn() }));
vi.mock("@/features/daily-rentals/use-daily-payment", () => ({
  useDailyPayment: () => ({ pending: null, recordSupplementaryPayment: mocks.payment }),
  PendingDailyPayment: () => null,
}));
vi.mock("@/features/units/actions", () => ({ updateUnitStatus: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: mocks.refresh }) }));
vi.mock("@/components/ui/date-input", () => ({
  DateInput: ({
    value,
    onChangeValue,
  }: {
    value: string;
    onChangeValue: (value: string) => void;
  }) => <input data-date value={value} onChange={(e) => onChangeValue(e.target.value)} />,
}));
vi.mock("@/features/mobile/mobile-room-card", () => ({
  MobileRoomCard: ({
    room,
    onCheckOut,
    onPress,
  }: {
    room: RoomState;
    onCheckOut: (item: RoomState) => void;
    onPress: (item: RoomState) => void;
  }) => (
    <>
      <button onClick={() => onCheckOut(room)}>Quick</button>
      <button onClick={() => onPress(room)}>Room</button>
    </>
  ),
}));

const unit = {
  id: "room-1",
  code: "SACSI11-901",
  building_id: "building",
  unit_no: "901",
  floor_label: "9F",
  status: "daily_occupied",
  kind: "apartment",
} as UnitRow;
const booking = {
  id: "test",
  unit_id: unit.id,
  customer_id: "customer",
  status: "checked_in",
  check_in: "2026-12-21",
  check_out: "2026-12-22",
  checkout_mode: "fixed",
  nightly_price_xof: 50000,
  total_amount_xof: 50000,
  final_amount_xof: 50000,
  prepaid_amount_xof: 0,
  manual_discount_amount_xof: 0,
} as DailyBookingRow;
const room: RoomState = {
  booking,
  unit,
  totalPaid: 0,
  displayStatus: "checking_out_today",
  cleaningTask: null,
  billing: null,
  customer: null,
};
const labels = dictionaries.zh.mobile.actions;
let root: Root, host: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-22T17:30:00Z"));
  for (const fn of Object.values(mocks))
    fn.mockReset().mockResolvedValue({ success: false, error: "synthetic rejection" });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
const click = async (label: string) => {
  const button = [...document.querySelectorAll("button")].find(
    (x) => x.textContent?.trim() === label && !x.closest("[hidden]"),
  );
  expect(button, label).toBeTruthy();
  await act(async () => button!.click());
};
const enter = async (selector: string, value: string) => {
  const field = document.querySelector<HTMLInputElement>(selector)!;
  expect(field).toBeTruthy();
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
};
const drawer = async (current = room, suspended = false) =>
  act(async () =>
    root.render(
      <MobileRoomDrawer
        room={current}
        open
        suspended={suspended}
        locale="zh"
        onClose={mocks.onClose}
      />,
    ),
  );
const expectFailure = () => {
  expect(mocks.onClose).not.toHaveBeenCalled();
  expect(mocks.refresh).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toContain("synthetic rejection");
};

it.each(["checkout", "clean"] as const)(
  "keeps a rejected mobile %s visibly failed",
  async (operation) => {
    await drawer(
      operation === "checkout"
        ? room
        : {
            ...room,
            booking: null,
            displayStatus: "cleaning",
            cleaningTask: {
              id: "clean-test",
              daily_booking_id: null,
              is_completed: false,
              unit_id: unit.id,
            },
          },
    );
    await click(operation === "checkout" ? labels.checkOut : labels.completeCleaning);
    await click(labels.confirm);
    expect(mocks[operation]).toHaveBeenCalledOnce();
    expectFailure();
  },
);
it("keeps payment input after a focus refresh and explicit rejection, clears only after success", async () => {
  await drawer();
  await click(labels.recordPayment);
  await enter('input[type="number"]', "25000");
  await drawer(room, true);
  expect(document.querySelector('[role="dialog"]')?.closest("[hidden][inert]")).toBeTruthy();
  await drawer();
  await click(labels.save);
  expectFailure();
  expect(mocks.payment).toHaveBeenCalledWith({ amount: 25000 });
  expect(document.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe("25000");
  mocks.payment.mockResolvedValueOnce({ success: true });
  await click(labels.save);
  expect(mocks.onClose).toHaveBeenCalledOnce();
  expect(mocks.refresh).toHaveBeenCalledOnce();
});
it("keeps a rejected extension and its chosen departure day", async () => {
  await drawer();
  await click(dictionaries.zh.mobile.roomCard.more);
  await click(labels.extendStay);
  const field = await enter("[data-date]", "2026-12-23");
  await click(labels.save);
  expectFailure();
  expect(field.value).toBe("2026-12-23");
  expect(mocks.extend).toHaveBeenCalledOnce();
});
it("shows a refusal in the quick checkout dialog and never reports success", async () => {
  await act(async () =>
    root.render(
      <MobileTodayWorkspace
        dailyUnits={[unit]}
        bookings={[booking]}
        customers={[]}
        payments={[]}
        cleaningTasks={[]}
        locale="zh"
      />,
    ),
  );
  await click("Quick");
  await click(labels.confirm);
  expect(mocks.checkout).toHaveBeenCalledOnce();
  expectFailure();
  expect(document.querySelector('[role="dialog"]')).toBeTruthy();
});
it("retains a desktop reservation draft but blocks posting until room data is current", async () => {
  const reservation = {
    ...booking,
    status: "confirmed" as const,
    check_in: "2026-12-23",
    check_out: "2026-12-24",
  };
  const render = (suspended: boolean) =>
    act(async () =>
      root.render(
        <BookingPanel
          booking={reservation}
          units={[unit]}
          unitId={unit.id}
          customers={[]}
          payments={[]}
          cleaningTasks={[]}
          locale="zh"
          suspended={suspended}
          onClose={mocks.onClose}
          onChanged={vi.fn()}
        />,
      ),
    );
  await render(false);
  const field = await enter('input[type="number"]', "21000");
  await render(true);
  expect(field.closest("fieldset")?.disabled).toBe(true);
  expect(field.closest("[hidden]")).not.toBeNull();
  await render(false);
  expect(field.isConnected).toBe(true);
  await click("登记收款，暂不入住");
  expect(mocks.payment).toHaveBeenCalledWith({ amount: 21000, paymentDate: "2026-12-22" });
  expectFailure();
  expect(field.value).toBe("21000");
  await click(dictionaries.zh.dailyRentals.booking.checkIn);
  expect(mocks.checkin).toHaveBeenCalledWith(booking.id, 0);
  expect(mocks.payment).toHaveBeenCalledOnce();
});
it("anchors the calendar to the Abidjan business day even when another time zone has crossed midnight", () => {
  const now = new Date();
  expect(
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", day: "2-digit" }).format(now),
  ).toBe("23");
  const start = calendarDay(businessDate(now));
  expect(toDateStr(start)).toBe("2026-12-22");
  expect(toDateStr(addDays(start, 1))).toBe("2026-12-23");
});

it("shows invalid payment feedback beside the form and focuses it without submitting", async () => {
  const reservation = {
    ...booking,
    status: "confirmed" as const,
    check_in: "2026-12-23",
    check_out: "2026-12-24",
  };
  await act(async () =>
    root.render(
      <BookingPanel
        booking={reservation}
        units={[unit]}
        unitId={unit.id}
        customers={[]}
        payments={[]}
        cleaningTasks={[]}
        locale="zh"
        onClose={mocks.onClose}
        onChanged={vi.fn()}
      />,
    ),
  );
  await enter('input[type="number"]', "21000.5");
  await click("登记收款，暂不入住");
  expect(mocks.payment).not.toHaveBeenCalled();
  const alert = document.querySelector('[role="alert"]');
  expect(alert?.textContent).toContain("请输入正整数金额");
  expect(document.activeElement).toBe(alert);
});
