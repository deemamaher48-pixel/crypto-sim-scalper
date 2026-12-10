import { atrSeries, type Bar, type Side } from "./htf";
import { parseBrokerCandles } from "@/lib/broker-candles";
import type { BotSymbol } from "@/lib/symbol-config";

/** Optional evidence only: no orders, sizing, stops, quotas or strategy state. */
export type CrossMetal = { smt: boolean; leader: boolean; bonus: number; why: string[] };
const none = (): CrossMetal => ({ smt: false, leader: false, bonus: 0, why: [] });

export function crossMetal(a: {
  own: Bar[];
  peer?: Bar[];
  side: Side;
  nowSec: number;
  intervalSec: number;
}): CrossMetal {
  const last = a.own.at(-1);
  if (
    !last ||
    !a.peer ||
    last.time + a.intervalSec > a.nowSec ||
    a.nowSec - last.time - a.intervalSec > 180
  )
    return none();
  // Match identical UTC opens; never use the peer's unfinished or future candle.
  const peer = new Map(
    a.peer.filter((b) => b.time + a.intervalSec <= a.nowSec).map((b) => [b.time, b]),
  );
  const own = a.own.slice(-32);
  const pairs: { x: Bar; y: Bar }[] = [];
  for (const x of own) {
    const y = peer.get(x.time);
    if (
      !y ||
      ![x, y].every(
        (b) =>
          [b.open, b.high, b.low, b.close].every(Number.isFinite) &&
          b.low > 0 &&
          b.high >= Math.max(b.open, b.close) &&
          b.low <= Math.min(b.open, b.close),
      )
    )
      return none();
    pairs.push({ x, y });
  }
  if (
    pairs.length < 32 ||
    pairs.some((p, i) => i > 0 && p.x.time - (pairs[i - 1]?.x.time ?? 0) !== a.intervalSec)
  )
    return none();
  const base = pairs.slice(0, -3),
    recent = pairs.slice(-3);
  // Correlation of returns, not price levels: a broken relationship supplies no bonus, never a veto.
  const returns = base.slice(1).map((p, i) => {
    const prev = base[i];
    return {
      x: prev ? p.x.close / prev.x.close - 1 : 0,
      y: prev ? p.y.close / prev.y.close - 1 : 0,
    };
  });
  const mx = returns.reduce((n, r) => n + r.x, 0) / returns.length;
  const my = returns.reduce((n, r) => n + r.y, 0) / returns.length;
  let cov = 0,
    vx = 0,
    vy = 0;
  for (const r of returns) {
    cov += (r.x - mx) * (r.y - my);
    vx += (r.x - mx) ** 2;
    vy += (r.y - my) ** 2;
  }
  if (!(vx > 0 && vy > 0) || cov / Math.sqrt(vx * vy) < 0.4) return none();
  const d = a.side === "long" ? 1 : -1;
  const current = pairs.at(-1);
  if (!current || (current.x.close - current.x.open) * d <= 0) return none();
  const level = (bars: Bar[], low: boolean) =>
    low ? Math.min(...bars.map((b) => b.low)) : Math.max(...bars.map((b) => b.high));
  const ox = level(
      base.map((p) => p.x),
      d > 0,
    ),
    py = level(
      base.map((p) => p.y),
      d > 0,
    );
  const ownSweep = recent.some((p) => (d > 0 ? p.x.low < ox : p.x.high > ox));
  const peerSweep = recent.some((p) => (d > 0 ? p.y.low < py : p.y.high > py));
  const smt =
    ownSweep !== peerSweep && (current.x.close - ox) * d > 0 && (current.y.close - py) * d > 0;
  const peerBars = base.map((p) => p.y);
  const atr = atrSeries(peerBars).at(-1) ?? 0;
  const edge = level(peerBars.slice(-20), d < 0);
  const leader =
    atr > 0 &&
    recent.some(
      (p) =>
        p.y.high - p.y.low >= 2 * atr &&
        (p.y.close - p.y.open) * d >= 0.7 * (p.y.high - p.y.low) &&
        (p.y.close - edge) * d > 0,
    ) &&
    (current.y.close - edge) * d > 0;
  const why = smt
    ? ["🔗 SMT: سحب سيولة متباعد بين المعدنين (+1)"]
    : leader
      ? ["🔗 المعدن الآخر كسر نطاقه بحركة قوية وثبت فوقه/تحته (+1)"]
      : [];
  return { smt, leader, bonus: smt || leader ? 1 : 0, why };
}

/** Silver flexibility needs a confirmed leader; the original breakout checks still apply. */
export function breakoutThreshold(symbol: string, evidence: CrossMetal, base: number): number {
  return symbol === "XAGUSD" && evidence.leader ? Math.min(1.7, base) : base;
}

/** Enhanced entries require explicit per-symbol freshness; legacy gold-only payloads supply no peer bonus. */
export function freshMetalCandles(
  payload: unknown,
  symbol: BotSymbol,
  interval: string,
  nowMs: number,
): Bar[] {
  const p = payload as { candles?: Record<string, { candles_at?: unknown }> } | null;
  const stamp = p?.candles?.[symbol]?.candles_at;
  if (
    typeof stamp !== "number" ||
    !Number.isFinite(stamp) ||
    stamp <= 0 ||
    stamp > nowMs ||
    nowMs - stamp > 60_000
  )
    return [];
  return parseBrokerCandles(payload, interval, nowMs, 60_000, symbol)?.slice(0, -1) ?? [];
}

/** Recheck optional evidence immediately before queuing an enhanced signal. */
export function crossMetalStillFresh(
  payload: unknown,
  symbol: BotSymbol,
  side: Side,
  intervalSec: number,
  barTime: number,
  nowMs: number,
  leaderOnly = false,
): boolean {
  const interval = intervalSec === 300 ? "5m" : intervalSec === 900 ? "15m" : "1h";
  const own = freshMetalCandles(payload, symbol, interval, nowMs);
  const peer = freshMetalCandles(
    payload,
    symbol === "XAUUSD" ? "XAGUSD" : "XAUUSD",
    interval,
    nowMs,
  );
  if (own.at(-1)?.time !== barTime) return false;
  const evidence = crossMetal({ own, peer, side, intervalSec, nowSec: Math.floor(nowMs / 1000) });
  return leaderOnly ? evidence.leader : evidence.bonus > 0;
}
