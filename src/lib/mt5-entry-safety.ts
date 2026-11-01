export const ENTRY_MAX_AGE_MS = 60_000;
export const LOSS_COOLDOWN_MS = 10 * 60_000;
export type BotStrategy = "TURBO" | "SWING";
export type TradeSide = "long" | "short";
export type TicketOutcome = { ticket: number; strategy: BotStrategy; side: TradeSide; pnl: number; observedAt: number; symbol?: "XAUUSD" | "US100" | "GER30" };

/** Fail closed: a heartbeat alone never proves that account positions or candles are usable. */
export function entryDataBlock(snapshot: { updated_at?: string; payload?: unknown } | null, now: number): string | null {
  const p = snapshot?.payload as { connected?: boolean; positions?: unknown; candles_at?: number; candles?: unknown } | null;
  const at = Date.parse(snapshot?.updated_at ?? "");
  const fresh = (t: number) => Number.isFinite(t) && t > 0 && now >= t && now - t <= ENTRY_MAX_AGE_MS;
  if (!p || p.connected !== true) return "mt5_disconnected";
  if (!fresh(at) || !Array.isArray(p.positions)) return "mt5_snapshot_stale";
  if (!fresh(Number(p.candles_at)) || !p.candles || typeof p.candles !== "object") return "mt5_candles_stale";
  return null;
}

export function strategyOf(comment: string): BotStrategy | null {
  if (!comment.startsWith("auto")) return null;
  return comment.startsWith("auto SW") ? "SWING" : "TURBO";
}

/** Every recent losing ticket retains its own window; another strategy or a later win cannot erase it. */
export function lossCooldown(outcomes: TicketOutcome[], strategy: BotStrategy, side: TradeSide, now: number, symbol: "XAUUSD" | "US100" | "GER30" = "XAUUSD"): boolean {
  return outcomes.some(o => (o.symbol ?? "XAUUSD") === symbol && o.strategy === strategy && o.side === side && o.pnl < 0 && now >= o.observedAt && now - o.observedAt < LOSS_COOLDOWN_MS);
}