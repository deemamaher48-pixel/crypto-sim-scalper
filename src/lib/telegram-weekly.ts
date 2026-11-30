/** One-off owner adjustment for the UTC week of 2026-11-30.
 * Presentation only: never insert into the broker ledger or use in trading risk/quotas. */
export function telegramWeekly(confirmed: number, now: number) {
  const manual =
    now >= Date.parse("2026-11-30T00:00:00Z") && now < Date.parse("2026-12-07T00:00:00Z")
      ? 25
      : 0;
  return { confirmed, manual, total: +(confirmed + manual).toFixed(2) };
}