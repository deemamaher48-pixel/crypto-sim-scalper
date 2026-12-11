import { HTF, riskBrake } from "@/lib/brain/htf";

export type RealizedRow = { day: string; profit: number };
export function sessionPnl(rows: RealizedRow[], now: number) {
  const date = new Date(now),
    today = date.toISOString().slice(0, 10);
  const monday = new Date(
    Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()) -
      ((date.getUTCDay() + 6) % 7) * 86400_000,
  )
    .toISOString()
    .slice(0, 10);
  const sum = (r: RealizedRow[]) => +r.reduce((n, x) => n + Number(x.profit), 0).toFixed(2);
  const month = today.slice(0, 7);
  return {
    monthPnl: sum(rows.filter((r) => r.day.startsWith(month))),
    todayPnl: sum(rows.filter((r) => r.day === today)),
    weekPnl: sum(rows.filter((r) => r.day >= monday)),
    totalPnl: sum(rows),
  };
}
export type StrategyRow = RealizedRow & { strategy?: string | null };
/** Day/week/total P&L of all bot strategies (broker-confirmed), plus a per-strategy breakdown. */
export function botPnl(rows: StrategyRow[], now: number) {
  const of = (k: string) =>
    sessionPnl(
      rows.filter((r) => (r.strategy ?? "swing") === k),
      now,
    );
  return {
    all: sessionPnl(rows, now),
    swing: of("swing"),
    scalp: of("scalp"),
    momentum: of("momentum"),
  };
}
export function confirmedDeals(deals: unknown, tickets: number[]) {
  const allowed = new Set(tickets);
  const out = new Map<number, number>();
  for (const x of Array.isArray(deals) ? deals : []) {
    const ticket = Number(x?.ticket),
      profit = Number(x?.profit);
    if (allowed.has(ticket) && Number.isFinite(profit) && x?.profit != null)
      out.set(ticket, profit);
  }
  return [...out].map(([ticket, profit]) => ({ ticket, profit }));
}
export const BRAKE_TEXT: Record<string, string> = {
  weekly_loss: "وصل حد الخسارة الأسبوعي 6% من نتائج MT5 المؤكدة",
  two_losses_wait_4h: "خسارتين متتاليتين — انتظار شمعة 4H جديدة",
};
export function sessionBrake(
  balance: number,
  rows: RealizedRow[],
  lastTwoLossAt: number | null,
  now: number,
) {
  const pnl = sessionPnl(rows, now);
  return {
    ...pnl,
    brake: riskBrake({ balance, ...pnl, lastTwoLossAt, nowSec: Math.floor(now / 1000) }),
    dailyLimit: null,
    weeklyLimit: balance * HTF.weeklyLossPct,
  };
}

/** Owner "reset counters": stored as "reset:<ISO>" in the retired mt5_control.strategy column.
 * Daily entry quotas and per-day loss stops count only from max(UTC day, session start, reset); P&L is untouched. */
export function quotaStart(
  c: { strategy?: string | null },
  dayStartMs: number,
  started: string,
): string {
  const r =
    typeof c.strategy === "string" && c.strategy.startsWith("reset:")
      ? Date.parse(c.strategy.slice(6))
      : NaN;
  return new Date(
    Math.max(dayStartMs, Date.parse(started), Number.isFinite(r) ? r : 0),
  ).toISOString();
}
