// Pure parser for gold candles posted by SimpleBridge: payload.candles = { m1|m15|h1|h4: [[t,o,h,l,c,v], ...] }, t in UTC seconds.
export type Kline = {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
};

const KEY: Record<string, string> = {
  "1m": "m1",
  "5m": "m5",
  "15m": "m15",
  "1h": "h1",
  "4h": "h4",
};

export function parseBrokerCandles(
  payload: unknown,
  interval: string,
  nowMs: number,
  maxAgeMs: number,
  symbol = "XAUUSD",
): Kline[] | null {
  const p = payload as { candles?: Record<string, unknown>; candles_at?: number } | null;
  const key = KEY[interval];
  if (!p || !key || !p.candles) return null;
  if (!p.candles_at || nowMs < p.candles_at || nowMs - p.candles_at > maxAgeMs) return null;
  // Legacy flat candles are gold only; never reuse gold candles for silver.
  const frames = p.candles[symbol] ?? (symbol === "XAUUSD" ? p.candles : null);
  if (!frames || typeof frames !== "object") return null;
  const frameAt = (frames as Record<string, unknown>)["candles_at"];
  if (
    frameAt !== undefined &&
    (!Number.isFinite(Number(frameAt)) ||
      Number(frameAt) <= 0 ||
      nowMs < Number(frameAt) ||
      nowMs - Number(frameAt) > maxAgeMs)
  )
    return null;
  const raw = (frames as Record<string, unknown>)[key];
  if (!Array.isArray(raw)) return null;
  const rows: Kline[] = [];
  for (const r of raw) {
    if (!Array.isArray(r) || r.length < 5) continue;
    const [time = NaN, open = NaN, high = NaN, low = NaN, close = NaN, volume = 1] = r.map(
      Number,
    ) as number[];
    if (![time, open, high, low, close].every(Number.isFinite) || close <= 0) continue;
    rows.push({ time, open, high, low, close, volume: volume || 1 });
  }
  rows.sort((a, b) => a.time - b.time);
  return rows.length >= 20 ? rows : null;
}
