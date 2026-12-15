// Mirrors management_operating_snapshot_rpc's business day. Capture it once per
// page so the header, month selector and cash query cannot cross midnight apart.
const businessCalendar = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Africa/Abidjan",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function rentalBusinessDate(at = new Date()) {
  return businessCalendar.format(at);
}

export function rentalHomePeriod(requested: unknown, today: string) {
  const month =
    typeof requested === "string" &&
    /^(20\d{2}|2100)-(0[1-9]|1[0-2])$/.test(requested) &&
    requested <= today.slice(0, 7)
      ? requested
      : today.slice(0, 7);
  const monthEnd = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0))
    .toISOString()
    .slice(0, 10);
  return { month, dateFrom: `${month}-01`, dateTo: monthEnd > today ? today : monthEnd };
}

export type RentalPeriod = ReturnType<typeof rentalHomePeriod>;
