// Pure parser for broker candles posted by SimpleBridge: payload.candles = { m1|m5|m15|h1: [[t,o,h,l,c,v], ...] }, t in UTC seconds.
export type Kline = { time: number; open: number; high: number; low: number; close: number; volume: number };

const KEY: Record<string, string> = { "1m": "m1", "5m": "m5", "15m": "m15", "1h": "h1" };

// NASDAQ bars ride in the same file under candles.nas = { m1|m5|m15|h1 } (one EA, one relay).
export function parseBrokerCandles(payload: unknown, interval: string, nowMs: number, maxAgeMs: number, symbol: "XAUUSD" | "US100" = "XAUUSD"): Kline[] | null {
  const p0 = payload as { candles?: Record<string, unknown>; candles_at?: number } | null;
  const nas = symbol === "US100" ? (p0?.candles?.["nas"] as Record<string, unknown> | undefined) : undefined;
  const p = symbol === "US100" ? (nas && p0 ? { candles: nas, candles_at: p0.candles_at } : null) : p0;
  const key = KEY[interval];
  if (!p || !key || !p.candles) return null;
  if (!p.candles_at || nowMs - p.candles_at > maxAgeMs) return null;
  const raw = p.candles[key];
  if (!Array.isArray(raw)) return null;
  const rows: Kline[] = [];
  for (const r of raw) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const n = r.map(Number) as number[];
    const [time = NaN, open = NaN, high = NaN, low = NaN, close = NaN, volume = 1] = n;
    if (![time, open, high, low, close].every(Number.isFinite) || close <= 0) continue;
    rows.push({ time, open, high, low, close, volume: volume || 1 });
  }
  rows.sort((a, b) => a.time - b.time);
  return rows.length >= 20 ? rows : null;
}
