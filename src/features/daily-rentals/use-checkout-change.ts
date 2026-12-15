import { useState, useEffect, useRef } from "react";
import type { Locale } from "@/lib/i18n";
import type { DailyBookingRow } from "@/types/database";
import { formatDailyRentalError } from "./booking-presentation";
import { changeCheckoutDate } from "./actions";
import { type RunPanelAction, checkoutQuote } from "./booking-panel-model";

export function useCheckoutChange(
  booking: DailyBookingRow | null,
  locale: Locale,
  runPanelAction: RunPanelAction,
  setActionError: (message: string) => void,
) {
  const [changedCheckOutDate, setChangedCheckOutDate] = useState("");
  const changeCheckoutRequestIdRef = useRef<string | null>(null);
  const formatError = (message?: string | null) => formatDailyRentalError(message, locale);
  useEffect(() => {
    setChangedCheckOutDate(booking?.check_out ?? "");
    changeCheckoutRequestIdRef.current = null;
  }, [booking?.id, booking?.check_out, booking?.actual_check_out]);
  const handleChangeCheckoutDate = async () => {
    if (!booking || !changedCheckOutDate) {
      setActionError(formatError("checkOutRequired"));
      return;
    }
    const requestId = changeCheckoutRequestIdRef.current ?? crypto.randomUUID();
    changeCheckoutRequestIdRef.current = requestId;
    await runPanelAction(() => changeCheckoutDate(booking.id, changedCheckOutDate, requestId), {
      closeOnSuccess: true,
    });
  };
  const { nights: changedCheckoutNights, final: changedCheckoutFinal } = booking
    ? checkoutQuote(booking, changedCheckOutDate)
    : { nights: 0, final: 0 };
  return {
    changedCheckOutDate,
    setChangedCheckOutDate,
    handleChangeCheckoutDate,
    changedCheckoutNights,
    changedCheckoutFinal,
  };
}
