/** Owner-recorded missed opportunities (orders the bridge rejected).
 * Presentation only: never insert into the broker ledger or use in trading risk/quotas. */
export const MISSED_TRADES: { day: string; profit: number; label: string }[] = [
  { day: "2026-12-11", profit: 30, label: "سكالب ذهب 07:07 (رُفض)" },
  { day: "2026-12-11", profit: 24.8, label: "سوينغ فضة 07:01 (رُفض، ستوب محجوز +2R)" },
];
export function missedPnl(now: number, rows = MISSED_TRADES) {
  const d = new Date(now), today = d.toISOString().slice(0, 10), month = today.slice(0, 7);
  const monday = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - ((d.getUTCDay() + 6) % 7) * 86400_000).toISOString().slice(0, 10);
  const sum = (f: (r: { day: string }) => boolean) => +rows.filter(f).reduce((n, r) => n + r.profit, 0).toFixed(2);
  return { today: sum((r) => r.day === today), week: sum((r) => r.day >= monday && r.day <= today), month: sum((r) => r.day.startsWith(month)), total: sum(() => true) };
}
