/** Alert policy only: never changes entry gates or broker freshness checks. */
export function candleWatchdogState(
  payload: { connected?: boolean; candles_at?: number },
  now: number,
): boolean | null {
  // Conservative closed window; New York time automatically follows DST.
  // Resume at 17:00 Sunday, before the usual metals reopening.
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/New_York", weekday: "short", hour: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(now));
  const day = parts.find((part) => part.type === "weekday")?.value;
  const hour = Number(parts.find((part) => part.type === "hour")?.value);
  const closed = day === "Sat" || day === "Fri" && hour >= 17 || day === "Sun" && hour < 17;
  // Preserve the outage flag: closed markets/disconnects are not a candle recovery.
  if (closed || payload.connected !== true) return null;
  const at = payload.candles_at;
  return !at || !Number.isFinite(at) || at > now || now - at > 3 * 60_000;
}