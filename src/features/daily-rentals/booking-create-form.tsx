import { useState, useEffect, useRef } from "react";
import { dictionaries } from "@/lib/i18n";
import { formatXof, cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { DateInput } from "@/components/ui/date-input";
import { formatDailyRentalError } from "./booking-presentation";
import { businessDate } from "./receipt-analysis-query";
import { createBooking } from "./actions";
import { DailyCustomerSelect } from "./daily-customer-select";
import {
  type BookingPanelProps,
  type DailyPricedUnit,
  type RunPanelAction,
  stayNights,
} from "./booking-panel-model";
import { inputClass, labelClass } from "./booking-panel-fields";

export function BookingCreateForm({
  unitId,
  selectedUnit,
  defaultDate,
  defaultCheckOut,
  locale,
  saving,
  runPanelAction,
}: Pick<BookingPanelProps, "unitId" | "locale" | "defaultDate" | "defaultCheckOut"> & {
  selectedUnit: DailyPricedUnit | null;
  saving: boolean;
  runPanelAction: RunPanelAction;
}) {
  const t = dictionaries[locale].dailyRentals;
  const toN = (s: string) => parseInt(s, 10) || 0;
  const formatError = (message?: string | null) => formatDailyRentalError(message, locale);
  const [newCustomerId, setNewCustomerId] = useState("");
  const [newCheckIn, setNewCheckIn] = useState(defaultDate ?? "");
  const [newCheckOut, setNewCheckOut] = useState("");
  const [newNightlyPrice, setNewNightlyPrice] = useState("40000");
  const [newCheckoutMode, setNewCheckoutMode] = useState<"fixed" | "open">("fixed");
  const [newNotes, setNewNotes] = useState("");
  const [error, setError] = useState("");
  const createRequestIdRef = useRef<string | null>(null);
  useEffect(() => {
    if (defaultDate) {
      setNewCheckIn(defaultDate);
      const nextDay = new Date(defaultDate + "T00:00:00Z");
      nextDay.setUTCDate(nextDay.getUTCDate() + 1);
      setNewCheckOut(
        defaultCheckOut && defaultCheckOut > defaultDate
          ? defaultCheckOut
          : nextDay.toISOString().slice(0, 10),
      );
    }
  }, [defaultDate, defaultCheckOut]);
  useEffect(() => {
    if (!selectedUnit?.daily_rental_price_xof) return;
    setNewNightlyPrice(String(selectedUnit.daily_rental_price_xof));
  }, [selectedUnit?.id, selectedUnit?.daily_rental_price_xof]);
  const newNights = stayNights(newCheckIn, newCheckOut);
  const newTotal = newNights * (parseInt(newNightlyPrice, 10) || 0);
  const handleCreate = async () => {
    if (!newCustomerId) {
      setError(t.booking.noCustomer);
      return;
    }
    if (newCheckoutMode === "fixed" && newNights <= 0) {
      setError(formatError("invalidDateRange"));
      return;
    }
    setError("");
    const nightlyPrice = toN(newNightlyPrice) || 40000;
    const requestId = createRequestIdRef.current ?? crypto.randomUUID();
    createRequestIdRef.current = requestId;
    await runPanelAction(
      async () =>
        createBooking({
          unitId: unitId!,
          customerId: newCustomerId,
          checkIn: newCheckIn,
          checkOut: newCheckoutMode === "fixed" ? newCheckOut : undefined,
          checkoutMode: newCheckoutMode,
          nightlyPriceXof: nightlyPrice,
          notes: newNotes || undefined,
          requestId,
        }),
      { closeOnSuccess: true },
    );
  };

  return (
    <>
      <div>
        <label className={labelClass}>{t.booking.customer}</label>
        <DailyCustomerSelect
          buildingId={selectedUnit?.building_id ?? null}
          value={newCustomerId}
          onChange={setNewCustomerId}
          locale={locale}
          placeholder={t.booking.noCustomer}
        />
      </div>
      <div>
        <label className={labelClass}>{t.checkoutModeLabel}</label>
        <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label={t.checkoutModeLabel}>
          {[
            { value: "fixed" as const, label: t.fixedCheckout },
            { value: "open" as const, label: t.openCheckout },
          ].map((item) => (
            <button
              key={item.value}
              type="button"
              onClick={() => setNewCheckoutMode(item.value)}
              className={cn(
                "h-9 rounded-lg border px-3 text-sm font-medium shadow-xs transition-colors",
                newCheckoutMode === item.value
                  ? "border-primary bg-primary text-primary-foreground"
                  : "border-border bg-card text-muted-foreground hover:bg-white hover:text-foreground",
              )}
              role="radio"
              aria-checked={newCheckoutMode === item.value}
            >
              {item.label}
            </button>
          ))}
        </div>
        <p className="mt-1.5 text-xs leading-relaxed text-muted-foreground">{t.checkoutModeHint}</p>
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>{t.booking.checkInDate}</label>
          <DateInput
            value={newCheckIn}
            onChangeValue={setNewCheckIn}
            className={inputClass}
            min={businessDate()}
          />
        </div>
        {newCheckoutMode === "fixed" && (
          <div>
            <label className={labelClass}>{t.booking.checkOutDate}</label>
            <DateInput value={newCheckOut} onChangeValue={setNewCheckOut} className={inputClass} />
          </div>
        )}
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label className={labelClass}>{t.booking.nightlyPrice}</label>
          <input
            type="number"
            value={newNightlyPrice}
            onChange={(e) => setNewNightlyPrice(e.target.value)}
            className={inputClass}
          />
        </div>
        <div>
          <label className={labelClass}>{t.booking.totalAmount}</label>
          <p className="mt-2 text-sm font-semibold text-foreground">
            {newCheckoutMode === "fixed"
              ? `${newNights} ${t.booking.nights} = ${formatXof(newTotal)}`
              : `${t.booking.nights}×${newNightlyPrice.toLocaleString()} ${locale === "zh" ? "起" : "min"}`}
          </p>
        </div>
      </div>
      <div>
        <label className={labelClass}>{t.booking.notes}</label>
        <textarea
          value={newNotes}
          onChange={(e) => setNewNotes(e.target.value)}
          rows={2}
          className={cn(inputClass, "resize-none overflow-hidden")}
        />
      </div>
      {error && (
        <p className="text-sm text-accentRed-600" role="alert">
          {error}
        </p>
      )}
      <Button onClick={handleCreate} disabled={saving} className="w-full" variant="default">
        {saving ? "..." : t.booking.newBooking}
      </Button>
    </>
  );
}
