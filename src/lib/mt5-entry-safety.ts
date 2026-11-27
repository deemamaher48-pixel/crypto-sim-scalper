export const ENTRY_MAX_AGE_MS = 60_000;

/** Fail closed: a heartbeat alone never proves that account positions or candles are usable. */
export function entryDataBlock(
  snapshot: { updated_at?: string; payload?: unknown } | null,
  now: number,
): string | null {
  const p = snapshot?.payload as {
    connected?: boolean;
    positions?: unknown;
    candles_at?: number;
    candles?: unknown;
  } | null;
  const at = Date.parse(snapshot?.updated_at ?? "");
  const fresh = (t: number) =>
    Number.isFinite(t) && t > 0 && now >= t && now - t <= ENTRY_MAX_AGE_MS;
  if (!p || p.connected !== true) return "mt5_disconnected";
  if (!fresh(at) || !Array.isArray(p.positions)) return "mt5_snapshot_stale";
  if (!fresh(Number(p.candles_at)) || !p.candles || typeof p.candles !== "object")
    return "mt5_candles_stale";
  return null;
}
